import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createMailbox,
  type Mail,
  mailOf,
  type Mails,
  unopenedOf,
  waitingOf,
} from "../../src/main/mail";
import type { WayOut } from "../../src/main/unsubscribe";

const hour = 60 * 60_000;
const now = new Date("2026-12-31T12:00:00Z");
let count = 0;

/** A mail from Hanako to the user, a day ago. */
const mail = (change: Partial<Mail> & { hours?: number } = {}): Mail => {
  const { hours = 24, ...rest } = change;
  count += 1;

  return {
    id: `m${count}`,
    thread: `t${count}`,
    at: new Date(now.getTime() - hours * hour),
    from: { name: "Hanako", address: "hanako@example.com" },
    to: ["me@example.com"],
    cc: [],
    subject: "Secret plans",
    own: false,
    machine: false,
    unread: false,
    starred: false,
    newsletter: false,
    link: "https://mail.example",
    ...rest,
  };
};
/** What the user wrote to Hanako long ago. */
const before = mail({
  hours: 2000,
  own: true,
  from: { name: "", address: "me@example.com" },
  to: ["hanako@example.com"],
});
const box = (mails: Mail[], unsure: string[] = []): Mails => ({
  own: ["me@example.com", "alias@example.com"],
  mails: [before, ...mails],
  unsure,
  complete: true,
});
const ids = (mails: Mails) => waitingOf(mails, now).map(({ id }) => id);

test.each([
  ["from somebody the user has written to", {}, true],
  ["to another address of the user", { to: ["x@example.com", "alias@example.com"] }, true],
  ["to the user with a plus", { to: ["me+shop@example.com"] }, true],
  ["with the user only in copy", { to: ["x@example.com"], cc: ["me@example.com"] }, false],
  ["from a stranger", { from: { name: "S", address: "sales@example.com" } }, false],
  ["from a program", { machine: true }, false],
  ["from the user to themselves", { from: { name: "", address: "alias@example.com" } }, false],
  ["of this hour", { hours: 1 }, false],
  ["of two weeks ago", { hours: 14 * 24 }, false],
  ["of a time nobody can read", { at: new Date(Number.NaN) }, false],
])("a mail %s waits: %p", (_what, change, waits) => {
  const one = mail(change);
  expect(ids(box([one]))).toEqual(waits ? [one.id] : []);
});

test("an answer ends the wait, and a new mail starts it again", () => {
  const first = mail({ thread: "a", hours: 48 });
  const answer = mail({ thread: "a", hours: 40, own: true, to: ["hanako@example.com"] });
  const again = mail({ thread: "a", hours: 20 });
  const other = mail({ hours: 30 });
  expect(ids(box([first, other]))).toEqual([first.id, other.id]);
  expect(ids(box([first, answer]))).toEqual([]);
  expect(ids(box([again, first, answer]))).toEqual([again.id]);
  // The user wrote in it, and it is not known when.
  expect(ids(box([first], ["a"]))).toEqual([]);
});

function mailbox(mails: Mail[], file = join(mkdtempSync(join(tmpdir(), "seien-mail-")), "m.json")) {
  const it = {
    at: now.getTime(),
    reads: 0,
    forgets: 0,
    looked: 0,
    on: true,
    fails: false,
    stuck: false,
    complete: true,
    wants: { answers: true, newsletters: true },
    way: { kind: "mail" } as WayOut | undefined,
  };
  const failed: unknown[] = [];
  const source = {
    async read() {
      it.reads += 1;

      if (it.fails) {
        throw new Error("no line");
      }

      return { ...box(mails), complete: it.complete };
    },
    async wayOut() {
      it.looked += 1;

      if (it.stuck) {
        throw new Error("asked too much");
      }

      return it.way;
    },
    isGenuine: async () => true,
    forget: () => void (it.forgets += 1),
  };
  const open = () =>
    createMailbox({
      source: () => (it.on ? source : undefined),
      wants: () => it.wants,
      file,
      dayOf: (at) => at.toISOString().slice(0, 10),
      failed: (error) => failed.push(error),
      now: () => it.at,
    });

  return { it, failed, file, open, box: open() };
}

test("speaks of one an hour, and of three a day at most", async () => {
  const mails = [50, 49, 48, 47].map((hours) => mail({ hours }));
  const { it, box } = mailbox(mails);
  expect(box.next()).toBeUndefined();
  await box.refresh();

  for (const one of mails.slice(0, 3)) {
    expect(mailOf(box.next()!)?.id).toBe(one.id);
    const notice = box.next()!;
    box.told(notice);
    box.settle(notice);
    expect(box.next()).toBeUndefined();
    it.at += hour;
  }

  expect(box.next()).toBeUndefined();
  it.at = Date.parse("2027-01-01T01:00:00Z");
  expect(mailOf(box.next()!)?.id).toBe(mails[3]!.id);
});

