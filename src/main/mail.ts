import { readJsonFile, writeJsonFile } from "./json-file";

export type Person = { name: string; address: string };

/**
 * A mail, whichever program it comes from. seien knows who wrote it to whom, when, and its subject;
 * never what it says. Names and subjects are for the user's eyes alone: they go to no model, no log
 * and no memory, and they are not kept in a file.
 */
export type Mail = {
  id: string;
  /** The mails that answer each other share it. */
  thread: string;
  at: Date;
  from: Person;
  /** Addresses in lower case. */
  to: string[];
  cc: string[];
  subject: string;
  /** Sent by the user. */
  own: boolean;
  /** Sent by a program or to a list, so nobody waits for an answer. */
  machine: boolean;
  /** Where the user can read it. */
  link: string;
};

export type Mails = {
  /** The user's own addresses, in lower case. */
  own: string[];
  /** What lies in the inbox, and what the user sent. */
  mails: Mail[];
  /** Threads the user wrote in, of which not every mail was looked at yet. */
  unsure: string[];
  /** False when there is more to look at. */
  complete: boolean;
};

/** Where mail comes from. Google is the first one. */
export type MailSource = {
  read(): Promise<Mails>;
  /** Drops what it holds, because the user is someone else now or does not want it any more. */
  forget(): void;
};

const hourMs = 60 * 60_000;
const dayMs = 24 * hourMs;
/** Before this, the user may just not have come to it. */
const waitsFromMs = 4 * hourMs;
/** After this, an answer is late enough that the user has surely decided. */
const waitsUntilMs = 7 * dayMs;
/** How long "later" puts a mail off, and how long the next word about another one waits. */
const laterMs = 3 * hourMs;
const betweenMs = hourMs;
const mostADay = 3;
const refreshMs = 10 * 60_000;
/** An answer older than this belongs to a mail that no longer comes up anyway. */
const keptMs = 30 * dayMs;

/** The same mailbox without what some people put behind a plus to sort their mail. */
const plain = (address: string) => address.toLowerCase().replace(/\+[^@]*@/, "@");

/**
 * The mails that seem to wait for an answer, the oldest first: somebody the user has written to
 * before wrote to them by name, and it is still the last word of that thread. What the mail says is
 * not known, so a mere thank-you counts too.
 */
