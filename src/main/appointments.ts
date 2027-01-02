/**
 * A stretch of time on the user's calendar, whichever program it comes from. seien knows when it is,
 * never what it is about or with whom.
 */
export type Appointment = {
  start: Date;
  end: Date;
  allDay: boolean;
  /** Marked as time the user is still free in. */
  free: boolean;
  /** What the user answered to the invitation; "yes" for what they entered themselves. */
  answer: "yes" | "maybe" | "none" | "no";
};

/** Where appointments come from. Google is the first one. */
export type AppointmentSource = {
  between(from: Date, to: Date): Promise<Appointment[]>;
};

/** How long before an appointment seien falls silent. */
export const leadMinutes = 10;
const refreshMs = 10 * 60_000;
/** How soon the first failure is tried again, as long as nothing was read yet. Then twice as long. */
const retryMs = 60_000;
const dayMs = 24 * 60 * 60_000;

/** Whether the user is taken during it. A whole day, such as a holiday or a trip, says nothing of an hour. */
export const takesTheUser = ({ start, end, allDay, free, answer }: Appointment): boolean =>
  !allDay && !free && answer !== "no" && end.getTime() - start.getTime() < dayMs;

export type Agenda = {
  /** Reads the appointments again when that is due. Never fails: what was read last stays. */
  refresh(): Promise<void>;
  /** Forgets what was read, because it now comes from elsewhere, and reads again. */
  reset(): Promise<void>;
  /** Whether an appointment is on, or starts within a few minutes. */
  near(now?: Date): "on" | "soon" | undefined;
  /** Until the next one that has not begun; undefined when none is known within a day. */
  minutesToNext(now?: Date): number | undefined;
};

/** Keeps the appointments of the next day at hand. Without a source, it knows of none. */
export function createAgenda(options: {
  source: () => AppointmentSource | undefined;
  /** Told when the appointments changed, and when reading them failed. */
  changed?: (appointments: readonly Appointment[]) => void;
  failed?: (error: unknown) => void;
  now?: () => number;
}): Agenda {
  const clock = options.now ?? Date.now;
  let known: Appointment[] = [];
  let readAt: number | undefined;
  /** Whether `known` holds an answer. Without one, a failure is tried again sooner. */
  let answered = false;
  /** Failures in a row before the first answer. */
  let failures = 0;
  /** Counts the resets, so that an answer from the former source is not kept. */
  let generation = 0;

  function forget(): void {
    known = [];
    answered = false;
    failures = 0;
    readAt = undefined;
  }

  async function refresh(): Promise<void> {
    const source = options.source();

    if (!source) {
      forget();
      return;
    }

    const now = clock();
    const waitMs = failures === 0 ? refreshMs : Math.min(refreshMs, retryMs * 2 ** (failures - 1));

    // A clock that was set back must not stop this.
    if (readAt !== undefined && now >= readAt && now - readAt < waitMs) {
      return;
    }

    readAt = now;
    const started = generation;

    try {
      const read = await source.between(new Date(now), new Date(now + dayMs));

      if (started !== generation) {
        return;
      }

      const next = read
        .filter(takesTheUser)
        .sort((a, b) => a.start.getTime() - b.start.getTime() || a.end.getTime() - b.end.getTime());
      const differs = JSON.stringify(next) !== JSON.stringify(known);
      known = next;
      answered = true;
      failures = 0;

      if (differs) {
        options.changed?.(known);
      }
    } catch (error) {
      if (started === generation) {
        failures = answered ? 0 : failures + 1;
        options.failed?.(error);
      }
    }
  }

  return {
    refresh,

    reset() {
      generation += 1;
      forget();

      return refresh();
    },

    near(at = new Date(clock())) {
      const now = at.getTime();
      const ahead = now + leadMinutes * 60_000;
      const near = known.filter(
        ({ start, end }) => start.getTime() <= ahead && end.getTime() > now,
      );

      if (near.length === 0) {
        return undefined;
      }

      return near.some(({ start }) => start.getTime() <= now) ? "on" : "soon";
    },

    minutesToNext(at = new Date(clock())) {
      const next = known.find(({ start }) => start.getTime() > at.getTime());

      return next && Math.ceil((next.start.getTime() - at.getTime()) / 60_000);
    },
  };
}
