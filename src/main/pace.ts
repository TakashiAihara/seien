import type { HistoryEntry } from "./history";

/** How much seien asks. It never changes how it says it. */
export const strengths = ["gentle", "normal", "persistent"] as const;
export type Strength = (typeof strengths)[number];
export const isStrength = (value: unknown): value is Strength =>
  (strengths as readonly unknown[]).includes(value);

const table: Record<
  Strength,
  {
    /** Times the minutes the user set between two asks. */
    times: number;
    /** The most asks a day by itself, apart from the times the user chose. */
    perDay: number;
    /** Minutes that "later" lasts when the user does not choose. */
    later: number;
    /** After this many times the usual minutes it asks even when the model would wait. */
    insistsAfter: number;
  }
> = {
  gentle: { times: 2, perDay: 4, later: 240, insistsAfter: Number.POSITIVE_INFINITY },
  normal: { times: 1, perDay: Number.POSITIVE_INFINITY, later: 120, insistsAfter: 2 },
  persistent: { times: 0.5, perDay: Number.POSITIVE_INFINITY, later: 60, insistsAfter: 1 },
};

export const laterMinutes = (strength: Strength = "normal") => table[strength].later;
export const asksPerDay = (strength: Strength = "normal") => table[strength].perDay;

const wellWithinMs = 3 * 60 * 60_000;

/**
 * Whether the user is getting things done by themselves: they finished or started something twice
 * within three hours, and the last answer was not to put something off. `finished` holds when tasks on seien's
 * own list were finished, also without an ask.
 */
export function goesWell(
  history: readonly HistoryEntry[],
  finished: readonly string[],
  now: Date,
): boolean {
  const recent = (at: string) => {
    const ago = now.getTime() - Date.parse(at);

    return ago >= 0 && ago < wellWithinMs;
  };
  const answers = history.filter(({ at, kind }) => kind !== "asked" && recent(at));
  const count = (kind: HistoryEntry["kind"]) =>
    answers.filter((entry) => entry.kind === kind).length;
  // Most of what is finished on the list was finished in an answer, so it is not counted twice.
  const done = Math.max(count("done"), finished.filter(recent).length);

  return done + count("start") >= 2 && answers.at(-1)?.kind !== "later";
}

export type Pace = {
  /** Between two asks, when nothing speaks for sooner or later. */
  minutes: number;
  /** A model may not ask sooner than this after the last ask. */
  soonest: number;
  /** After this long it asks, whatever the model says. */
  insists: number;
};

export function paceOf(options: {
  strength: Strength | undefined;
  /** What the user set. */
  minutes: number;
  goesWell: boolean;
}): Pace {
  const strength = options.strength ?? "normal";
  const { times, insistsAfter } = table[strength];
  // Whoever wants to be pushed wants it on good days too.
  const slower = options.goesWell && strength !== "persistent";
  const minutes = Math.max(1, Math.round(options.minutes * times * (slower ? 2 : 1)));

  return {
    minutes,
    soonest: strength === "gentle" || slower ? Math.max(5, minutes / 2) : 5,
    insists: slower ? Number.POSITIVE_INFINITY : minutes * insistsAfter,
  };
}
