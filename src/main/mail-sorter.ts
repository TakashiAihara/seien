import { readJsonFile, writeJsonFile } from "./json-file";
import { isOfUser, knownTo, type Mail, type Mails, type MailSource, senderKey } from "./mail";
import type { MailFacts, MailVerdict, Sort } from "./mail-question";
import type { MailRow } from "../shared/mail-api";

const hourMs = 60 * 60_000;
const dayMs = 24 * hourMs;
/** Mail from before this was there when the user turned sorting on, and is no news. */
const newsMs = dayMs;
/** What is urgent does not stay so. */
const urgentMs = 6 * hourMs;
/** A mail nobody opened for this long was left unopened. */
const leftMs = 2 * dayMs;
/** So many left unopened, and none opened, speak for themselves. */
const leftEnough = 3;
/** How sure the model must be to interrupt the user, or to keep a mail from them. */
const sureToTell = 0.6;
const sureToIgnore = 0.7;
const atOnce = 30;
const side = 3;
const mostKept = 1000;
/** After so many failures over one mail, it is gathered as it is, and no longer holds up the others. */
const mostTries = 3;

/** What the user does with the mail of a sender. */
type Sender = {
  opened: number;
  left: number;
  unwanted: number;
  wanted: number;
  /** What they said when seien asked whether they still need it. */
  answer?: "needed" | "unneeded";
};

type Sorted = {
  sort: Sort;
  /** How likely the model found it to be urgent, to put the weightiest first. */
  weight: number;
  sender: string;
  /** It was there or opened before seien could sort it, and only says how the user deals with mail. */
  past?: true;
  /** seien spoke of it, or the user saw it in the list. */
  told?: true;
  counted?: "opened" | "left";
  said?: "wanted" | "unwanted";
};

/** Ids and fingerprints only, never a name or a subject. */
type Kept = { since?: string; mails: Record<string, Sorted>; senders: Record<string, Sender> };

const nobody = (): Sender => ({ opened: 0, left: 0, unwanted: 0, wanted: 0 });
const sorts: readonly unknown[] = ["tell", "gather", "ignore"] satisfies Sort[];

function readKept(value: unknown): Kept {
  const { since, mails, senders } = (value ?? {}) as Record<string, unknown>;
  const entries = (of: unknown) =>
    Object.entries((of ?? {}) as Record<string, Record<string, unknown> | null>);
  const number = (one: unknown) => (typeof one === "number" && one > 0 ? one : 0);

  return {
    ...(typeof since === "string" && !Number.isNaN(Date.parse(since)) ? { since } : {}),
    mails: Object.fromEntries(
      entries(mails).filter(
        ([, one]) => sorts.includes(one?.sort) && typeof one?.sender === "string",
      ),
    ) as Kept["mails"],
    senders: Object.fromEntries(
      entries(senders).map(([key, one]) => [
        key,
        {
          opened: number(one?.opened),
          left: number(one?.left),
          unwanted: number(one?.unwanted),
          wanted: number(one?.wanted),
          ...(one?.answer === "needed" || one?.answer === "unneeded" ? { answer: one.answer } : {}),
        } satisfies Sender,
      ]),
    ),
  };
}

export type MailSorter = {
  /** Sorts what is new, and learns from what the user did with the rest. */
  sort(read: Mails, source: MailSource): Promise<void>;
  /** False until it sorted something, and when the decision model did not answer last time. */
  works(): boolean;
  /** Urgent mail that the user does not know of, the newest first. */
  urgent(read: Mails): Mail[];
  /** What is gathered for the next break and still unopened, the weightiest first. */
  gathered(read: Mails): Mail[];
  /** Senders whose mail the user never opens, and who were never talked about: one mail of each. */
  doubtful(read: Mails): Mail[];
  /** The user heard of these, or wants to hear of them again. */
  noteTold(mails: readonly Mail[], told?: boolean): void;
  /** What the user says to this mail; it counts for others like it. */
  judge(id: string, said: "wanted" | "unwanted"): void;
  /** What the user says to everything from this sender. */
  answer(mail: Mail, answer: "needed" | "unneeded"): void;
  /** Whether the user said that they need the mail of this sender. */
  isNeeded(mail: Mail): boolean;
  rows(read: Mails): MailRow[];
};

/**
 * Goes over every new mail with the decision model. The model proposes; what it may keep from the user
 * is decided here, by what the user did with the mail of that sender before.
 */
