import { existsSync } from "node:fs";
import { delimiter, resolve } from "node:path";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import type { ActivityLog } from "./activity-log";
import { isRemote, type LocalServer, type McpServer, type McpServers } from "./mcp-config";

/** One tool of one server, under the name the model calls it by. */
export type McpTool = {
  id: string;
  server: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Whether the server says that it only reads. */
  readOnly: boolean;
  /** Whether the server says that it does more than read. Many servers say neither. */
  writes: boolean;
};

export type ToolResult = { text: string; failed: boolean };

export type ServerState = {
  name: string;
  state: "connecting" | "ready" | "failed";
  problem?: string;
  tools: McpTool[];
};

/** The servers the user connected, and the tools they offer. */
export type Toolbox = {
  /** Connects to exactly these servers, and lets go of all others. */
  use(servers: McpServers): void;
  states(): ServerState[];
  /** The tools that can be used now. Waits a moment for servers that are still starting. */
  tools(): Promise<McpTool[]>;
  call(tool: McpTool, input: unknown, signal?: AbortSignal): Promise<ToolResult>;
  retry(name: string): void;
  onChange(listener: () => void): void;
  close(): Promise<void>;
};

/** The first start can download the server, such as with npx. */
const connectTimeoutMs = 120_000;
const callTimeoutMs = 120_000;
const waitForServersMs = 5000;
const retryAfterMs = 60_000;
/** More tools than this cost every answer a lot, and confuse the model. */
const maxTools = 120;
const maxResultLength = 20_000;
const maxDescriptionLength = 1000;

type Connection = {
  server: McpServer;
  state: ServerState;
  client?: Client;
  /** Settles when the connection stands or has failed. */
  settled: Promise<void>;
  failedAt?: number;
  closed: boolean;
};

const slug = (text: string) => text.replaceAll(/[^A-Za-z0-9_-]/g, "_");

/** A name both kinds of API accept, and that no other tool has. */
export function toolId(server: string, tool: string, taken: ReadonlySet<string>): string {
  const base = `${slug(server).slice(0, 24)}__${slug(tool)}`.slice(0, 60);

  for (let n = 1; ; n += 1) {
    const id = n === 1 ? base : `${base}_${n}`;

    if (!taken.has(id)) {
      return id;
    }
  }
}

/** The words of a tool's answer. Pictures, sound and files are only named. */
export function resultText(result: { content?: unknown; structuredContent?: unknown }): string {
  const blocks = Array.isArray(result.content) ? (result.content as Record<string, unknown>[]) : [];
  const text = blocks
    .map((block) => {
      if (block.type === "text") {
        return String(block.text ?? "");
      }

      if (block.type === "resource") {
        const { text: inside, uri } = (block.resource ?? {}) as { text?: unknown; uri?: unknown };
        return typeof inside === "string" ? inside : `[a file: ${String(uri)}]`;
      }

      return block.type === "resource_link"
        ? `[a link: ${String(block.uri)}]`
        : `[${String(block.type)}, not shown]`;
    })
    .join("\n");
  const full =
    text.trim() === "" && result.structuredContent !== undefined
      ? JSON.stringify(result.structuredContent)
      : text;

  return full.length > maxResultLength
    ? `${full.slice(0, maxResultLength)}\n[cut off here: the answer was ${full.length} characters long]`
    : full || "(no output)";
}

