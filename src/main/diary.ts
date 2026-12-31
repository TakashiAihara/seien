import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { localDay, localTime } from "./activity-log";
import { type Locale, wordsFor } from "./coach";
import { readJsonFile, writeJsonFile, writeWholeFile } from "./json-file";

/** Until this hour, the day before is not over yet. */
const dayStartsAt = 5;
export const defaultDiaryAt = "21:00";

/** What to do about something that is not finished. */
export const fates = ["tomorrow", "smaller", "drop"] as const;
export type Fate = (typeof fates)[number];
export const isFate = (value: unknown): value is Fate =>
  (fates as readonly unknown[]).includes(value);

/** Something in the diary, with the open task it is about, if there is one. */
export type DiaryItem = { text: string; task?: string };
export type DiaryDraft = {
  done: DiaryItem[];
  undone: (DiaryItem & { fate?: Fate })[];
  /** What the user wants to say about the day. */
  words: DiaryItem[];
  /** What to start with tomorrow. */
  first?: DiaryItem;
};

export const isClock = (value: unknown): value is string =>
  typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** The day a diary written now is about, such as "2027-01-31". */
export function diaryDay(now: Date): string {
  const day = new Date(now);
  day.setHours(day.getHours() - dayStartsAt);

  return localDay(day);
}

/** When the next day begins for the diary. */
export function nextDayStart(now: Date): Date {
  const start = new Date(now);
  start.setHours(dayStartsAt, 0, 0, 0);

  if (start <= now) {
    start.setDate(start.getDate() + 1);
  }

  return start;
}

const sinceDayStart = (hours: number, minutes: number) =>
  ((hours - dayStartsAt + 24) % 24) * 60 + minutes;

/** Whether the day has reached this time, such as "21:00". After midnight it still has. */
export function isPast(clock: string, now: Date): boolean {
  const [hours = 0, minutes = 0] = clock.split(":").map(Number);

  return sinceDayStart(now.getHours(), now.getMinutes()) >= sinceDayStart(hours, minutes);
}

export const isEmpty = ({ done, undone, words, first }: DiaryDraft): boolean =>
  done.length + undone.length + words.length === 0 && first === undefined;

/** The parts of the diary that hold something, with their titles. */
export function sectionsOf(
  draft: DiaryDraft,
  locale: Locale,
): { title: string; lines: string[] }[] {
  const words = wordsFor(locale).diary;

  return [
    { title: words.doneTitle, lines: draft.done.map(({ text }) => text) },
    {
      title: words.undoneTitle,
      lines: draft.undone.map(({ text, fate }) =>
        fate === undefined ? text : `${text} → ${words.fates[fate]}`,
      ),
    },
    { title: words.wordsTitle, lines: draft.words.map(({ text }) => text) },
    { title: words.firstTitle, lines: draft.first ? [draft.first.text] : [] },
  ].filter(({ lines }) => lines.length > 0);
}

const markdownOf = (draft: DiaryDraft, locale: Locale, level: string) =>
  sectionsOf(draft, locale)
    .map(({ title, lines }) => `${level} ${title}\n\n${lines.map((l) => `- ${l}`).join("\n")}\n`)
    .join("\n");

/** One file for each day, for the user to read and change in any editor. */
export type Diary = {
  file(day: string): string;
  /** What the day's file holds; empty when there is none. */
  text(day: string): string;
  /** Writes the day down. What the file holds already stays, whoever wrote it. */
  keep(day: string, draft: DiaryDraft, now: Date): string;
};

export function createDiary(options: { directory: () => string; locale: Locale }): Diary {
  const { locale } = options;
  const file = (day: string) => join(options.directory(), `${day}.md`);
  const text = (day: string) => (existsSync(file(day)) ? readFileSync(file(day), "utf8") : "");

  return {
    file,
    text,

    keep(day, draft, now) {
      const before = text(day).trimEnd();
      const time = localTime(now).slice(11, 16);
      const all =
        before === ""
          ? `# ${day}\n\n${markdownOf(draft, locale, "##")}`
          : `${before}\n\n## ${wordsFor(locale).diary.addedTitle(time)}\n\n${markdownOf(draft, locale, "###")}`;
      writeWholeFile(file(day), all);

      return file(day);
    },
  };
}

/** What seien saw the user get done: a task, its first step, or that they started on it. */
export type Deed = { day: string; kind: "done" | "step" | "start"; title: string };

export type Deeds = {
  add(kind: Deed["kind"], title: string): void;
  /** What got done on the day, with only the furthest that each task got. */
  on(day: string): Omit<Deed, "day">[];
};

const furthest = ["done", "step", "start"] as const;

function deedsIn(value: unknown): Deed[] {
  const { deeds } = (value ?? {}) as { deeds?: unknown };

  return (Array.isArray(deeds) ? deeds : []).filter((entry: unknown): entry is Deed => {
    const { day, kind, title } = (entry ?? {}) as Record<string, unknown>;

    return (
      typeof day === "string" &&
      typeof title === "string" &&
      (furthest as readonly unknown[]).includes(kind)
    );
  });
}

/** Holds what got done on the last two days, for the diary to start from. */
export function createDeeds(file: string, now: () => Date = () => new Date()): Deeds {
  let deeds = readJsonFile(file, deedsIn, []);

  return {
    add(kind, title) {
      const at = now();
      const yesterday = diaryDay(new Date(at.getTime() - 24 * 60 * 60_000));
      deeds = [...deeds.filter(({ day }) => day >= yesterday), { day: diaryDay(at), kind, title }];

      try {
        writeJsonFile(file, { deeds });
      } catch (error) {
        // The diary can still ask the user.
        console.warn("Failed to write down what got done", error);
      }
    },

    on(day) {
      const found = new Map<string, Omit<Deed, "day">>();

      for (const kind of furthest) {
        for (const deed of deeds) {
          if (deed.day === day && deed.kind === kind && !found.has(deed.title)) {
            found.set(deed.title, { kind, title: deed.title });
          }
        }
      }

      return [...found.values()];
    },
  };
}
