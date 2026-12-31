import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createActivityLog } from "../../src/main/activity-log";
import { createExtensionStore } from "../../src/main/extension-store";
import { canFind, createToolbox, resultText, type Toolbox, toolId } from "../../src/main/mcp";
import {
  coverServers,
  type McpServers,
  parseServers,
  readServers,
  secretValues,
} from "../../src/main/mcp-config";

const script = resolve(import.meta.dirname, "../fixtures/mcp-server.mjs");
const notes = { command: "node", args: [script], env: { NOTES_KEY: "notes-test-key" } };
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from(plain).reverse(),
  decryptString: (encrypted: Buffer) => Buffer.from(encrypted).reverse().toString(),
};
const file = () => join(mkdtempSync(join(tmpdir(), "seien-ext-")), "extensions.json");

let toolbox: Toolbox | undefined;

afterEach(async () => {
  await toolbox?.close();
  toolbox = undefined;
});

function open(servers: McpServers) {
  const logged: Record<string, unknown>[] = [];
  const log = createActivityLog({
    sink: (line) => logged.push(JSON.parse(line)),
    secrets: () => secretValues(servers),
  });
  toolbox = createToolbox({ version: "1", log });
  toolbox.use(servers);

  return { box: toolbox, logged };
}

test("reads the usual form of the servers, and explains what is wrong", () => {
  expect(
    readServers({
      mcpServers: {
        a: { command: " npx ", args: ["-y", "x"] },
        b: { type: "http", url: "https://b.example/mcp", headers: { Authorization: "Bearer x" } },
      },
    }),
  ).toEqual({
    a: { command: "npx", args: ["-y", "x"], env: {} },
    b: { url: "https://b.example/mcp", headers: { Authorization: "Bearer x" } },
  });
  expect(readServers({ a: { command: "x" } })).toHaveProperty("a");

  for (const [server, problem] of [
    [{}, "needs a"],
    [{ url: "http://b.example" }, "must start with https"],
    [{ url: "nope" }, "not a valid URL"],
    [{ type: "sse", url: "https://b.example" }, "SSE"],
    [{ command: "x", args: "y" }, "list of texts"],
    [{ command: "x", env: { A: 1 } }, "object of texts"],
  ] as const) {
    expect(() => readServers({ a: server })).toThrow(problem);
  }

  expect(() => parseServers("{", {})).toThrow("not valid JSON");
  expect(parseServers("  ", { notes })).toEqual({});
});

test("covers the secrets, and puts them back only for the same server", () => {
  const covered = coverServers({ notes });
  expect(covered).not.toContain("notes-test-key");
  expect(parseServers(covered, { notes })).toEqual({ notes });

  const moved = covered.replace('"node"', '"other"');
  expect(() => parseServers(moved, { notes })).toThrow("Enter the value of NOTES_KEY");

  const remote = { r: { url: "https://a.example/mcp", headers: { "X-Key": "secret-value" } } };
  const other = coverServers(remote).replace("a.example", "b.example");
  expect(() => parseServers(other, remote)).toThrow("X-Key");
});

test("knows the values that must stay out of the log", () => {
  expect(
    secretValues({
      a: { url: "https://a", headers: { Authorization: "Bearer abcdefgh1" } },
      b: { command: "x", args: [], env: { URL: "https://kaneo.example", SHORT: "on" } },
    }),
  ).toEqual(["Bearer abcdefgh1", "abcdefgh1"]);
});

test("keeps servers and permissions encrypted, and drops permissions of another server", () => {
  const path = file();
  const store = createExtensionStore(path, cipher);
  store.setServers({ notes }, "my notes");
  store.setFree("notes", "add_note", true);
  expect(readFileSync(path, "utf8")).not.toContain("notes-test-key");

  const again = createExtensionStore(path, cipher);
  expect(again.servers()).toEqual({ notes });
  expect(again.permissions()).toEqual({ notes: { add_note: true } });
  expect(again.taskPlace()).toBe("my notes");

  again.setServers({ notes: { ...notes, env: { NOTES_KEY: "new-key-value" } } }, "");
  expect(again.permissions()).toEqual({ notes: { add_note: true } });
  again.setServers({ notes: { ...notes, args: ["other.mjs"] } }, "");
  expect(again.permissions()).toEqual({});

  // Also when the other server takes the name later.
  again.setFree("notes", "add_note", true);
  again.setServers({}, "");
  again.setServers({ notes }, "");
  expect(again.permissions()).toEqual({});
});

