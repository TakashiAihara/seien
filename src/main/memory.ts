import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { maxFactLength } from "../shared/settings-api";

/** More than this would crowd every request; the oldest facts make room. */
export const maxFacts = 100;

/** What seien keeps in mind about the user across restarts: one short sentence per fact. */
export type Memory = {
  /** Oldest first. */
  facts(): readonly string[];
  /** Removes and adds facts and writes the result to disk; throws, changing nothing, when that fails. */
  change(change: MemoryChange): void;
};

export type MemoryChange = { add: readonly string[]; remove: readonly string[] };

/** One line without surrounding space, short enough to keep. */
export function toFact(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim().slice(0, maxFactLength);
}

export function changeFacts(facts: readonly string[], { add, remove }: MemoryChange): string[] {
  const removed = new Set(remove.map(toFact));
  const added = add.map(toFact).filter((fact) => fact !== "");

  return [...new Set([...facts.filter((fact) => !removed.has(fact)), ...added])].slice(-maxFacts);
}

function read(file: string): string[] {
  let content: string;

  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }

    throw error;
  }

  const parsed = JSON.parse(content) as { facts?: unknown };

  if (!Array.isArray(parsed?.facts)) {
    throw new TypeError("The memory file holds no facts");
  }

  return changeFacts([], {
    add: parsed.facts.filter((fact) => typeof fact === "string"),
    remove: [],
  });
}

export function createMemory(file: string): Memory {
  let facts: string[];

  try {
    facts = read(file);
  } catch (error) {
    // Starts over, but keeps the file that could not be read, so that nothing is lost for good.
    console.warn("Failed to read the memory", error);
    facts = [];

    try {
      renameSync(file, `${file}.unreadable`);
    } catch (renameError) {
      console.warn("Failed to set the unreadable memory aside", renameError);
    }
  }

  return {
    facts: () => facts,

    change(change) {
      const next = changeFacts(facts, change);
      const temporary = `${file}.tmp`;
      mkdirSync(dirname(file), { recursive: true });

      try {
        writeFileSync(temporary, JSON.stringify({ facts: next }, null, 2));
        renameSync(temporary, file);
      } catch (error) {
        rmSync(temporary, { force: true });
        throw error;
      }

      facts = next;
    },
  };
}
