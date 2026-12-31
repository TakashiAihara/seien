import { readFileSync } from "node:fs";

import { writeJsonFile } from "./json-file";
import { type McpServers, readServers, samePlace } from "./mcp-config";
import type { Cipher } from "./secrets";

/** Which tools the user freed from asking first, or not, by server and tool. */
export type Permissions = Record<string, Record<string, boolean>>;

/** What the user decided about a plugin, by its folder. */
export type PluginChoice = {
  /** What it started when the user turned it on; absent while it is off. */
  approved?: string;
  /** The values it asked for, such as keys. */
  values: Record<string, string>;
};

type Extensions = {
  servers: McpServers;
  permissions: Permissions;
  taskPlace: string;
  plugins: Record<string, PluginChoice>;
};

/** The servers and what they may do. They hold keys, so the whole file is encrypted. */
export type ExtensionStore = {
  servers(): McpServers;
  permissions(): Permissions;
  /** In the user's words: where the model finds their tasks with the tools. Empty for nowhere. */
  taskPlace(): string;
  /** Whether the file holds something the system cannot decrypt right now. */
  unreadable(): boolean;
  setServers(servers: McpServers, taskPlace: string): void;
  setFree(server: string, tool: string, free: boolean): void;
  plugins(): Record<string, PluginChoice>;
  setPlugin(folder: string, choice: PluginChoice): void;
  onChange(listener: () => void): void;
};

function readPermissions(value: unknown): Permissions {
  const permissions: Permissions = {};

  for (const [server, tools] of Object.entries((value ?? {}) as Record<string, unknown>)) {
    permissions[server] = Object.fromEntries(
      Object.entries((tools ?? {}) as Record<string, unknown>).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  }

  return permissions;
}

function readChoices(value: unknown): Record<string, PluginChoice> {
  return Object.fromEntries(
    Object.entries((value ?? {}) as Record<string, Partial<PluginChoice> | null>).map(
      ([folder, choice]) => [
        folder,
        {
          values: Object.fromEntries(
            Object.entries(choice?.values ?? {}).filter(([, text]) => typeof text === "string"),
          ),
          ...(typeof choice?.approved === "string" ? { approved: choice.approved } : {}),
        },
      ],
    ),
  );
}

export function createExtensionStore(file: string, cipher: Cipher): ExtensionStore {
  let current: Extensions = { servers: {}, permissions: {}, taskPlace: "", plugins: {} };
  let unreadable = false;
  const listeners: (() => void)[] = [];

  try {
    const { encrypted, value } = JSON.parse(readFileSync(file, "utf8")) as {
      encrypted?: unknown;
      value?: unknown;
    };

    if (typeof value === "string") {
      const plain = encrypted === true ? cipher.decryptString(Buffer.from(value, "base64")) : value;
      const { servers, permissions, taskPlace, plugins } = JSON.parse(plain) as Record<
        string,
        unknown
      >;
      current = {
        servers: readServers(servers),
        permissions: readPermissions(permissions),
        taskPlace: typeof taskPlace === "string" ? taskPlace : "",
        plugins: readChoices(plugins),
      };
    }
  } catch (error) {
    // Left as it is: a keyring that is only locked right now must not cost the user their servers.
    unreadable = (error as NodeJS.ErrnoException).code !== "ENOENT";

    if (unreadable) {
      console.warn("Failed to read the extensions", error);
    }
  }

  function save(next: Extensions): void {
    const encrypted = cipher.isEncryptionAvailable();
    const plain = JSON.stringify(next);
    writeJsonFile(file, {
      encrypted,
      value: encrypted ? cipher.encryptString(plain).toString("base64") : plain,
    });
    current = next;
    unreadable = false;
    listeners.forEach((listener) => listener());
  }

  return {
    servers: () => current.servers,
    permissions: () => current.permissions,
    taskPlace: () => current.taskPlace,
    unreadable: () => unreadable,
    onChange: (listener) => void listeners.push(listener),

    setServers(servers, taskPlace) {
      // What the user allowed one server does not hold for another that takes its name.
      const permissions = Object.fromEntries(
        Object.entries(current.permissions).filter(
          ([name]) =>
            samePlace(current.servers[name], servers[name]) ||
            // The servers of plugins.
            !(name in current.servers || name in servers),
        ),
      );
      save({ ...current, servers, permissions, taskPlace });
    },

    plugins: () => current.plugins,

    setPlugin(folder, choice) {
      const same = current.plugins[folder]?.approved === choice.approved;
      const permissions = Object.fromEntries(
        Object.entries(current.permissions).filter(
          ([name]) => same || !name.startsWith(`${folder}/`),
        ),
      );
      save({ ...current, permissions, plugins: { ...current.plugins, [folder]: choice } });
    },

    setFree(server, tool, free) {
      const { permissions } = current;
      save({
        ...current,
        permissions: { ...permissions, [server]: { ...permissions[server], [tool]: free } },
      });
    },
  };
}
