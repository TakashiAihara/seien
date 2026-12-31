import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

import { type McpServers, readServer } from "./mcp-config";

/** Instructions for one kind of work, which the model reads when it needs them. */
export type Skill = { name: string; description: string; folder: string; file: string };

/** A value the plugin's servers need from the user, such as a key. */
export type Need = { name: string; label: string };

/**
 * A folder that brings servers and skills, in the form Claude Code uses. seien never runs anything of
 * it in its own process.
 */
export type Plugin = {
  /** The name of its folder, which tells it from the others. */
  folder: string;
  root: string;
  name: string;
  version?: string;
  description?: string;
  /** Why it cannot be used, for the user. */
  problem?: string;
  /** The servers as they are written, with their placeholders. */
  servers: Record<string, unknown>;
  needs: Need[];
  skills: Skill[];
  /** Changes with what the plugin would start, so that the user's yes does not cover something else. */
  digest: string;
};

const maxPlugins = 50;
const maxSkills = 50;
const maxSkillLength = 50_000;
const placeholder = /\$\{([A-Za-z0-9_.-]+?)(?::-([^}]*))?\}/g;
const folders = new Set(["CLAUDE_PLUGIN_ROOT", "CLAUDE_PLUGIN_DATA"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** A path inside the plugin; throws for one that leads out of it, also through a link. */
export function inside(root: string, path: string): string {
  const full = resolve(root, path);
  const real = existsSync(full) ? realpathSync(full) : full;
  const base = existsSync(full) ? realpathSync(root) : resolve(root);

  if (real !== base && !real.startsWith(base + sep)) {
    throw new Error(`"${path}" is outside the plugin.`);
  }

  return full;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${basename(file)} could not be read: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

/** The fields at the top of a SKILL.md. Knows the plain, quoted and folded texts that occur there. */
export function readFrontmatter(text: string): { fields: Record<string, string>; body: string } {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);

  if (!match) {
    return { fields: {}, body: text };
  }

  const fields: Record<string, string> = {};
  let current: string | undefined;

  for (const line of match[1]!.split(/\r?\n/)) {
    const field = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);

    if (field) {
      current = field[1]!;
      const value = field[2]!.trim();
      fields[current] = /^[|>][+-]?$/.test(value) ? "" : value.replace(/^(["'])(.*)\1$/, "$2");
    } else if (current !== undefined && /^\s+\S/.test(line)) {
      fields[current] = `${fields[current]} ${line.trim()}`.trim();
    }
  }

  return { fields, body: text.slice(match[0].length) };
}

function readSkill(folder: string, file: string): Skill | undefined {
  const { fields } = readFrontmatter(readFileSync(file, "utf8"));
  const description = textOf(fields.description);

  // Without a description the model could not tell when to read it.
  return description === undefined
    ? undefined
    : {
        name: (textOf(fields.name) ?? basename(folder)).slice(0, 64),
        description: description.slice(0, 1024),
        folder,
        file,
      };
}

function findSkills(root: string, manifest: Record<string, unknown>): Skill[] {
  const places = [manifest.skills ?? []].flat().filter((path) => typeof path === "string");
  const candidates = new Set<string>();

  for (const place of ["./skills", ...(places as string[])]) {
    const folder = inside(root, place);

    if (existsSync(join(folder, "SKILL.md"))) {
      candidates.add(folder);
    } else if (existsSync(folder) && statSync(folder).isDirectory()) {
      for (const name of readdirSync(folder).sort()) {
        if (existsSync(join(folder, name, "SKILL.md"))) {
          candidates.add(inside(root, join(folder, name)));
        }
      }
    }
  }

  if (candidates.size === 0 && existsSync(join(root, "SKILL.md"))) {
    candidates.add(root);
  }

  return [...candidates]
    .slice(0, maxSkills)
    .flatMap((folder) => readSkill(folder, inside(root, join(folder, "SKILL.md"))) ?? []);
}

function findServers(root: string, manifest: Record<string, unknown>): Record<string, unknown> {
  const inFile = (path: string): unknown => {
    const content = readJson(inside(root, path));

    return isObject(content) && "mcpServers" in content ? content.mcpServers : content;
  };
  const standard = existsSync(join(root, ".mcp.json")) ? inFile("./.mcp.json") : {};
  const own =
    typeof manifest.mcpServers === "string" ? inFile(manifest.mcpServers) : manifest.mcpServers;
  const servers = {
    ...(isObject(standard) ? standard : {}),
    ...(isObject(own) ? own : {}),
  };

  return servers;
}

function findNeeds(servers: Record<string, unknown>, manifest: Record<string, unknown>): Need[] {
  const needs = new Map<string, Need>();
  const config = isObject(manifest.userConfig) ? manifest.userConfig : {};

  for (const [, name, fallback] of JSON.stringify(servers).matchAll(placeholder)) {
    if (!folders.has(name!) && fallback === undefined) {
      const option = config[name!.replace(/^user_config\./, "")];
      const label = (isObject(option) && textOf(option.title)) || name!;
      needs.set(name!, { name: name!, label });
    }
  }

  return [...needs.values()];
}

function readPlugin(root: string): Plugin {
  const folder = basename(root);
  const plugin: Plugin = {
    folder,
    root,
    name: folder,
    servers: {},
    needs: [],
    skills: [],
    digest: "",
  };

  try {
    const file = join(root, ".claude-plugin", "plugin.json");
    const manifest = existsSync(file) ? readJson(file) : {};

    if (!isObject(manifest)) {
      throw new Error("plugin.json must be an object.");
    }

    plugin.name = textOf(manifest.displayName) ?? textOf(manifest.name) ?? folder;
    const version = textOf(manifest.version);
    const description = textOf(manifest.description);

    if (version !== undefined) {
      plugin.version = version;
    }

    if (description !== undefined) {
      plugin.description = description.slice(0, 500);
    }

    plugin.servers = findServers(root, manifest);
    plugin.needs = findNeeds(plugin.servers, manifest);
    plugin.skills = findSkills(root, manifest);

    if (Object.keys(plugin.servers).length === 0 && plugin.skills.length === 0) {
      throw new Error("It has no MCP servers and no skills, which is all that seien can use.");
    }
  } catch (error) {
    plugin.problem = error instanceof Error ? error.message : String(error);
  }

  plugin.digest = createHash("sha256").update(JSON.stringify(plugin.servers)).digest("hex");

  return plugin;
}

/** Every plugin in the folder, in the order of their folders' names. */
export function readPlugins(directory: string): Plugin[] {
  if (!existsSync(directory)) {
    return [];
  }

  return readdirSync(directory)
    .filter((name) => !name.startsWith("."))
    .sort()
    .map((name) => join(directory, name))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory())
    .slice(0, maxPlugins)
    .map(readPlugin);
}

/** What a command or an address looks like to the user before they turn the plugin on. */
export function describeServers({ servers }: Plugin): string[] {
  return Object.values(servers).map((server) => {
    const { command, args, url } = (server ?? {}) as Record<string, unknown>;

    return typeof url === "string"
      ? url
      : [command, ...(Array.isArray(args) ? args : [])].map(String).join(" ");
  });
}

function fill(value: unknown, values: Record<string, string>): unknown {
  if (typeof value === "string") {
    return value.replaceAll(
      placeholder,
      (whole, name: string, fallback?: string) => values[name] ?? fallback ?? whole,
    );
  }

  if (Array.isArray(value)) {
    return value.map((entry) => fill(entry, values));
  }

  return isObject(value)
    ? Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, fill(entry, values)]))
    : value;
}

