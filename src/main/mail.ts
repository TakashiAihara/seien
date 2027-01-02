import { createHash } from "node:crypto";

import { readJsonFile, writeJsonFile } from "./json-file";
import type { MailSorter } from "./mail-sorter";
import type { WayOut } from "./unsubscribe";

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
  /** Not opened yet. */
  unread: boolean;
  starred: boolean;
  /** Its sender says how to get no more of them. */
  newsletter: boolean;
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
  /** How to get no more mail like this; undefined when there is no way that can be trusted. */
  wayOut(mail: Mail): Promise<WayOut | undefined>;
  /** Whether it comes from the domain it names, and nobody only pretends. */
  isGenuine(mail: Mail): Promise<boolean>;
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
/** So many newsletters in a row, over so long, without one being opened. */
const unopened = 4;
const unopenedForMs = 10 * dayMs;
/** One that has stopped by itself needs no question. */
const stillComesMs = 14 * dayMs;
/** How long "later" puts off a newsletter, and how long the next question about another one waits. */
const newsletterLaterMs = 7 * dayMs;
/** What the next break brings up: so many mails, so often, and after this long even without a break. */
const mostInDigest = 3;
const digestsADay = 5;
const betweenDigestsMs = 2 * hourMs;
const withoutBreakMs = 4 * hourMs;
/** Urgent mail does not wait its turn, but it does not come in a row either. */
const betweenUrgentMs = 10 * 60_000;
/** How many newsletters to look into at once for a way out. */
const lookInto = 3;
const refreshMs = 10 * 60_000;
/** An answer older than this belongs to a mail that no longer comes up anyway. */
const keptMs = 30 * dayMs;

/** The same mailbox without what some people put behind a plus to sort their mail. */
const plain = (address: string) => address.toLowerCase().replace(/\+[^@]*@/, "@");

const people = new WeakMap<Mails, { mine: Set<string>; known: Set<string> }>();

/** The addresses of the user, and of those they have written to. */
function peopleOf(mails: Mails): { mine: Set<string>; known: Set<string> } {
  let found = people.get(mails);

  if (!found) {
    const sent = mails.mails.filter(({ own }) => own);
    found = {
      mine: new Set(mails.own.map(plain)),
      known: new Set(sent.flatMap(({ to, cc }) => [...to, ...cc].map(plain))),
    };
    people.set(mails, found);
  }

  return found;
}

export const isOfUser = (mails: Mails, address: string) => peopleOf(mails).mine.has(plain(address));
/** Whether the user has written to this address. */
export const knownTo = (mails: Mails, address: string) => peopleOf(mails).known.has(plain(address));

/** Names a sender in a file without naming them. */
export const senderKey = ({ from }: Mail): string =>
  `from-${createHash("sha256").update(plain(from.address)).digest("base64url").slice(0, 22)}`;

/**
 * The mails that seem to wait for an answer, the oldest first: somebody the user has written to
 * before wrote to them by name, and it is still the last word of that thread. What the mail says is
 * not known, so a mere thank-you counts too.
 */