export function waitingOf({ own, mails, unsure }: Mails, now: Date): Mail[] {
  const mine = new Set(own.map(plain));
  const known = new Set(
    mails.filter((mail) => mail.own).flatMap(({ to, cc }) => [...to, ...cc].map(plain)),
  );
  const last = new Map<string, Mail>();

  for (const mail of mails) {
    const before = last.get(mail.thread);

    if (!before || mail.at > before.at || (mail.at.getTime() === before.at.getTime() && mail.own)) {
      last.set(mail.thread, mail);
    }
  }

  return [...last.values()]
    .filter((mail) => {
      const age = now.getTime() - mail.at.getTime();
      const from = plain(mail.from.address);

      return (
        !mail.own &&
        !mail.machine &&
        !unsure.includes(mail.thread) &&
        !mine.has(from) &&
        known.has(from) &&
        mail.to.some((address) => mine.has(plain(address))) &&
        age >= waitsFromMs &&
        age <= waitsUntilMs
      );
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** What the user said to a mail that seien told them of. Ids only, never a name or a subject. */
type Kept = {
  /** When seien may speak of it again, and how often it did; "never" when it is settled. */
  answers: Record<string, { until: string; times: number }>;
  told?: { day: string; times: number; at: string };
};

const never = "never";

function readKept(value: unknown): Kept {
  const { answers, told } = (value ?? {}) as Record<string, unknown>;
  const isAnswer = (one: unknown) => {
    const { until, times } = (one ?? {}) as Record<string, unknown>;

    return typeof until === "string" && typeof times === "number";
  };
  const { day, times, at } = (told ?? {}) as Record<string, unknown>;

  return {
    answers: Object.fromEntries(
      Object.entries(answers ?? {}).filter(([, one]) => isAnswer(one)),
    ) as Kept["answers"],
    ...(typeof day === "string" && typeof times === "number" && typeof at === "string"
      ? { told: { day, times, at } }
      : {}),
  };
}

export type Mailbox = {
  /** Looks at the mail again when that is due. Never fails: what was read last stays. */
  refresh(): Promise<void>;
  /** Forgets what was read, and reads again. */
  reset(): Promise<void>;
  /** The next mail to speak of, when it is time for one. */
  next(now?: Date): Mail | undefined;
  /** seien spoke of it. Without an answer it comes up once more. */
  told(mail: Mail, now?: Date): void;
  /** The user wants to hear of it again, or is done with it. */
  later(mail: Mail, now?: Date): void;
  settle(mail: Mail): void;
};

/** Keeps the mail that waits at hand. Without a source, it knows of none. */
export function createMailbox(options: {
  source: () => MailSource | undefined;
  /** Which mails are settled or put off, by their ids. */
  file: string;
  /** Names the day a moment belongs to. */
  dayOf: (at: Date) => string;
  failed?: (error: unknown) => void;
  now?: () => number;
}): Mailbox {
  const clock = options.now ?? Date.now;
  const kept = readJsonFile(options.file, readKept, { answers: {} });
  let mails: Mails | undefined;
  let source: MailSource | undefined;
  let readAt: number | undefined;
  let reading = false;
  /** Counts the resets, so that an answer from before is not kept. */
  let generation = 0;

  function forget(): void {
    source?.forget();
    source = undefined;
    mails = undefined;
    readAt = undefined;
  }

  function save(): void {
    try {
      writeJsonFile(options.file, kept);
    } catch (error) {
      console.warn("Failed to save which mails are settled", error);
    }
  }

  function put(mail: Mail, until: string, times: number): void {
    const since = clock() - keptMs;

    for (const [id, { until: end }] of Object.entries(kept.answers)) {
      if (end !== never && Date.parse(end) < since) {
        delete kept.answers[id];
      }
    }

    // The newest at the end. Far more than can come up within a week.
    delete kept.answers[mail.id];
    kept.answers[mail.id] = { until, times };

    for (const id of Object.keys(kept.answers).slice(0, -500)) {
      delete kept.answers[id];
    }

    save();
  }

  async function refresh(): Promise<void> {
    const current = options.source();

    if (!current) {
      forget();
      return;
    }

    const now = clock();
    // The first look at a mailbox takes several rounds, one a minute.
    const due = mails?.complete === false ? 0 : refreshMs;

    if (reading || (readAt !== undefined && now >= readAt && now - readAt < due)) {
      return;
    }

    source = current;
    readAt = now;
    reading = true;
    const started = generation;

    try {
      const read = await current.read();

      if (started === generation) {
        mails = read;
      }
    } catch (error) {
      if (started === generation) {
        // Not once a minute, when Google says that it was asked too much.
        mails &&= { ...mails, complete: true };
        options.failed?.(error);
      }
    } finally {
      if (started === generation) {
        reading = false;
      }
    }
  }

  return {
    refresh,

    reset() {
      generation += 1;
      reading = false;
      forget();

      return refresh();
    },

    next(at = new Date(clock())) {
      const { told } = kept;
      const since = told ? at.getTime() - Date.parse(told.at) : Infinity;

      // A clock that was set back must not stop this.
      if (
        !mails ||
        !options.source() ||
        (since >= 0 && since < betweenMs) ||
        (told?.day === options.dayOf(at) && told.times >= mostADay)
      ) {
        return undefined;
      }

      return waitingOf(mails, at).find(({ id }) => {
        const until = kept.answers[id]?.until;

        return until === undefined || (until !== never && Date.parse(until) <= at.getTime());
      });
    },

    told(mail, at = new Date(clock())) {
      const day = options.dayOf(at);
      const before = kept.told?.day === day ? kept.told.times : 0;
      const times = (kept.answers[mail.id]?.times ?? 0) + 1;
      kept.told = { day, times: before + 1, at: at.toISOString() };
      put(mail, times > 1 ? never : new Date(at.getTime() + laterMs).toISOString(), times);
    },

    later(mail, at = new Date(clock())) {
      put(mail, new Date(at.getTime() + laterMs).toISOString(), kept.answers[mail.id]?.times ?? 1);
    },

    settle: (mail) => put(mail, never, kept.answers[mail.id]?.times ?? 1),
  };
}
