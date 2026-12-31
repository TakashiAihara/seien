import { mkdirSync } from "node:fs";

import type { PluginRow } from "../shared/extensions-api";
import type { ExtensionStore } from "./extension-store";
import type { McpServers } from "./mcp-config";
import {
  describeServers,
  type Plugin,
  pluginDataFolder,
  readPlugins,
  readSkillFile,
  serversOf,
} from "./plugins";

/** A skill of a plugin that is on, as the model gets it. */
export type UsableSkill = {
  name: string;
  description: string;
  /** The instructions, or another text file of the skill. Throws when there is no such file. */
  read(file?: string): string;
};

/** The plugins in the folder, and those of them the user turned on. */
export type PluginHost = {
  rows(): PluginRow[];
  servers(): McpServers;
  skills(): UsableSkill[];
  /** Turns a plugin on or off. An empty value keeps the saved one. */
  set(folder: string, on: boolean, values: Record<string, string>): void;
  /** Reads the folder again. */
  rescan(): void;
};

export function createPluginHost(options: {
  directory: string;
  store: Pick<ExtensionStore, "plugins" | "setPlugin">;
}): PluginHost {
  const { directory, store } = options;
  let plugins = readPlugins(directory);
  const valuesOf = ({ folder }: Plugin) => store.plugins()[folder]?.values ?? {};
  const wasApproved = ({ folder }: Plugin) => store.plugins()[folder]?.approved;
  const isOn = (plugin: Plugin) =>
    plugin.problem === undefined && wasApproved(plugin) === plugin.digest;
  const dataOf = (plugin: Plugin) => pluginDataFolder(directory, plugin);

  function serversOrProblem(plugin: Plugin): { servers: McpServers; problem?: string } {
    try {
      return { servers: serversOf(plugin, valuesOf(plugin), dataOf(plugin)) };
    } catch (error) {
      return { servers: {}, problem: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    rows: () =>
      plugins.map((plugin) => {
        const on = isOn(plugin);
        const approved = wasApproved(plugin);
        const problem =
          plugin.problem ??
          (on
            ? serversOrProblem(plugin).problem
            : approved !== undefined
              ? "What it starts has changed. Look it over, and turn it on again."
              : undefined);

        return {
          folder: plugin.folder,
          name: plugin.name,
          version: plugin.version ?? "",
          description: plugin.description ?? "",
          starts: describeServers(plugin),
          skills: plugin.skills.map(({ name }) => name),
          needs: plugin.needs.map(({ name, label }) => ({
            name,
            label,
            saved: Boolean(valuesOf(plugin)[name]),
          })),
          on,
          usable: plugin.problem === undefined,
          ...(problem === undefined ? {} : { problem }),
        };
      }),

    servers: () =>
      Object.assign({}, ...plugins.filter(isOn).map((plugin) => serversOrProblem(plugin).servers)),

    skills() {
      const taken = new Set<string>();

      return plugins.filter(isOn).flatMap((plugin) =>
        plugin.skills.map((skill) => {
          const name = taken.has(skill.name) ? `${plugin.folder}:${skill.name}` : skill.name;
          taken.add(name);

          return {
            name,
            description: skill.description,
            read: (file?: string) => readSkillFile(plugin, skill, dataOf(plugin), file),
          };
        }),
      );
    },

    set(folder, on, values) {
      const plugin = plugins.find((candidate) => candidate.folder === folder);

      if (!plugin || (on && plugin.problem !== undefined)) {
        throw new Error("This plugin cannot be used.");
      }

      const entered = Object.fromEntries(
        plugin.needs.flatMap(({ name }) => {
          const value = values[name]?.trim() || valuesOf(plugin)[name];
          return value ? [[name, value]] : [];
        }),
      );

      if (on) {
        // Tells the user what is missing before anything is saved.
        serversOf(plugin, entered, dataOf(plugin));
        mkdirSync(dataOf(plugin), { recursive: true });
      }

      store.setPlugin(folder, {
        values: entered,
        ...(on ? { approved: plugin.digest } : {}),
      });
    },

    rescan() {
      mkdirSync(directory, { recursive: true });
      plugins = readPlugins(directory);
    },
  };
}
