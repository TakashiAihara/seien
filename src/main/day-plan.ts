import type { Appointment } from "./appointments";
import { type Locale, shortTitle, wordsFor } from "./coach";

/** More lines than this would fill the bubble. */
const mostLines = 5;
/** Shorter stretches between two appointments are no time to offer. */
const freeMinutes = 30;

/** What seien says of the day, and the same without what the appointments are about. */
export type DayPlan = {
  count: number;
  /** For the bubble, and for nothing else. */
  shown: string;
  /** For the log and the models. */
  kept: string;
};

/**
 * A title as one short line. Someone else may have written it, so an address in it is left out, and
 * so is what would change how the text around it reads.
 */
export function spokenTitle(
  title: string | undefined,
  locale: Locale,
  untitled: string = wordsFor(locale).day.untitled,
): string {
  const clean = (title ?? "")
    .replaceAll(/\b(?:https?:\/\/|www\.)\S+/gi, " ")
    .replaceAll(/[\p{Cc}\u061C\u200B\u200E\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim();

  return clean === "" ? untitled : shortTitle(clean, 30);
}

export const clock = (at: Date, locale: Locale): string =>
  at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });

/** The first stretch of the day that no appointment takes, from now on. */
function firstFree(appointments: readonly Appointment[], now: Date) {
  let from = now;

  for (const { start, end } of appointments) {
    if (start.getTime() - from.getTime() >= freeMinutes * 60_000) {
      return { from, to: start };
    }

    from = end > from ? end : from;
  }

  return { from, to: undefined };
}

/** Puts the appointments of the day into words, and where there is time between them. */
export function planOf(appointments: readonly Appointment[], now: Date, locale: Locale): DayPlan {
  const words = wordsFor(locale).day;
  const count = appointments.length;

  if (count === 0) {
    return { count, shown: words.none, kept: words.none };
  }

  const timed = appointments.filter(({ allDay }) => !allDay);
  const inOrder = [...appointments.filter(({ allDay }) => allDay), ...timed];
  const free = firstFree(timed, now);
  const sameDay = free.from.toDateString() === now.toDateString();
  const time = (at: Date) => clock(at, locale);
  const taken = appointments.some(({ allDay, free }) => allDay && !free);
  const freeLine =
    timed.length === 0 || taken || !sameDay
      ? []
      : [
          free.to === undefined
            ? words.freeFrom(time(free.from))
            : free.from === now
              ? words.freeUntil(time(free.to))
              : words.freeBetween(time(free.from), time(free.to)),
        ];

  const text = (titled: boolean) =>
    [
      words.count(count),
      ...inOrder
        .slice(0, mostLines)
        .map(({ allDay, start, title, answer }) =>
          [
            allDay ? words.allDay : time(start),
            ...(titled ? [spokenTitle(title, locale)] : []),
            ...(answer === "none" ? [words.unanswered] : []),
          ].join(" "),
        ),
      ...(count > mostLines ? [words.others(count - mostLines)] : []),
      ...freeLine,
    ].join("\n");

  return { count, shown: text(true), kept: text(false) };
}
