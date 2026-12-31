import { existsSync, mkdirSync, readFileSync, renameSync, watch } from "node:fs";
import { join } from "node:path";

import { type Notebook, notebooks, noteLimits } from "../shared/memory-api";
import { createJournal, type Journal, type JournalEntry } from "./journal";
import { readJsonFile, writeWholeFile } from "./json-file";

/** The most characters of one note, so that no single one fills the file. */
export const maxNoteLength = 200;

export const noteFiles: Record<Notebook, string> = {
  user: "USER.md",
  self: "SEIEN.md",
  days: "DAYS.md",
};

const headings: Record<Notebook, string> = {
  user: "# About the user",
  self: "# What seien learned",
  days: "# Days you told seien about",
};

/** After this, a day is no longer on seien's mind. It stays in the file. */
const daysOnMind = 60;

/** The day a note begins with, such as "2027-01-31". */
export const dayOf = (note: string) => /^(\d{4}-\d{2}-\d{2})\b/.exec(note)?.[1];

/** Whether the note is about a day that is long past. */
export function isLongPast(note: string, now: Date): boolean {
  const day = dayOf(note);

  return (
    day !== undefined && now.getTime() - Date.parse(`${day}T12:00:00`) > daysOnMind * 86_400_000
  );
}

/** The text of each file. */
export type Notes = Record<Notebook, string>;

/** Notes that take the place of others in one file; either list may be empty. */
export type NoteChange = {
  about: Notebook;
  add: readonly string[];
  remove: readonly string[];
  /** What the change rests on, such as the user's own words. */
  why?: string;
};

export type NoteAuthor = JournalEntry["by"];

/** What seien keeps in mind across restarts: two files the user can read and edit as they like. */
export type Memory = {
  /** The files as the model gets them: at most as long as they may be. Never throws. */
  known(now?: Date): Notes;
  /** The whole files, for the user. */
  texts(): Notes;
  /** Makes the changes; throws, changing nothing, when a file cannot be read or written. */
  change(changes: readonly NoteChange[], by: NoteAuthor): void;
  /** Writes what the user made of a file. */
  write(about: Notebook, text: string): void;
  /** How the notes came to be, oldest first. */
  journal(): readonly JournalEntry[];
  /** Puts other words in the place of a note, for the user. Throws with a message for them. */
  amend(about: Notebook, note: string, text: string): void;
  /** Removes a note and every trace of it in the journal. */
  forget(about: Notebook, note: string): void;
  /** Takes a change in the journal back. Throws with a message for the user. */
  undo(id: string): void;
  /** Called after every change, also one the user made in an editor. */
  onChange(listener: () => void): void;
  directory: string;
};

/** Directional and invisible characters, which could show a note as something it is not. */
const hidden = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** One line without its bullet, short enough to keep. */
export function toNote(text: string): string {
  return text
    .replace(hidden, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-*+] /, "")
    .trim()
    .slice(0, maxNoteLength)
    .trim();
}

const noteIn = (line: string) => /^\s*[-*+]\s+(.*\S)\s*$/.exec(line)?.[1];

/** The notes of a file: its bullets. Headings and paragraphs are the user's own. */
export function notesIn(text: string): string[] {
  return text.split("\n").flatMap((line) => noteIn(line) ?? []);
}

/** Leaves everything but the changed notes as it stands. New notes take the place of removed ones. */
export function applyChange(text: string, change: NoteChange): string {
  const isRemoved = (line: string) => change.remove.includes(noteIn(line) ?? "");
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const place = lines.findIndex(isRemoved);
  const there = new Set(notesIn(lines.filter((line) => !isRemoved(line)).join("\n")));
  const added = [...new Set(change.add)].filter((note) => !there.has(note));

  if (place >= 0) {
    const bullet = /^\s*[-*+]\s+/.exec(lines[place]!)![0];
    const next = lines.flatMap((line, index) =>
      index === place ? added.map((note) => `${bullet}${note}`) : isRemoved(line) ? [] : [line],
    );

    return next.join("\n").trim() === "" ? "" : `${next.join("\n").trimEnd()}\n`;
  }

  const kept = lines.join("\n").trimEnd();

  if (added.length === 0) {
    return kept === "" ? "" : `${kept}\n`;
  }

  const start = kept.trim() === "" ? `${headings[change.about]}\n` : kept;
  // A bullet right after a paragraph would become part of it.
  const gap = noteIn(start.split("\n").at(-1)!) === undefined && !start.endsWith("\n") ? "\n" : "";

  return `${start}${gap}\n${added.map((note) => `- ${note}`).join("\n")}\n`;
}

/** Whether a card number could be made of these digits. */
function isCardNumber(digits: string): boolean {
  const sum = [...digits]
    .toReversed()
    .map((digit, index) => Number(digit) * (index % 2 === 0 ? 1 : 2))
    .reduce((total, value) => total + (value > 9 ? value - 9 : value), 0);

  return sum % 10 === 0;
}

