import { maxFactLength } from "../shared/settings-api";
import { readJsonFile, writeJsonFile } from "./json-file";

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

function factsIn(value: unknown): string[] {
  const facts = (value as { facts?: unknown } | null)?.facts;

  if (!Array.isArray(facts)) {
    throw new TypeError("The memory file holds no facts");
  }

  return changeFacts([], { add: facts.filter((fact) => typeof fact === "string"), remove: [] });
}

export function createMemory(file: string): Memory {
  let facts = readJsonFile(file, factsIn, []);

  return {
    facts: () => facts,

    change(change) {
      const next = changeFacts(facts, change);
      writeJsonFile(file, { facts: next });
      facts = next;
    },
  };
}
