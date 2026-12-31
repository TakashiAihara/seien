import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { type Notebook, notebooks } from "../shared/memory-api";
import { writeWholeFile } from "./json-file";

/** One change to the memory: when, by whom, and what it rested on. */
export type JournalEntry = {
  id: string;
  at: string;
  /** During a talk, when going over the talks later, or by the user. */
  by: "talk" | "review" | "user";
  /** A file of notes, or a way of getting work done, whose name is then in `added`. */
  about: Notebook | "ways";
  added: string[];
  removed: string[];
  why?: string;
  /** For a way: its file, and its text before (absent for a new one) and after. */
  file?: string;
  before?: string;
  after?: string;
};

const maxEntries = 500;

/** How the memory came to be what it is, oldest first. */
export type Journal = {
  entries(): readonly JournalEntry[];
  /** Never throws: the change it describes took effect already. */
  add(entry: Omit<JournalEntry, "id" | "at">): void;
  drop(id: string): void;
  /** Leaves no trace of a note, nor of the ones it took the place of. */
  erase(about: Notebook, note: string): void;
  /** Leaves no trace of a way. */
  eraseWay(file: string): void;
};

const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((text) => typeof text === "string");

function entryIn(line: string): JournalEntry[] {
  try {
    const entry = JSON.parse(line) as Partial<JournalEntry> | null;

    return typeof entry?.id === "string" &&
      typeof entry.at === "string" &&
      !Number.isNaN(Date.parse(entry.at)) &&
      ([...notebooks, "ways"] as unknown[]).includes(entry.about) &&
      isTexts(entry.added) &&
      isTexts(entry.removed)
      ? [entry as JournalEntry]
      : [];
  } catch {
    // The user may have been in the file; the other lines still count.
    return [];
  }
}

export function createJournal(file: string, now: () => Date = () => new Date()): Journal {
  let entries: JournalEntry[] = [];

  try {
    entries = readFileSync(file, "utf8").split("\n").flatMap(entryIn);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("Failed to read how the memory grew", error);
    }
  }

  function save(next: JournalEntry[]): void {
    entries = next.slice(-maxEntries);

    try {
      writeWholeFile(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
    } catch (error) {
      console.warn("Failed to write down how the memory grew", error);
    }
  }

  return {
    entries: () => entries,

    add(entry) {
      if (entry.added.length > 0 || entry.removed.length > 0) {
        save([...entries, { id: randomUUID(), at: now().toISOString(), ...entry }]);
      }
    },

    eraseWay: (file) => save(entries.filter((entry) => entry.file !== file)),

    drop: (id) => save(entries.filter((entry) => entry.id !== id)),

    erase(about, note) {
      const gone = new Set([note]);

      // Newest first, so that what a note replaced is known before its own beginning comes up.
      for (const entry of entries.toReversed()) {
        if (entry.about === about && entry.added.some((text) => gone.has(text))) {
          for (const text of entry.removed) {
            gone.add(text);
          }
        }
      }

      save(
        entries.flatMap((entry) => {
          const touches = [...entry.added, ...entry.removed].some((text) => gone.has(text));

          if (entry.about !== about || !touches) {
            return [entry];
          }

          // What it rested on says as much as the note itself.
          const { why: _why, ...rest } = entry;
          const added = entry.added.filter((text) => !gone.has(text));
          const removed = entry.removed.filter((text) => !gone.has(text));

          return added.length > 0 || removed.length > 0 ? [{ ...rest, added, removed }] : [];
        }),
      );
    },
  };
}