test("comes back once without an answer, as often as the user says later, and keeps no words", async () => {
  const one = mail();
  const { it, box, file, open } = mailbox([one]);
  await box.refresh();
  box.told(box.next()!);
  it.at += 2 * hour;
  expect(box.next()).toBeUndefined();
  it.at += hour;
  const notice = box.next()!;
  box.told(notice);
  box.later(notice);
  it.at += 3 * hour;
  expect(mailOf(box.next()!)?.id).toBe(one.id);
  box.told(box.next()!);
  it.at += 24 * hour;
  expect(box.next()).toBeUndefined();

  // It is still known after a restart.
  const again = open();
  await again.refresh();
  expect(again.next()).toBeUndefined();
  expect(readFileSync(file, "utf8")).not.toMatch(/Hanako|hanako|Secret/);
});

test("reads every ten minutes, and each minute while there is more", async () => {
  const { it, box, failed } = mailbox([mail()]);
  it.complete = false;
  await box.refresh();
  it.at += 60_000;
  it.complete = true;
  await box.refresh();
  it.at += 60_000;
  await box.refresh();
  expect(it.reads).toBe(2);
  it.at += 10 * 60_000;
  it.fails = true;
  await box.refresh();
  expect(failed).toHaveLength(1);
  // What was read before stays.
  expect(box.next()).toBeDefined();
});

test("forgets everything when the user does not want it any more", async () => {
  const { it, box } = mailbox([mail()]);
  await box.refresh();
  it.on = false;
  expect(box.next()).toBeUndefined();
  await box.refresh();
  expect(it.forgets).toBe(1);
  it.on = true;
  expect(box.next()).toBeUndefined();
});

/** Issues of a newsletter, one each week, the newest of yesterday. */
const issues = (number: number, change: Partial<Mail> = {}, address = "news@example.com") =>
  Array.from({ length: number }, (_, index) =>
    mail({
      hours: 24 + index * 7 * 24,
      from: { name: "News", address },
      machine: true,
      newsletter: true,
      unread: true,
      ...change,
    }),
  );
const day = 24 * hour;

test.each([
  ["nobody opens", issues(4), true],
  ["came too seldom to tell", issues(3), false],
  ["came all at once", issues(4).map((one) => ({ ...one, at: new Date(+now - day) })), false],
  ["was opened once", issues(5).with(2, issues(1, { unread: false })[0]!), false],
  ["has a starred issue", issues(5).with(2, issues(1, { starred: true })[0]!), false],
  [
    "ended by itself",
    issues(5).map((one) => ({ ...one, at: new Date(+one.at - 30 * day) })),
    false,
  ],
  ["cannot be stopped", issues(5, { newsletter: false }), false],
  ["comes from somebody the user writes to", issues(5, {}, "hanako@example.com"), false],
])("a newsletter that %s", (_what, mails, never) => {
  expect(unopenedOf(box(mails), now).map(({ id }) => id)).toEqual(never ? [mails[0]!.id] : []);
});

test("asks about one newsletter a day, after the people who wait", async () => {
  const waits = mail();
  const [a, b] = [issues(5, {}, "a@example.com"), issues(4, {}, "b@example.com")];
  const { it, box, file } = mailbox([waits, ...a, ...b]);
  await box.refresh();
  expect(box.next()).toMatchObject({ kind: "answer", mail: { id: waits.id } });
  box.settle(box.next()!);
  const first = box.next()!;
  // Unopened for the longest time.
  expect(first).toMatchObject({
    kind: "newsletter",
    mail: { id: a[0]!.id },
    way: { kind: "mail" },
  });
  box.told(first);
  box.settle(first);
  it.at += 12 * hour;
  await box.refresh();
  expect(box.next()).toBeUndefined();
  it.at += 12 * hour;
  expect(box.next()).toMatchObject({ kind: "newsletter", mail: { id: b[0]!.id } });
  box.later(box.next()!);
  it.at += 6 * day;
  expect(box.next()).toBeUndefined();
  it.at += day;
  expect(box.next()).toBeDefined();
  expect(readFileSync(file, "utf8")).not.toMatch(/@|News/);
});

test("does not ask when there is no way out, when more is to come, or when it is not wanted", async () => {
  const { it, box } = mailbox(issues(5));
  it.way = undefined;
  await box.refresh();
  expect(box.next()).toBeUndefined();
  it.at += hour;
  await box.refresh();
  // It was looked into once.
  expect(it.looked).toBe(1);

  it.way = { kind: "mail" };
  it.complete = false;
  await box.reset();
  expect(box.next()).toBeUndefined();
  it.complete = true;
  await box.reset();
  expect(box.next()).toBeDefined();
  it.wants.newsletters = false;
  expect(box.next()).toBeUndefined();
});

test("looks for a way out again in the next mail, and after a look that failed", async () => {
  const all = issues(4);
  const { it, box, failed } = mailbox(all);
  it.stuck = true;
  await box.refresh();
  expect(box.next()).toBeUndefined();
  // The mail itself was read, so this is no reason to slow down or to tell the user.
  expect(failed).toEqual([]);

  it.stuck = false;
  it.way = undefined;
  it.at += hour;
  await box.refresh();
  it.at += hour;
  await box.refresh();
  expect(it.looked).toBe(2);

  it.way = { kind: "mail" };
  all.unshift({ ...all[0]!, id: "the-next", at: new Date(now) });
  it.at += hour;
  await box.refresh();
  expect(box.next()).toMatchObject({ kind: "newsletter", mail: { id: "the-next" } });
});