export function createMailSorter(options: {
  /** Asks the decision model; undefined when there is none. */
  ask: () => ((facts: MailFacts) => Promise<MailVerdict>) | undefined;
  file: string;
  /** Told how many were sorted how. */
  sorted?: (counts: Record<Sort, number>) => void;
  failed?: (error: unknown) => void;
  now?: () => number;
}): MailSorter {
  const clock = options.now ?? Date.now;
  const kept = readJsonFile(options.file, readKept, { mails: {}, senders: {} });
  const tries = new Map<string, number>();
  let working = false;

  const senderOf = (key: string): Sender => (kept.senders[key] ??= nobody());

  /** Drops what is long gone. What is still in the inbox stays, or it would count again. */
  function tidy(mails: readonly Mail[]): void {
    const here = new Set(mails.flatMap((mail) => [mail.id, senderKey(mail)]));

    for (const from of [kept.mails, kept.senders]) {
      for (const key of Object.keys(from).slice(0, -mostKept)) {
        if (!here.has(key) && !kept.senders[key]?.answer) {
          delete from[key];
        }
      }
    }
  }

  function save(): void {
    try {
      writeJsonFile(options.file, kept);
    } catch (error) {
      console.warn("Failed to save how the mail was sorted", error);
    }
  }

  /** Counts what was opened and what was left, each mail once. */
  function learn(mails: readonly Mail[]): void {
    for (const mail of mails) {
      const sorted = kept.mails[mail.id];

      if (!sorted) {
        continue;
      }

      const sender = senderOf(sorted.sender);

      if (!mail.unread && sorted.counted !== "opened") {
        sender.opened += 1;
        sender.left -= sorted.counted === "left" ? 1 : 0;
        sorted.counted = "opened";
      } else if (mail.unread && !sorted.counted && clock() - mail.at.getTime() > leftMs) {
        sender.left += 1;
        sorted.counted = "left";
      }
    }
  }

  /** Whether the user gave a reason to stay quiet about mail of this sender. */
  function mayIgnore(key: string, known: boolean): boolean {
    const { opened, left, unwanted, wanted, answer } = kept.senders[key] ?? nobody();

    return (
      !known &&
      answer !== "needed" &&
      (answer === "unneeded" ||
        unwanted > wanted ||
        (left >= leftEnough && opened === 0 && wanted === 0))
    );
  }

  function factsOf(mail: Mail, read: Mails, known: ReadonlySet<string>): MailFacts {
    const key = senderKey(mail);
    const { answer, ...record } = kept.senders[key] ?? nobody();
    const said = (one: Mail) => kept.mails[one.id]?.said;
    const incoming = read.mails
      .filter((one) => !one.own && one.id !== mail.id)
      .toSorted((a, b) => b.at.getTime() - a.at.getTime());
    const toUser = mail.to.some((address) => isOfUser(read, address));

    return {
      localTime: new Date(clock()).toString(),
      mail: {
        fromName: mail.from.name,
        fromAddress: mail.from.address,
        subject: mail.subject,
        receivedAt: mail.at.toString(),
        sentTo: !toUser
          ? "a list, or the user in copy"
          : mail.to.length > 1
            ? "the user and others"
            : "only the user",
        sentByAProgram: mail.machine,
        newsletter: mail.newsletter,
        answersTheUser: read.mails.some(
          (one) => one.own && one.thread === mail.thread && one.at < mail.at,
        ),
      },
      sender: {
        userHasWrittenToThem: known.has(key),
        userSaysTheirMailIs: answer === "needed" ? "needed" : answer ? "not needed" : "unknown",
        mailsOpened: record.opened,
        mailsLeftUnopened: record.left,
        mailsCalledNotNeeded: record.unwanted,
        mailsBroughtBack: record.wanted,
        latest: incoming
          .filter((one) => senderKey(one) === key)
          .slice(0, 5)
          .map((one) => ({
            subject: one.subject,
            opened: !one.unread,
            ...(said(one) ? { userSaid: said(one) === "unwanted" ? "not needed" : "needed" } : {}),
          })),
      },
      notNeededLately: incoming
        .filter((one) => said(one) === "unwanted")
        .slice(0, 5)
        .map(({ from, subject }) => ({ fromName: from.name || from.address, subject })),
    };
  }

  const isNew = (mail: Mail) => mail.unread && !kept.mails[mail.id]?.told;
  const ofSort = (read: Mails, sort: Sort) =>
    read.mails.filter((mail) => kept.mails[mail.id]?.sort === sort && isNew(mail));

  return {
    works: () => working && options.ask() !== undefined,

    async sort(read, source) {
      const ask = options.ask();

      if (!ask) {
        working = false;

        // What comes in from now on is no news when sorting is turned on again.
        if (kept.since !== undefined) {
          delete kept.since;
          save();
        }

        return;
      }

      kept.since ??= new Date(clock()).toISOString();
      const since = Date.parse(kept.since) - newsMs;
      const incoming = read.mails.filter((mail) => !mail.own);
      const known = new Set(
        incoming.filter((mail) => knownTo(read, mail.from.address)).map(senderKey),
      );

      for (const mail of incoming) {
        if (!kept.mails[mail.id] && (!mail.unread || mail.at.getTime() < since)) {
          kept.mails[mail.id] = {
            sort: "gather",
            weight: 0,
            sender: senderKey(mail),
            past: true,
            told: true,
          };
        }
      }

      learn(incoming);
      const left = incoming
        .filter((mail) => !kept.mails[mail.id] && !Number.isNaN(mail.at.getTime()))
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, atOnce);
      const counts: Record<Sort, number> = { tell: 0, gather: 0, ignore: 0 };
      const failures: unknown[] = [];

      async function place(mail: Mail): Promise<void> {
        const sender = senderKey(mail);
        const { sort, confidence, weight } = await ask!(factsOf(mail, read, known));
        const isFresh = clock() - mail.at.getTime() < urgentMs;
        let chosen: Sort = "gather";

        if (
          sort === "ignore" &&
          confidence >= sureToIgnore &&
          mayIgnore(sender, known.has(sender))
        ) {
          chosen = "ignore";
        } else if (sort === "tell" && confidence >= sureToTell && isFresh) {
          // Whoever pretends to be a bank wants to be urgent.
          chosen = (await source.isGenuine(mail)) ? "tell" : "gather";
        }

        kept.mails[mail.id] = { sort: chosen, weight, sender };
        counts[chosen] += 1;
      }

      await Promise.all(
        Array.from({ length: side }, async () => {
          for (let mail = left.shift(); mail; mail = left.shift()) {
            try {
              await place(mail);
            } catch (error) {
              // The others would fail too. They are tried again next time.
              left.length = 0;
              failures.push(error);
              const tried = (tries.get(mail.id) ?? 0) + 1;
              tries.set(mail.id, tried);

              if (tried >= mostTries) {
                tries.delete(mail.id);
                kept.mails[mail.id] = { sort: "gather", weight: 0, sender: senderKey(mail) };
              }
            }
          }
        }),
      );

      working = failures.length === 0;
      tidy(incoming);
      save();

      if (Object.values(counts).some((count) => count > 0)) {
        options.sorted?.(counts);
      }

      if (failures.length > 0) {
        options.failed?.(failures[0]);
      }
    },

    urgent: (read) =>
      ofSort(read, "tell")
        .filter((mail) => clock() - mail.at.getTime() < urgentMs)
        .sort((a, b) => b.at.getTime() - a.at.getTime()),

    gathered: (read) =>
      [
        ...ofSort(read, "gather"),
        // It was urgent, but there was no moment to say so.
        ...ofSort(read, "tell").filter((mail) => clock() - mail.at.getTime() >= urgentMs),
      ].sort(
        (a, b) =>
          Number(knownTo(read, b.from.address)) - Number(knownTo(read, a.from.address)) ||
          (kept.mails[b.id]?.weight ?? 0) - (kept.mails[a.id]?.weight ?? 0) ||
          b.at.getTime() - a.at.getTime(),
      ),

    doubtful(read) {
      const newest = new Map<string, Mail>();

      for (const mail of read.mails.filter(({ own }) => !own)) {
        const key = senderKey(mail);
        const before = newest.get(key);

        if (!before || before.at < mail.at) {
          newest.set(key, mail);
        }
      }

      return [...newest].flatMap(([key, mail]) => {
        const { opened, left, unwanted, wanted, answer } = kept.senders[key] ?? nobody();
        const sorted = kept.mails[mail.id];

        // What the model keeps quiet about needs no question, and what was there before is no news.
        return left >= leftEnough - 1 &&
          opened + unwanted + wanted === 0 &&
          !answer &&
          sorted?.sort === "gather" &&
          !sorted.past &&
          !knownTo(read, mail.from.address)
          ? [mail]
          : [];
      });
    },

    noteTold(mails, told = true) {
      for (const { id } of mails) {
        const sorted = kept.mails[id];

        if (sorted && told) {
          sorted.told = true;
        } else if (sorted) {
          delete sorted.told;
        }
      }

      save();
    },

    judge(id, said) {
      const sorted = kept.mails[id];

      if (!sorted || sorted.said === said) {
        return;
      }

      const sender = senderOf(sorted.sender);

      // The last word counts, so the one before is taken back.
      if (sorted.said) {
        sender[sorted.said] -= 1;
      }

      sender[said] += 1;

      if (said === "wanted" && sender.answer === "unneeded") {
        delete sender.answer;
      }

      sorted.said = said;
      sorted.sort = said === "wanted" ? "gather" : "ignore";
      sorted.told = true;
      save();
    },

    answer(mail, answer) {
      senderOf(senderKey(mail)).answer = answer;
      save();
    },

    isNeeded: (mail) => kept.senders[senderKey(mail)]?.answer === "needed",

    rows: (read) =>
      read.mails
        .flatMap((mail) => {
          const sorted = kept.mails[mail.id];

          return sorted && !sorted.past
            ? [
                {
                  id: mail.id,
                  from: mail.from.name || mail.from.address,
                  address: mail.from.address,
                  subject: mail.subject,
                  at: mail.at.toISOString(),
                  sort: sorted.sort,
                  opened: !mail.unread,
                  ...(sorted.said ? { said: sorted.said } : {}),
                },
              ]
            : [];
        })
        .sort((a, b) => b.at.localeCompare(a.at)),
  };
}
