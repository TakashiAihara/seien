/** The most characters the instructions can have. */
export const maxInstructionsLength = 4000;

export type KeyState = "none" | "saved" | "unreadable";

/** The connection settings as the settings window shows them. Keys are never sent to the page. */
export type ConnectionForm = {
  kaneoUrl: string;
  kaneoProjectId: string;
  llmModel: string;
  instructions: string;
  deciderUrl: string;
  deciderModel: string;
  intervalMinutes: number;
  /** Which keys are already saved, and which of those the system cannot decrypt right now. */
  saved: { kaneo: KeyState; llm: KeyState; decider: KeyState };
  /** False when the operating system offers no way to encrypt the saved keys. */
  encrypted: boolean;
};

/** What the page sends on save. An empty key keeps the saved one; null removes it. */
export type ConnectionUpdate = {
  kaneoUrl: string;
  kaneoProjectId: string;
  llmModel: string;
  instructions: string;
  deciderUrl: string;
  deciderModel: string;
  intervalMinutes: number;
  keys: { kaneo: string | null; llm: string | null; decider: string | null };
};

export type SaveResult = { ok: true } | { ok: false; error: string };

export type SettingsApi = {
  load(): Promise<ConnectionForm>;
  save(update: ConnectionUpdate): Promise<SaveResult>;
};
