import type { Call } from "./foreground";
import type { CoachSettings } from "./settings";

/** Hours in which seien does not speak up by itself, such as from "22:00" to "07:00". */
export type QuietHours = { from: string; to: string };

const minutesOf = (clock: string) => {
  const [hours = 0, minutes = 0] = clock.split(":").map(Number);

  return hours * 60 + minutes;
};

/** Whether this time of day lies within the hours, which may go past midnight. */
export function inHours({ from, to }: QuietHours, clock: string): boolean {
  const [start, end, at] = [minutesOf(from), minutesOf(to), minutesOf(clock)];

  return start <= end ? at >= start && at < end : at >= start || at < end;
}

export const inQuietHours = (hours: QuietHours | undefined, now: Date): boolean =>
  hours !== undefined && inHours(hours, `${now.getHours()}:${now.getMinutes()}`);

/** Whether the user is in a call, or was a moment ago. */
export const inCall = (coach: CoachSettings | undefined, calls: readonly Call[] = []): boolean => {
  const others = new Set((coach?.notCalls ?? []).map((app) => app.toLowerCase()));

  return coach?.quietInCalls !== false && calls.some(({ app }) => !others.has(app.toLowerCase()));
};

/** Until when the user, or a hard moment, asked for quiet; undefined when that is over. */
export function pausedUntil(coach: CoachSettings | undefined, now: Date): Date | undefined {
  const latest = Math.max(
    ...[coach?.pausedUntil, coach?.quietUntil].map((at) => Date.parse(at ?? "") || 0),
  );

  return latest > now.getTime() ? new Date(latest) : undefined;
}