/** The plugin's servers ready to connect, named after its folder. Throws when one cannot be used. */
export function serversOf(
  plugin: Plugin,
  values: Record<string, string>,
  dataFolder: string,
): McpServers {
  const missing = plugin.needs.filter(({ name }) => !values[name]);

  if (missing.length > 0) {
    throw new Error(`Enter ${missing.map(({ label }) => label).join(", ")}.`);
  }

  const all = { ...values, CLAUDE_PLUGIN_ROOT: plugin.root, CLAUDE_PLUGIN_DATA: dataFolder };

  return Object.fromEntries(
    Object.entries(plugin.servers).map(([name, raw]) => {
      const server = readServer(name, fill(raw, all));

      return [
        `${plugin.folder}/${name}`,
        "url" in server ? server : { cwd: plugin.root, ...server },
      ];
    }),
  );
}

/** A skill's instructions, or a text file next to them. */
export function readSkillFile(plugin: Plugin, skill: Skill, dataFolder: string, path = ""): string {
  const wanted = path === "" ? skill.file : inside(skill.folder, path);
  const file = inside(plugin.root, wanted);
  const content = readFileSync(file);

  if (content.includes(0)) {
    throw new Error("This is not a text file.");
  }

  const text = content.toString("utf8");
  const body = file === skill.file ? readFrontmatter(text).body : text;
  const filled = String(
    fill(body, { CLAUDE_PLUGIN_ROOT: plugin.root, CLAUDE_PLUGIN_DATA: dataFolder }),
  );

  return filled.length > maxSkillLength
    ? `${filled.slice(0, maxSkillLength)}\n[cut off here]`
    : filled;
}

export const pluginDataFolder = (directory: string, { folder }: Plugin) =>
  join(dirname(directory), "plugin-data", folder);
