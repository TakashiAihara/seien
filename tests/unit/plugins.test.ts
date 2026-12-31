import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginChoice } from "../../src/main/extension-store";
import { createPluginHost } from "../../src/main/plugin-host";
import { inside, readFrontmatter, readPlugins } from "../../src/main/plugins";

const skill = (name: string, description: string, body = "Do it.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;

/** Writes the files, given by their path below a plugins folder. */
function folderOf(files: Record<string, unknown>): string {
  const directory = join(mkdtempSync(join(tmpdir(), "seien-plugins-")), "plugins");

  for (const [path, content] of Object.entries(files)) {
    const file = join(directory, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  }

  return directory;
}

const notes = {
  "notes/.claude-plugin/plugin.json": {
    name: "notes",
    displayName: "My notes",
    version: "1.2.0",
    description: "Keeps notes.",
    userConfig: { token: { title: "Token", sensitive: true } },
  },
  "notes/.mcp.json": {
    mcpServers: {
      local: {
        command: "node",
        args: ["${CLAUDE_PLUGIN_ROOT}/server.mjs", "${MODE:-quiet}"],
        env: { TOKEN: "${user_config.token}", DATA: "${CLAUDE_PLUGIN_DATA}" },
      },
    },
  },
  "notes/skills/tidy/SKILL.md": skill(
    "tidy",
    "Tidies notes.",
    "See more.md in ${CLAUDE_PLUGIN_ROOT}.",
  ),
  "notes/skills/tidy/more.md": "Sort them.",
};

function hostOf(directory: string) {
  const choices: Record<string, PluginChoice> = {};
  const host = createPluginHost({
    directory,
    store: {
      plugins: () => choices,
      setPlugin: (folder, choice) => void (choices[folder] = choice),
    },
  });

  return { host, choices };
}

test("reads a plugin's servers, skills and what it needs", () => {
  const [plugin] = readPlugins(folderOf(notes));

  expect(plugin).toMatchObject({
    folder: "notes",
    name: "My notes",
    version: "1.2.0",
    needs: [{ name: "user_config.token", label: "Token" }],
    skills: [{ name: "tidy", description: "Tidies notes." }],
  });
  expect(plugin!.problem).toBeUndefined();
});

test("reads servers from the manifest, a folder without one, and a lone skill", () => {
  const plugins = readPlugins(
    folderOf({
      "a/.claude-plugin/plugin.json": {
        name: "a",
        mcpServers: { x: { url: "https://x.example" } },
      },
      "b/.claude-plugin/plugin.json": { name: "b", mcpServers: "./servers.json", skills: "./more" },
      "b/servers.json": { y: { command: "y" } },
      "b/more/one/SKILL.md": skill("one", "One."),
      "c/SKILL.md": skill("c", "C."),
      "d/readme.md": "nothing",
      "e/.claude-plugin/plugin.json": "{",
      "f/.claude-plugin/plugin.json": { name: "f", mcpServers: "../b/servers.json" },
      ".hidden/SKILL.md": skill("h", "H."),
    }),
  );

  expect(plugins.map(({ folder }) => folder)).toEqual(["a", "b", "c", "d", "e", "f"]);
  expect(Object.keys(plugins[0]!.servers)).toEqual(["x"]);
  expect(Object.keys(plugins[1]!.servers)).toEqual(["y"]);
  expect(plugins[1]!.skills.map(({ name }) => name)).toEqual(["one"]);
  expect(plugins[2]!.skills.map(({ name }) => name)).toEqual(["c"]);
  expect(plugins[3]!.problem).toContain("no MCP servers and no skills");
  expect(plugins[4]!.problem).toContain("plugin.json could not be read");
  expect(plugins[5]!.problem).toContain("outside the plugin");
  expect(readPlugins("/nowhere")).toEqual([]);
});

test("starts nothing until the user turns it on with the values it needs", () => {
  const directory = folderOf(notes);
  const { host, choices } = hostOf(directory);
  expect(host.servers()).toEqual({});
  expect(host.skills()).toEqual([]);
  expect(host.rows()).toMatchObject([
    {
      on: false,
      starts: ["node ${CLAUDE_PLUGIN_ROOT}/server.mjs ${MODE:-quiet}"],
      skills: ["tidy"],
    },
  ]);

  expect(() => host.set("notes", true, {})).toThrow("Enter Token.");
  expect(choices).toEqual({});

  host.set("notes", true, { "user_config.token": " secret " });
  const root = join(directory, "notes");
  expect(host.servers()).toEqual({
    "notes/local": {
      command: "node",
      args: [`${root}/server.mjs`, "quiet"],
      env: { TOKEN: "secret", DATA: join(dirname(directory), "plugin-data", "notes") },
      cwd: root,
    },
  });

  const [tidy] = host.skills();
  expect(tidy!.read()).toBe(`See more.md in ${root}.`);
  expect(tidy!.read("more.md")).toBe("Sort them.");
  expect(() => tidy!.read("../../../../settings.json")).toThrow("outside the plugin");
  expect(() => tidy!.read("none.md")).toThrow();

  // The value stays saved while the plugin is off.
  host.set("notes", false, {});
  expect(host.servers()).toEqual({});
  host.set("notes", true, {});
  expect(Object.keys(host.servers())).toEqual(["notes/local"]);
});

test("turns a plugin off when what it starts has changed", () => {
  const directory = folderOf(notes);
  const { host } = hostOf(directory);
  host.set("notes", true, { "user_config.token": "secret" });
  writeFileSync(
    join(directory, "notes/.mcp.json"),
    JSON.stringify({ mcpServers: { local: { command: "other" } } }),
  );
  host.rescan();

  expect(host.servers()).toEqual({});
  expect(host.rows()[0]!.problem).toContain("has changed");
});

test("tells skills with the same name apart", () => {
  const { host } = hostOf(
    folderOf({ "a/SKILL.md": skill("tea", "A."), "b/SKILL.md": skill("tea", "B.") }),
  );
  host.set("a", true, {});
  host.set("b", true, {});

  expect(host.skills().map(({ name }) => name)).toEqual(["tea", "b:tea"]);
});

test("does not follow a link out of the plugin", () => {
  const directory = folderOf({ "a/SKILL.md": skill("a", "A."), "b/secret.txt": "x" });
  // Windows lets only some users make links to files; a junction to a folder always works.
  symlinkSync(join(directory, "b"), join(directory, "a", "out"), "junction");

  expect(() => inside(join(directory, "a"), "out/secret.txt")).toThrow("outside");
  expect(inside(join(directory, "a"), "SKILL.md")).toBe(join(directory, "a", "SKILL.md"));
});

test("reads the fields of a skill in the forms they come in", () => {
  expect(
    readFrontmatter(
      `---\r\nname: "a b"\r\ndescription: >-\r\n  one\r\n  two\r\nmetadata:\r\n  x: y\r\n---\r\nbody`,
    ),
  ).toEqual({
    fields: { name: "a b", description: "one two", metadata: "x: y" },
    body: "body",
  });
  expect(readFrontmatter("no fields")).toEqual({ fields: {}, body: "no fields" });
});