export function waitingOf(read: Mails, now: Date): Mail[] {
  const { mails, unsure } = read;
  const { mine, known } = peopleOf(read);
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

/**
 * The newest issue of each newsletter that the user gets but never opens, the longest unopened first.
 * One sender counts as one, and a single mail that was opened, starred or answered speaks for it.
 */
export function unopenedOf(read: Mails, now: Date): Mail[] {
  const { mails } = read;
  const { mine, known } = peopleOf(read);
  const bySender = new Map<string, Mail[]>();

  for (const mail of mails.filter(({ own, at }) => !own && !Number.isNaN(at.getTime()))) {
    const sender = plain(mail.from.address);
    bySender.set(sender, [...(bySender.get(sender) ?? []), mail]);
  }

  return [...bySender]
    .flatMap(([sender, unsorted]) => {
      const all = unsorted.toSorted((a, b) => b.at.getTime() - a.at.getTime());
      const [newest, oldest] = [all[0]!, all.at(-1)!];
      const never =
        all.length >= unopened &&
        all.every(({ unread, starred }) => unread && !starred) &&
        newest.newsletter &&
        newest.at.getTime() - oldest.at.getTime() >= unopenedForMs &&
        now.getTime() - newest.at.getTime() <= stillComesMs;

      return never && sender !== "" && !known.has(sender) && !mine.has(sender)
        ? [{ newest, since: oldest.at.getTime() }]
        : [];
    })
    .sort((a, b) => a.since - b.since)
    .map(({ newest }) => newest);
}

/** Something to bring up. */
export type Notice =
  /** A mail that waits for an answer, as far as the code alone can tell. */
  | { kind: "answer"; key: string; mail: Mail }
  /** A mail that the decision model finds urgent. */
  | { kind: "urgent"; key: string; mail: Mail }
  /** The mails worth a look at the next break; `more` when the list holds others. */
  | { kind: "digest"; key: string; mails: Mail[]; all: Mail[]; more: boolean }
  /** Whether the user needs the mail of this sender at all. */
  | { kind: "sender"; key: string; mail: Mail }
  /** A newsletter that nobody opens. */
  | { kind: "newsletter"; key: string; mail: Mail; way: WayOut };

/** The one mail that a notice is about; undefined when there are several. */
export const mailOf = (notice: Notice): Mail | undefined =>
  notice.kind !== "digest" ? notice.mail : notice.all.length === 1 ? notice.mails[0] : undefined;

/** What the user said to what seien brought up. Ids only, never a name or a subject. */
type Kept = {
  /** When seien may speak of it again, and how often it did; "never" when it is settled. */
  answers: Record<string, { until: string; times: number }>;
  told?: { day: string; times: number; at: string };
  /** When it last asked about a newsletter or a sender. */
  askedAt?: string;
  /** When it last told of the mail that had gathered, and how often that day. */
  digest?: { day: string; times: number; at: string };
};

const never = "never";

function readKept(value: unknown): Kept {
  const { answers, askedAt } = (value ?? {}) as Record<string, unknown>;
  const isAnswer = (one: unknown) => {
    const { until, times } = (one ?? {}) as Record<string, unknown>;

    return typeof until === "string" && typeof times === "number";
  };
  const timesOf = (name: "told" | "digest") => {
    const { day, times, at } = ((value as Record<string, unknown> | null)?.[name] ?? {}) as Record<
      string,
      unknown
    >;

    return typeof day === "string" && typeof times === "number" && typeof at === "string"
      ? { [name]: { day, times, at } }
      : {};
  };

  return {
    answers: Object.fromEntries(
      Object.entries(answers ?? {}).filter(([, one]) => isAnswer(one)),
    ) as Kept["answers"],
    ...timesOf("told"),
    ...timesOf("digest"),
    ...(typeof askedAt === "string" ? { askedAt } : {}),
  };
}

export type Mailbox = {
  /** Looks at the mail again when that is due. Never fails: what was read last stays. */
  refresh(): Promise<void>;
  /** Forgets what was read, and reads again. */
  reset(): Promise<void>;
  /** What to bring up next, when it is time for it. */
  next(now?: Date, how?: { atBreak: boolean }): Notice | undefined;
  /** seien spoke of it. Without an answer it comes up once more. */
  told(notice: Notice, now?: Date): void;
  /** The user wants to hear of it again, or is done with it. */
  later(notice: Notice, now?: Date): void;
  settle(notice: Notice): void;
  /** The user does not need mail like this. */
  unwanted(notice: Notice): void;
  /** Whether the user needs what this sender writes. */
  answerFor(notice: Notice, needed: boolean): void;
  /** Whether the user has written to the sender of this mail. */
  isKnown(mail: Mail): boolean;
  /** What was read last, for the list. */
  current(): Mails | undefined;
};

/** Keeps the mail that waits at hand. Without a source, it knows of none. */
export function createMailbox(options: {
  source: () => MailSource | undefined;
  /** What the user wants to hear of. */
  wants: () => { answers: boolean; newsletters: boolean };
  /** Goes over every mail, when the user wants that; then the code does not pick by itself. */
  sorter?: MailSorter;
  /** Told when there is something new for the list. */
  changed?: () => void;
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
  /** A newsletter with its way out, ready to be asked about, and the mails without one. */
  let offer: Extract<Notice, { kind: "newsletter" }> | undefined;
  let hopeless = new Set<string>();
  let urgentAt: string | undefined;
  /** Counts the resets, so that an answer from before is not kept. */
  let generation = 0;

  function forget(): void {
    source?.forget();
    source = undefined;
    mails = undefined;
    readAt = undefined;
    offer = undefined;
    hopeless = new Set();
  }

  function save(): void {
    try {
      writeJsonFile(options.file, kept);
    } catch (error) {
      console.warn("Failed to save which mails are settled", error);
    }
  }

  const isOpen = (key: string, at: number) => {
    const until = kept.answers[key]?.until;

    return until === undefined || (until !== never && Date.parse(until) <= at);
  };
  const later = ({ kind }: Notice, at: Date) =>
    new Date(
      at.getTime() + (kind === "answer" || kind === "urgent" ? laterMs : newsletterLaterMs),
    ).toISOString();

  /** How long ago; a clock that was set back counts as long ago, so that it stops nothing. */
  const since = (moment: string | undefined, at: Date) => {
    const ago = at.getTime() - Date.parse(moment ?? "");

    return ago >= 0 ? ago : Infinity;
  };
  const isFull = (kind: "told" | "digest", most: number, at: Date) =>
    kept[kind]?.day === options.dayOf(at) && kept[kind].times >= most;
  const count = (kind: "told" | "digest", at: Date) => {
    const day = options.dayOf(at);
    const before = kept[kind]?.day === day ? kept[kind].times : 0;
    kept[kind] = { day, times: before + 1, at: at.toISOString() };
  };

  /** What the sorted mail gives to speak of. */
  function nextSorted(read: Mails, sorter: MailSorter, at: Date, atBreak: boolean) {
    const urgent = sorter.urgent(read).find(({ id }) => isOpen(id, at.getTime()));

    if (urgent && since(urgentAt, at) >= betweenUrgentMs) {
      return { kind: "urgent" as const, key: urgent.id, mail: urgent };
    }

    if (since(kept.digest?.at, at) < betweenDigestsMs || isFull("digest", digestsADay, at)) {
      return undefined;
    }

    const all = sorter.gathered(read);
    const waited = Math.max(0, ...all.map((mail) => at.getTime() - mail.at.getTime()));
    const mails = all.slice(0, mostInDigest);

    return mails.length > 0 && (atBreak || waited >= withoutBreakMs)
      ? { kind: "digest" as const, key: "digest", mails, all, more: all.length > mails.length }
      : undefined;
  }

  /** Finds a newsletter that can be stopped, so that the question has something to offer. */
  async function findOffer(from: MailSource, read: Mails): Promise<typeof offer> {
    // An older mail that the user did open may still be on the way.
    if (!options.wants().newsletters || !read.complete) {
      return undefined;
    }

    const candidates = unopenedOf(read, new Date(clock()))
      .map((mail) => ({ mail, key: senderKey(mail) }))
      .filter(
        ({ key, mail }) =>
          isOpen(key, clock()) && !hopeless.has(mail.id) && !options.sorter?.isNeeded(mail),
      );

    for (const { mail, key } of candidates.slice(0, lookInto)) {
      if (offer?.key === key) {
        return offer;
      }

      const way = await from.wayOut(mail);

      if (way) {
        return { kind: "newsletter", key, mail, way };
      }

      // The next mail of the same sender may have one.
      hopeless.add(mail.id);
    }

    return undefined;
  }

  function put({ key }: Notice, until: string, times: number): void {
    const since = clock() - keptMs;

    for (const [id, { until: end }] of Object.entries(kept.answers)) {
      if (end !== never && Date.parse(end) < since) {
        delete kept.answers[id];
      }
    }

    // The newest at the end. Three a day fill this in about a year.
    delete kept.answers[key];
    kept.answers[key] = { until, times };

    for (const id of Object.keys(kept.answers).slice(0, -1000)) {
      delete kept.answers[id];
    }

    save();
  }

  function settle(notice: Notice): void {
    if (notice.kind === "digest") {
      return;
    }

    if (notice.kind === "urgent") {
      options.sorter?.noteTold([notice.mail]);
    }

    put(notice, never, kept.answers[notice.key]?.times ?? 1);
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

      await options.sorter?.sort(read, current);

      if (started === generation) {
        options.changed?.();
      }

      try {
        const found = await findOffer(current, read);

        if (started === generation) {
          offer = found;
        }
      } catch (error) {
        // The mail itself was read, and the next look tries again.
        console.warn("Could not look for a way out of a newsletter", error);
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

    next(at = new Date(clock()), { atBreak } = { atBreak: false }) {
      if (!mails || !options.source()) {
        return undefined;
      }

      const wants = options.wants();
      const sorter = options.sorter?.works() ? options.sorter : undefined;
      const sorted = sorter && nextSorted(mails, sorter, at, atBreak);

      if (sorted) {
        return sorted;
      }

      if (since(kept.told?.at, at) < betweenMs || isFull("told", mostADay, at)) {
        return undefined;
      }

      const waits =
        wants.answers && !sorter
          ? waitingOf(mails, at).find(({ id }) => isOpen(id, at.getTime()))
          : undefined;

      if (waits) {
        return { kind: "answer", key: waits.id, mail: waits };
      }

      // Somebody who waits comes first, and one such question a day is enough.
      if (since(kept.askedAt, at) < dayMs) {
        return undefined;
      }

      if (wants.newsletters && offer && isOpen(offer.key, at.getTime())) {
        return offer;
      }

      const doubt = sorter
        ?.doubtful(mails)
        .map((mail) => ({ kind: "sender" as const, key: `ask-${senderKey(mail)}`, mail }))
        .find(({ key }) => isOpen(key, at.getTime()));

      return doubt;
    },

    told(notice, at = new Date(clock())) {
      const times = (kept.answers[notice.key]?.times ?? 0) + 1;

      if (notice.kind === "digest") {
        count("digest", at);
        options.sorter?.noteTold(notice.all);
        save();
        return;
      }

      if (notice.kind === "urgent") {
        urgentAt = at.toISOString();
      } else {
        count("told", at);
      }

      if (notice.kind === "newsletter" || notice.kind === "sender") {
        kept.askedAt = at.toISOString();
      }

      // Whether a sender is needed is asked once. The others come back once without an answer.
      const ends = times > 1 || notice.kind === "sender";

      if (ends && notice.kind === "urgent") {
        options.sorter?.noteTold([notice.mail]);
      }

      put(notice, ends ? never : later(notice, at), times);
    },

    unwanted(notice) {
      const mail = mailOf(notice);

      if (mail) {
        options.sorter?.judge(mail.id, "unwanted");
        settle(notice);
        options.changed?.();
      }
    },

    answerFor(notice, needed) {
      const mail = mailOf(notice);

      if (mail) {
        options.sorter?.answer(mail, needed ? "needed" : "unneeded");
        settle(notice);
      }
    },

    isKnown: ({ from }) => mails !== undefined && knownTo(mails, from.address),

    current: () => mails,

    later(notice, at = new Date(clock())) {
      if (notice.kind === "digest") {
        options.sorter?.noteTold(notice.all, false);
      } else {
        put(notice, later(notice, at), kept.answers[notice.key]?.times ?? 1);
      }
    },

    settle,
  };
}
