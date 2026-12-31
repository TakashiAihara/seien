import { coveredValue } from "../shared/extensions-api";
import { endpointProblem } from "./endpoint";

/** A program on this computer that offers tools, started by seien. */
export type LocalServer = {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
};
/** A server that offers tools over HTTP. */
export type RemoteServer = { url: string; headers: Record<string, string> };
export type McpServer = LocalServer | RemoteServer;
export type McpServers = Record<string, McpServer>;

export const isRemote = (server: McpServer): server is RemoteServer => "url" in server;

const maxServers = 20;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function textsOf(value: unknown, what: string): Record<string, string> {
  if (value === undefined) {
    return {};
  }

  if (!isObject(value) || Object.values(value).some((text) => typeof text !== "string")) {
    throw new Error(`${what} must be an object of texts.`);
  }

  return { ...(value as Record<string, string>) };
}

/** Reads one server; throws with a message for the user when it cannot be used. */
export function readServer(name: string, value: unknown): McpServer {
  if (!isObject(value)) {
    throw new Error(`"${name}" must be an object with "command" or "url".`);
  }

  const { type, command, url } = value;

  if (type === "sse") {
    throw new Error(`"${name}" uses the old SSE connection, which seien cannot use.`);
  }

  if (typeof url === "string") {
    const problem = endpointProblem(url);

    if (problem !== undefined) {
      throw new Error(
        problem === "insecure"
          ? `The address of "${name}" must start with https:// outside your own network.`
          : `The address of "${name}" is not a valid URL.`,
      );
    }

    return { url, headers: textsOf(value.headers, `The headers of "${name}"`) };
  }

  if (typeof command !== "string" || command.trim() === "") {
    throw new Error(`"${name}" needs a "command" to start or a "url".`);
  }

  const { args = [], cwd } = value;

  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
    throw new Error(`The args of "${name}" must be a list of texts.`);
  }

  return {
    command: command.trim(),
    args: args as string[],
    env: textsOf(value.env, `The env of "${name}"`),
    ...(typeof cwd === "string" ? { cwd } : {}),
  };
}

/** Reads the servers of `{"mcpServers": {…}}`, or of the inner object alone. */
export function readServers(value: unknown): McpServers {
  const servers = isObject(value) && "mcpServers" in value ? value.mcpServers : value;

  if (!isObject(servers)) {
    throw new Error('The servers must look like {"mcpServers": {"name": {…}}}.');
  }

  const names = Object.keys(servers);

  if (names.length > maxServers) {
    throw new Error(`seien can use at most ${maxServers} servers.`);
  }

  return Object.fromEntries(names.map((name) => [name, readServer(name, servers[name])]));
}

/** Where a server's secrets go. They stay with it, and do not follow it somewhere else. */
const placeOf = (server: McpServer): string =>
  isRemote(server) ? new URL(server.url).origin : JSON.stringify([server.command, server.args]);

export const samePlace = (a: McpServer | undefined, b: McpServer | undefined): boolean =>
  a !== undefined && b !== undefined && placeOf(a) === placeOf(b);

const secretsOf = (server: McpServer) => (isRemote(server) ? server.headers : server.env);

/** The JSON for the page, without the values that may be secret. */
export function coverServers(servers: McpServers): string {
  const covered = Object.fromEntries(
    Object.entries(servers).map(([name, server]) => {
      const secrets = Object.fromEntries(
        Object.keys(secretsOf(server)).map((key) => [key, coveredValue]),
      );

      return [
        name,
        isRemote(server) ? { ...server, headers: secrets } : { ...server, env: secrets },
      ];
    }),
  );

  return JSON.stringify({ mcpServers: covered }, null, 2);
}

/** Reads what the user typed, and puts the saved values back where they left them covered. */
export function parseServers(text: string, saved: McpServers): McpServers {
  if (text.trim() === "") {
    return {};
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`This is not valid JSON: ${(error as Error).message}`, { cause: error });
  }

  const servers = readServers(parsed);

  for (const [name, server] of Object.entries(servers)) {
    const secrets = secretsOf(server);

    for (const [key, value] of Object.entries(secrets)) {
      if (value !== coveredValue) {
        continue;
      }

      const before = saved[name];
      const kept = before && samePlace(before, server) ? secretsOf(before)[key] : undefined;

      if (kept === undefined) {
        throw new Error(`Enter the value of ${key} for "${name}" again.`);
      }

      secrets[key] = kept;
    }
  }

  return servers;
}

/** Every value that must not turn up in the log. Short ones are words, not keys. */
export function secretValues(servers: McpServers): string[] {
  return Object.values(servers)
    .flatMap((server) => Object.values(secretsOf(server)))
    .flatMap((value) => [value, ...value.split(/\s+/)])
    .filter((value) => value.length >= 8 && !URL.canParse(value));
}
