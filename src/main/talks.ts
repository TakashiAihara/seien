import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { localDay, localTime } from "./activity-log";
import type { TalkEntry } from "./material";

/** What to look for: any of the words, within these days. */
export type TalkQuery = { words: string[]; from?: string; to?: string };

/** What the user and the avatar said to each other, kept across restarts. */
export type Talks = {
  /** Never throws: the talk goes on even when it cannot be written down. */
  add(entry: TalkEntry): void;
  /** What fits best, with what was said right before and after it, oldest first. */
  search(query: TalkQuery): {
    at: string;
    user: string;
    you?: string;
    /** What the avatar had asked, when it was said for the diary. */
    forDiaryAsked?: string;
  }[];
  summary(): { count: number; since?: string };
  clear(): void;
};

const monthFile = /^\d{4}-\d{2}\.jsonl$/;
const keptMonths = 12;
const maxHits = 6;
const maxFound = 15;
const maxText = 500;
/** Said this close together, two exchanges belong to the same talk. */
const sameTalkMs = 10 * 60_000;

const plain = (text: string) => text.normalize("NFKC").toLowerCase();
const clip = (text: string) => (text.length > maxText ? `${text.slice(0, maxText)}…` : text);

function entryIn(line: string): TalkEntry[] {
  try {
    const entry = JSON.parse(line) as Partial<TalkEntry> | null;

    return typeof entry?.at === "string" &&
      !Number.isNaN(Date.parse(entry.at)) &&
      typeof entry.user === "string"
      ? [entry as TalkEntry]
      : [];
  } catch {
    return [];
  }
}

export function createTalks(directory: string): Talks {
  function files(): string[] {
    try {
      return readdirSync(directory)
        .filter((name) => monthFile.test(name))
        .sort();
    } catch {
      return [];
    }
  }

  function all(): TalkEntry[] {
    return files().flatMap((name) => {
      try {
        return readFileSync(join(directory, name), "utf8").split("\n").flatMap(entryIn);
      } catch (error) {
        console.warn(`Failed to read the talks in ${name}`, error);
        return [];
      }
    });
  }

  return {
    add(entry) {
      const at = new Date(entry.at);
      const name = `${localDay(at).slice(0, 7)}.jsonl`;

      try {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        appendFileSync(join(directory, name), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
        const oldest = `${localDay(new Date(at.getFullYear(), at.getMonth() - keptMonths, 1)).slice(0, 7)}.jsonl`;

        for (const old of files().filter((file) => file < oldest)) {
          rmSync(join(directory, old), { force: true });
        }
      } catch (error) {
        console.warn("Failed to write the talk down", error);
      }
    },

    search({ words, from, to }) {
      const wanted = [...new Set(words.map((word) => plain(word.trim())))].filter(Boolean);
      const entries = all().filter(({ at }) => {
        const day = localDay(new Date(at));

        return (from === undefined || day >= from) && (to === undefined || day <= to);
      });
      const scored = entries.map((entry, index) => {
        const text = plain(`${entry.user}\n${entry.avatar ?? ""}`);

        return { index, score: wanted.filter((word) => text.includes(word)).length };
      });
      const hits =
        wanted.length === 0
          ? // Only days were given: the latest of what was said then.
            scored.slice(-maxFound)
          : scored
              .filter(({ score }) => score > 0)
              .toSorted((a, b) => b.score - a.score || b.index - a.index)
              .slice(0, maxHits);
      const found = new Set<number>();

      for (const { index } of hits) {
        for (const near of [index, index - 1, index + 1]) {
          const entry = entries[near];

          if (
            entry &&
            found.size < maxFound &&
            Math.abs(Date.parse(entry.at) - Date.parse(entries[index]!.at)) <= sameTalkMs
          ) {
            found.add(near);
          }
        }
      }

      return [...found]
        .sort((a, b) => a - b)
        .map((index) => {
          const { at, user, avatar, diary, asked } = entries[index]!;

          return {
            at: localTime(new Date(at)).slice(0, 16),
            user: clip(user),
            ...(avatar === undefined ? {} : { you: clip(avatar) }),
            ...(diary === undefined ? {} : { forDiaryAsked: clip(asked ?? "") }),
          };
        });
    },

    summary() {
      const entries = all();
      const [first] = entries;

      return { count: entries.length, ...(first ? { since: first.at } : {}) };
    },

    clear() {
      for (const name of files()) {
        rmSync(join(directory, name), { force: true });
      }
    },
  };
}
