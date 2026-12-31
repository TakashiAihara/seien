/** One tool of a server, as the extensions window shows it. */
export type ToolRow = {
  name: string;
  description: string;
  /** Whether the server says that it only reads. */
  readOnly: boolean;
  /** Whether the avatar may use it without asking the user first. */
  free: boolean;
};

export type ServerRow = {
  name: string;
  state: "connecting" | "ready" | "failed";
  /** Why it failed, in words for the user. */
  problem?: string;
  tools: ToolRow[];
};

export type ExtensionsForm = {
  /** The servers as JSON, in the usual `mcpServers` form, with every saved secret covered up. */
  servers: string;
  rows: ServerRow[];
  /** False when the operating system offers no way to encrypt the saved secrets. */
  encrypted: boolean;
  /** Whether servers are saved that the system cannot decrypt right now. */
  unreadable: boolean;
};

export type ExtensionsResult = { ok: true } | { ok: false; error: string };

export type ExtensionsApi = {
  load(): Promise<ExtensionsForm>;
  /** Saves the JSON and connects to the servers in it. */
  save(servers: string): Promise<ExtensionsResult>;
  /** Lets the avatar use a tool without asking, or makes it ask. */
  setFree(server: string, tool: string, free: boolean): Promise<void>;
  /** Tries again to connect to a server that failed. */
  retry(server: string): Promise<void>;
  onChange(listener: (rows: ServerRow[]) => void): void;
};

/** Stands for a saved value that the page does not get to see. */
export const coveredValue = "(saved)";