/** Whether the server's command is a file, or a name that the system finds on its path. */
export function canFind({ command, env, cwd }: LocalServer): boolean {
  const windows = process.platform === "win32";
  const variable = (name: string) => {
    const all = { ...process.env, ...env };
    const key = Object.keys(all).findLast((other) => other.toUpperCase() === name);

    return key === undefined ? "" : (all[key] ?? "");
  };
  const endings = windows
    ? ["", ...(variable("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(delimiter)]
    : [""];
  const folders = /[\\/]/.test(command) ? [cwd ?? "."] : variable("PATH").split(delimiter);

  return folders.some((folder) =>
    endings.some((ending) => existsSync(resolve(folder, command + ending))),
  );
}

/** Why a server cannot be used, for the user who set it up. */
function problemOf(server: McpServer, error: unknown, lastWords: string): string {
  const { code, status, message } = error as { code?: unknown; status?: unknown; message?: string };

  // On Windows a missing command is started through the shell, which only says so in its own words.
  if (!isRemote(server) && (code === "ENOENT" || !canFind(server))) {
    return `Could not start "${server.command}". Is it installed?`;
  }

  if (status === 401 || status === 403 || /unauthorized|\b40[13]\b/i.test(message ?? "")) {
    return "The server refused the key. Put it in the headers; seien cannot sign in through a browser.";
  }

  const words = lastWords.trim().split("\n").slice(-3).join("\n").slice(-300);

  return [message ?? String(error), words].filter(Boolean).join("\n");
}

export function createToolbox(options: { version: string; log: ActivityLog }): Toolbox {
  const { log } = options;
  const connections = new Map<string, Connection>();
  const listeners: (() => void)[] = [];
  const changed = () => listeners.forEach((listener) => listener());

  function setState(connection: Connection, next: Omit<ServerState, "name">): void {
    if (!connection.closed) {
      connection.state = { name: connection.state.name, ...next };
      changed();
    }
  }

  async function readTools(name: string, client: Client): Promise<McpTool[]> {
    const taken = new Set(
      [...connections.values()]
        .filter(({ state }) => state.name !== name)
        .flatMap(({ state }) => state.tools.map(({ id }) => id)),
    );
    const tools: McpTool[] = [];
    let cursor: string | undefined;

    do {
      const page = await client.listTools(cursor === undefined ? undefined : { cursor });

      for (const tool of page.tools) {
        const id = toolId(name, tool.name, taken);
        taken.add(id);
        tools.push({
          id,
          server: name,
          name: tool.name,
          description: (tool.description ?? tool.title ?? "").slice(0, maxDescriptionLength),
          inputSchema: tool.inputSchema as Record<string, unknown>,
          readOnly: tool.annotations?.readOnlyHint === true,
          writes:
            tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true,
        });
      }

      cursor = page.nextCursor;
    } while (cursor !== undefined && tools.length < maxTools);

    return tools;
  }

  async function connect(connection: Connection): Promise<void> {
    const { server, state } = connection;
    const { name } = state;
    let lastWords = "";
    const transport = isRemote(server)
      ? new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: server.headers },
        })
      : new StdioClientTransport({
          command: server.command,
          args: server.args,
          env: server.env,
          stderr: "pipe",
          ...(server.cwd === undefined ? {} : { cwd: server.cwd }),
        });

    if (transport instanceof StdioClientTransport) {
      transport.stderr?.on("data", (chunk: Buffer) => {
        lastWords = (lastWords + chunk.toString()).slice(-2000);
      });
    }

    const client = new Client({ name: "seien", version: options.version });
    connection.client = client;

    try {
      await client.connect(transport, { timeout: connectTimeoutMs });
      client.setNotificationHandler("notifications/tools/list_changed", async () => {
        setState(connection, { state: "ready", tools: await readTools(name, client) });
      });
      const tools = await readTools(name, client);
      client.onclose = () => fail(connection, new Error("The server stopped."), lastWords);
      setState(connection, { state: "ready", tools });

      if (!connection.closed) {
        log.record("server-ready", { server: name, tools: tools.map((tool) => tool.name) });
      }
    } catch (error) {
      fail(connection, error, lastWords);
      await client.close().catch(() => {});
    }
  }

  function fail(connection: Connection, error: unknown, lastWords: string): void {
    if (connection.closed || connection.state.state === "failed") {
      return;
    }

    connection.failedAt = Date.now();
    console.warn(`The server "${connection.state.name}" failed`, error);
    log.record("server-failed", { server: connection.state.name, error, lastWords });
    const problem = problemOf(connection.server, error, lastWords);
    setState(connection, { state: "failed", problem, tools: [] });
  }

  function open(name: string, server: McpServer): void {
    const connection: Connection = {
      server,
      state: { name, state: "connecting", tools: [] },
      settled: Promise.resolve(),
      closed: false,
    };
    connections.set(name, connection);
    connection.settled = connect(connection);
  }

  async function drop(name: string): Promise<void> {
    const connection = connections.get(name);
    connections.delete(name);

    if (connection) {
      connection.closed = true;
      await connection.client?.close().catch(() => {});
    }
  }

  function retry(name: string): void {
    const connection = connections.get(name);

    if (connection?.state.state === "failed") {
      void drop(name);
      open(name, connection.server);
      changed();
    }
  }

  return {
    use(servers) {
      for (const [name, { server }] of connections) {
        if (JSON.stringify(server) !== JSON.stringify(servers[name])) {
          void drop(name);
        }
      }

      for (const [name, server] of Object.entries(servers)) {
        if (!connections.has(name)) {
          open(name, server);
        }
      }

      changed();
    },

    states: () => [...connections.values()].map(({ state }) => state),

    async tools() {
      for (const [name, { failedAt }] of connections) {
        if (failedAt !== undefined && Date.now() - failedAt >= retryAfterMs) {
          retry(name);
        }
      }

      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all([...connections.values()].map(({ settled }) => settled)),
        new Promise((resolve) => (timer = setTimeout(resolve, waitForServersMs))),
      ]);
      clearTimeout(timer);

      return [...connections.values()].flatMap(({ state }) => state.tools).slice(0, maxTools);
    },

    async call(tool, input, signal) {
      const connection = connections.get(tool.server);

      if (connection?.state.state !== "ready" || !connection.client) {
        return { text: "The server is not connected any more.", failed: true };
      }

      const result = await connection.client.callTool(
        { name: tool.name, arguments: (input ?? {}) as Record<string, unknown> },
        { timeout: callTimeoutMs, ...(signal ? { signal } : {}) },
      );

      return { text: resultText(result), failed: result.isError === true };
    },

    retry,
    onChange: (listener) => void listeners.push(listener),

    async close() {
      await Promise.all([...connections.keys()].map(drop));
    },
  };
}
