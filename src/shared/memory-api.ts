/** What the avatar knows about the user, and what it learned about its own part. */
export const notebooks = ["user", "self"] as const;
export type Notebook = (typeof notebooks)[number];

/** The most characters of each file. All of it goes to the model with every line the avatar writes. */
export const noteLimits: Record<Notebook, number> = { user: 3000, self: 2000 };

/** One change to the memory, for the user to look over. */
export type JournalRow = {
  id: string;
  /** ISO 8601. */
  at: string;
  by: "talk" | "review" | "user";
  about: Notebook;
  /** `there` says whether the note is still in the file as it is written here. */
  added: { text: string; there: boolean }[];
  removed: string[];
  /** What it rested on, such as the user's own words. */
  why?: string;
  /** Whether it can be taken back, which later changes rule out. */
  undoable: boolean;
};

export type MemoryResult = { ok: true } | { ok: false; error: string };

export type MemoryForm = {
  /** False while the user does not want seien to remember anything. */
  remembers: boolean;
  /** The files as they are. */
  texts: Record<Notebook, string>;
  /** What seien does with its memory by itself, for the user. */
  status: string;
  /** Going over the last talks is under way. */
  reviewing: boolean;
  /** The newest first. */
  journal: JournalRow[];
};

export type MemorySaveResult =
  | { ok: true }
  /** With `changed`, the file is no longer the one the user started from. */
  | { ok: false; error: string; changed?: boolean };

export type MemoryApi = {
  load(): Promise<MemoryForm>;
  /** Writes a file whose text was `shown` when the user started to edit it. */
  save(about: Notebook, shown: string, text: string): Promise<MemorySaveResult>;
  /** Goes over what is new now; returns what came of it, for the user. */
  review(): Promise<string>;
  openFolder(): Promise<void>;
  /** Changes the words of a note. */
  amend(about: Notebook, note: string, text: string): Promise<MemoryResult>;
  /** Removes a note, and what the journal says about it. */
  forget(about: Notebook, note: string): Promise<MemoryResult>;
  /** Takes a change back. */
  undo(id: string): Promise<MemoryResult>;
  onChange(listener: (form: MemoryForm) => void): void;
};