test("leaves a file it cannot decrypt as it is", () => {
  const path = file();
  const content = JSON.stringify({ encrypted: true, value: "AAAA" });
  writeFileSync(path, content);
  const locked = {
    ...cipher,
    decryptString: () => {
      throw new Error("locked");
    },
  };
  const store = createExtensionStore(path, locked);

  expect(store.unreadable()).toBe(true);
  expect(store.servers()).toEqual({});
  expect(readFileSync(path, "utf8")).toBe(content);
});

test("names tools so that every model accepts them", () => {
  expect(toolId("my notes", "add.note", new Set())).toBe("my_notes__add_note");
  expect(toolId("a", "b", new Set(["a__b"]))).toBe("a__b_2");
  expect(toolId("s".repeat(80), "t".repeat(80), new Set()).length).toBeLessThanOrEqual(64);
});

test("finds a command as a name and as a file", () => {
  const find = (command: string, cwd?: string) =>
    canFind({ command, args: [], env: {}, ...(cwd === undefined ? {} : { cwd }) });

  expect(find("node")).toBe(true);
  expect(find(process.execPath)).toBe(true);
  expect(find("./mcp-server.mjs", dirname(script))).toBe(true);
  expect(find("./nothing.mjs", dirname(script))).toBe(false);
  expect(find("seien-no-such-program")).toBe(false);
  expect(canFind({ command: "node", args: [], env: { PATH: tmpdir() } })).toBe(false);
});

test("puts a tool's answer into words", () => {
  expect(
    resultText({
      content: [
        { type: "text", text: "a" },
        { type: "image", data: "…" },
        { type: "resource", resource: { uri: "file:///x", text: "b" } },
      ],
    }),
  ).toBe("a\n[image, not shown]\nb");
  expect(resultText({ content: [], structuredContent: { n: 1 } })).toBe('{"n":1}');
  expect(resultText({ content: [] })).toBe("(no output)");
  expect(resultText({ content: [{ type: "text", text: "x".repeat(30_000) }] })).toContain(
    "30000 characters",
  );
});

test("starts a server, uses its tools, and notices when it stops", async () => {
  const { box, logged } = open({ notes });
  const tools = await box.tools();
  expect(tools.map(({ id, readOnly }) => [id, readOnly])).toEqual([
    ["notes__read_notes", true],
    ["notes__add_note", false],
    ["notes__crash", false],
  ]);

  await box.call(tools[1]!, { text: "Tea is out." });
  expect(await box.call(tools[0]!, {})).toEqual({
    text: "Milk is in the fridge.\nTea is out.",
    failed: false,
  });

  // Whether the call fails first or the server is known to be gone first is up to the system.
  const crashed = await box.call(tools[2]!, {}).catch(() => ({ failed: true }));
  expect(crashed).toMatchObject({ failed: true });

  while (box.states()[0]!.state === "ready") {
    await Bun.sleep(5);
  }

  expect(box.states()).toMatchObject([
    { state: "failed", problem: "The server stopped.", tools: [] },
  ]);
  expect(await box.call(tools[0]!, {})).toMatchObject({ failed: true });

  box.retry("notes");
  expect(await box.tools()).toHaveLength(3);
  expect(JSON.stringify(logged)).not.toContain("notes-test-key");
});

test("says why a server cannot be used, and lets go of one that was removed", async () => {
  const refusing = Bun.serve({ port: 0, fetch: () => new Response("no", { status: 401 }) });
  const { box } = open({
    missing: { command: "seien-no-such-program", args: [], env: {} },
    broken: { ...notes, env: { NOTES_KEY: "wrong" } },
    refusing: { url: `http://127.0.0.1:${refusing.port}/mcp`, headers: {} },
  });
  await box.tools();
  const problems = Object.fromEntries(box.states().map(({ name, problem }) => [name, problem]));
  void refusing.stop(true);

  expect(problems.missing).toContain("Is it installed?");
  expect(problems.broken).toContain("NOTES_KEY is wrong");
  expect(problems.refusing).toContain("refused the key");

  box.use({});
  expect(box.states()).toEqual([]);
});