const secretForms = [
  /\b(sk|pk|rk|ghp|gho|ghs|ghu|github_pat|glpat|xox[abprs]|hf|npm)[-_][A-Za-z0-9_-]{12,}/,
  /\bAKIA[0-9A-Z]{12,}/,
  /\bAIza[0-9A-Za-z_-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /-----BEGIN [A-Z ]*KEY-----/,
];

/** Whether the text holds something that looks like a key or a card number. */
export function looksSecret(text: string): boolean {
  const longWords = text.match(/[A-Za-z0-9+/_=-]{32,}/g) ?? [];
  const numbers = text.match(/\d(?:[ -]?\d){12,18}/g) ?? [];

  return (
    secretForms.some((form) => form.test(text)) ||
    longWords.some((word) => /\d/.test(word) && /[a-z]/i.test(word)) ||
    numbers.some((number) => isCardNumber(number.replaceAll(/\D/g, "")))
  );
}

/**
 * Collects changes to the notes and tells for each whether it can be made, so that the model hears of
 * a full file or a wrong copy while it can still do something about it.
 */
export function draftOf(notes: Notes) {
  const texts = { ...notes };
  const changes: NoteChange[] = [];

  return {
    notes: (about: Notebook) => notesIn(texts[about]),
    changes: () => changes,

    /** Makes a change in the draft; returns what is wrong with it, for the model. */
    make(change: NoteChange): string | undefined {
      const { about } = change;
      const there = notesIn(texts[about]);
      const add = change.add.map(toNote).filter((note) => note !== "");
      const remove = change.remove.map((note) => (there.includes(note) ? note : toNote(note)));
      const missing = remove.find((note) => !there.includes(note));

      if (missing !== undefined) {
        return `There is no such note: "${missing}". Copy it exactly, without the bullet.`;
      }

      if (add.some(looksSecret)) {
        return "This looks like a key or a card number, which must not be kept.";
      }

      if (add.length > 0 && add.every((note) => there.includes(note)) && remove.length === 0) {
        return "This is there already.";
      }

      const next = applyChange(texts[about], { about, add, remove });
      const over = next.trim().length - noteLimits[about];

      // A change that makes a full file shorter is a step in the right direction.
      if (over > 0 && next.length >= texts[about].length) {
        return `There is no room: this would be ${over} characters too long. Put notes that belong together into one shorter note, or remove one that no longer matters, and then try again.`;
      }

      texts[about] = next;
      changes.push({
        about,
        add,
        remove,
        ...(change.why === undefined ? {} : { why: change.why }),
      });

      return undefined;
    },
  };
}

export type NoteDraft = ReturnType<typeof draftOf>;

/** At most `limit` characters, ending with a whole line. */
function clip(text: string, limit: number): string {
  const trimmed = text.trim();

  if (trimmed.length <= limit) {
    return trimmed;
  }

  const cut = trimmed.slice(0, limit + 1);
  const end = cut.lastIndexOf("\n");

  return (end > 0 ? cut.slice(0, end) : cut.slice(0, limit)).trimEnd();
}

function factsIn(value: unknown): string[] {
  const facts = (value as { facts?: unknown } | null)?.facts;

  if (!Array.isArray(facts)) {
    throw new TypeError("The memory file holds no facts");
  }

  return facts.filter((fact) => typeof fact === "string");
}

/** What tells two versions of a file apart, as far as its notes go. */
function difference(about: Notebook, before: string, after: string): NoteChange {
  const old = notesIn(before);
  const now = notesIn(after);

  return {
    about,
    add: now.filter((note) => !old.includes(note)),
    remove: old.filter((note) => !now.includes(note)),
  };
}

export function createMemory(
  directory: string,
  options: {
    formerFile?: string;
    /** Told what the user changed in the notes, in the window or in an editor. */
    edited?: (change: NoteChange) => void;
    /** Shared with the ways of getting work done. */
    journal?: Journal;
  } = {},
): Memory {
  const journal = options.journal ?? createJournal(join(directory, "journal.jsonl"));
  const fileOf = (about: Notebook) => join(directory, noteFiles[about]);
  const listeners: (() => void)[] = [];

  function read(about: Notebook): string {
    try {
      return readFileSync(fileOf(about), "utf8").replace(/^\uFEFF/, "");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return "";
      }

      throw error;
    }
  }

  /** What can be read; a file that cannot must not keep the avatar from talking. */
  function texts(): Notes {
    const text = (about: Notebook) => {
      try {
        return read(about);
      } catch (error) {
        console.warn(`Failed to read ${noteFiles[about]}`, error);
        return "";
      }
    };

    return { user: text("user"), self: text("self"), days: text("days") };
  }

  /** All files; throws when one cannot be read. */
  const readAll = (): Notes => ({ user: read("user"), self: read("self"), days: read("days") });

  /** The files as seien last wrote or saw them, to notice what the user does in an editor. */
  let last = texts();

  function announce(): void {
    last = texts();

    for (const listener of listeners) {
      listener();
    }
  }

  /** Notes down what the user did to a file. */
  function noteEdit(change: NoteChange): void {
    if (change.add.length > 0 || change.remove.length > 0) {
      journal.add({
        by: "user",
        about: change.about,
        added: [...change.add],
        removed: [...change.remove],
      });
      options.edited?.(change);
    }
  }

  /** Makes a change of the user's, or says why it cannot be made. */
  function make(change: NoteChange): NoteChange {
    const draft = draftOf(readAll());
    const problem = draft.make(change);

    if (problem !== undefined) {
      throw new Error(problem);
    }

    const [made] = draft.changes();
    writeWholeFile(fileOf(change.about), applyChange(read(change.about), made!));

    return made!;
  }

  /** Brings in what an earlier version kept, and puts its file aside. */
  function adopt(file: string): void {
    if (!existsSync(file)) {
      return;
    }

    const add = readJsonFile(file, factsIn, [])
      .map(toNote)
      .filter((note) => note !== "");

    try {
      if (add.length > 0) {
        writeWholeFile(
          fileOf("user"),
          applyChange(read("user"), { about: "user", add, remove: [] }),
        );
      }

      if (existsSync(file)) {
        renameSync(file, `${file}.imported`);
      }
    } catch (error) {
      // It stays where it is, and the next start tries again.
      console.warn("Failed to bring in the earlier memory", error);
    }
  }

  if (options.formerFile !== undefined) {
    adopt(options.formerFile);
    last = texts();
  }

  return {
    directory,
    texts,

    known(now = new Date()) {
      const { user, self, days } = texts();
      const onMind = days
        .split("\n")
        .filter((line) => !isLongPast(noteIn(line) ?? "", now))
        .join("\n");
      const clean = (about: Notebook, text: string) =>
        clip(text.replace(hidden, "").replace(headings[about], ""), noteLimits[about]);

      return { user: clean("user", user), self: clean("self", self), days: clean("days", onMind) };
    },

    change(changes, by) {
      const before = readAll();
      const after = { ...before };

      for (const change of changes) {
        after[change.about] = applyChange(after[change.about], change);
      }

      const written: Notebook[] = [];

      try {
        for (const about of notebooks) {
          if (after[about] !== before[about]) {
            writeWholeFile(fileOf(about), after[about]);
            written.push(about);
          }
        }
      } catch (error) {
        for (const about of written) {
          writeWholeFile(fileOf(about), before[about]);
        }

        throw error;
      }

      for (const { about, add, remove, why } of changes) {
        journal.add({
          by,
          about,
          added: [...add],
          removed: [...remove],
          ...(why === undefined ? {} : { why }),
        });
      }

      announce();
    },

    write(about, text) {
      const clean = text.replaceAll("\r\n", "\n").trimEnd();
      const before = read(about);
      writeWholeFile(fileOf(about), clean === "" ? "" : `${clean}\n`);
      noteEdit(difference(about, before, clean));
      announce();
    },

    journal: journal.entries,

    amend(about, note, text) {
      if (toNote(text) === "") {
        throw new Error("Enter what seien should remember instead.");
      }

      if (toNote(text) !== note) {
        noteEdit(make({ about, add: [text], remove: [note] }));
        announce();
      }
    },

    forget(about, note) {
      const change = make({ about, add: [], remove: [note] });
      journal.erase(about, note);
      options.edited?.(change);
      announce();
    },

    undo(id) {
      const entry = journal.entries().find((candidate) => candidate.id === id);

      if (!entry) {
        throw new Error("This change is no longer listed.");
      }

      const { about, added, removed } = entry;

      if (about === "ways") {
        throw new Error("This is not about a note.");
      }

      const change = make({ about, add: removed, remove: added });
      journal.drop(id);
      options.edited?.(change);
      announce();
    },

    onChange(listener) {
      if (listeners.length === 0) {
        try {
          mkdirSync(directory, { recursive: true });
          // Editors save in several steps, and seien's own changes show up here as well.
          let soon: NodeJS.Timeout | undefined;
          const look = (patient: boolean) => {
            const now = texts();
            const changed = notebooks.filter((about) => now[about] !== last[about]);

            // Some editors empty a file, or take it away, right before they write it anew.
            if (patient && changed.some((about) => now[about] === "")) {
              soon = setTimeout(() => look(false), 1_000);
              return;
            }

            for (const about of changed) {
              noteEdit(difference(about, last[about], now[about]));
            }

            if (changed.length > 0) {
              announce();
            }
          };
          watch(directory, { persistent: false }, () => {
            clearTimeout(soon);
            soon = setTimeout(() => look(true), 200);
          }).on("error", (error) => console.warn("Stopped watching the memory", error));
        } catch (error) {
          console.warn("Failed to watch the memory", error);
        }
      }

      listeners.push(listener);
    },
  };
}
