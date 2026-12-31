/** What the avatar knows about the user, what it learned about its own part, and the days the user
 * told it about for the diary. */
export const notebooks = ["user", "self", "days"] as const;
export type Notebook = (typeof notebooks)[number];

/** The most characters of each file. All of it goes to the model with every line the avatar writes. */
export const noteLimits: Record<Notebook, number> = {
  user: 3000,
  self: 2000,
  days: 2000,
};

/** One change to the memory, for the user to look over. */
export type JournalRow = {
  id: string;
  /** ISO 8601. */
  at: string;
  by: "talk" | "review" | "user";
  about: Notebook | "ways";
  /** For a way: that it was there before, in other words. */
  changed?: boolean;
  /** `there` says whether the note is still in the file as it is written here. */
  added: { text: string; there: boolean }[];
  removed: string[];
  /** What it rested on, such as the user's own words. */
  why?: string;
  /** Whether it can be taken back, which later changes rule out. */
  undoable: boolean;
};

/** The most characters of the text of one way of getting work done. */
export const maxWayLength = 1500;

/** A way of getting one kind of work done that seien wrote down. */
export type WayRow = {
  file: string;
  name: string;
  description: string;
  /** The whole file. */
  text: string;
  /** Not used for 90 days, so the model does not hear of it. */
  resting: boolean;
  /** The user wrote or changed it, so seien leaves it as it is. */
  yours: boolean;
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
  ways: WayRow[];
  /** What is kept of earlier talks. */
  talks: { count: number; since?: string };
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
  /** Deletes all that is kept of earlier talks. */
  clearTalks(): Promise<MemoryResult>;
  saveWay(file: string, text: string): Promise<MemoryResult>;
  removeWay(file: string): Promise<MemoryResult>;
  /** Lets the model hear of a resting one again. */
  wakeWay(file: string): Promise<MemoryResult>;
  onChange(listener: (form: MemoryForm) => void): void;
};
