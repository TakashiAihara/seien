import { readJsonFile, writeJsonFile } from "./json-file";

const kinds = ["asked", "done", "later", "start"] as const;
export type HistoryKind = (typeof kinds)[number];
export type HistoryEntry = { at: string; kind: HistoryKind };

const keptDays = 60;
const dayMs = 24 * 60 * 60_000;

/** When seien asked and how the user answered. It never holds which task it was. */
export type History = {
  entries(): readonly HistoryEntry[];
  /** Never throws: an answer counts even when it cannot be written down. */
  add(kind: HistoryKind): void;
  clear(): void;
};

function entriesIn(value: unknown): HistoryEntry[] {
  const entries = (value as { entries?: unknown } | null)?.entries;

  if (!Array.isArray(entries)) {
    throw new TypeError("The history file holds no entries");
  }

  return entries.filter(
    (entry: Partial<HistoryEntry> | null): entry is HistoryEntry =>
      typeof entry?.at === "string" &&
      !Number.isNaN(Date.parse(entry.at)) &&
      (kinds as readonly unknown[]).includes(entry.kind),
  );
}

export function createHistory(file: string, now: () => Date = () => new Date()): History {
  let entries = readJsonFile(file, entriesIn, []);

  function save(next: HistoryEntry[]): void {
    entries = next;

    try {
      writeJsonFile(file, { entries });
    } catch (error) {
      console.warn("Failed to write the history", error);
    }
  }

  return {
    entries: () => entries,

    add(kind) {
      const at = now();
      const oldest = at.getTime() - keptDays * dayMs;
      save([
        ...entries.filter((entry) => Date.parse(entry.at) >= oldest),
        { at: at.toISOString(), kind },
      ]);
    },

    clear: () => save([]),
  };
}

export type HistorySummary = {
  minutesSinceLastAsk: number | null;
  /** The latest answers, newest first. */
  latestAnswers: { answer: "done" | "later"; minutesAgo: number }[];
  /** Answers given within an hour of this time of day, on all days that are kept. */
  aroundThisHour: { done: number; later: number };
};

export function summarize(entries: readonly HistoryEntry[], now: Date): HistorySummary {
  const minutesAgo = (entry: HistoryEntry) =>
    Math.max(0, Math.round((now.getTime() - Date.parse(entry.at)) / 60_000));
  const lastAsk = entries.findLast((entry) => entry.kind === "asked");
  const answers = entries.filter(({ kind }) => kind === "done" || kind === "later");
  const minuteOfDay = (date: Date) => date.getHours() * 60 + date.getMinutes();
  const near = answers.filter((entry) => {
    const apart = Math.abs(minuteOfDay(new Date(entry.at)) - minuteOfDay(now));

    return Math.min(apart, 24 * 60 - apart) <= 60;
  });
  const count = (kind: HistoryKind) => near.filter((entry) => entry.kind === kind).length;

  return {
    minutesSinceLastAsk: lastAsk ? minutesAgo(lastAsk) : null,
    latestAnswers: answers
      .slice(-3)
      .toReversed()
      .map((entry) => ({ answer: entry.kind as "done" | "later", minutesAgo: minutesAgo(entry) })),
    aroundThisHour: { done: count("done"), later: count("later") },
  };
}
