import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createMailbox, type Mail, type Mails, waitingOf } from "../../src/main/mail";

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
  const it = { at: now.getTime(), reads: 0, forgets: 0, on: true, fails: false, complete: true };
  const failed: unknown[] = [];
  const source = {
    async read() {
      it.reads += 1;

      if (it.fails) {
        throw new Error("no line");
      }

      return { ...box(mails), complete: it.complete };
    },
    forget: () => void (it.forgets += 1),
  };
  const open = () =>
    createMailbox({
      source: () => (it.on ? source : undefined),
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
    expect(box.next()?.id).toBe(one.id);
    box.told(box.next()!);
    box.settle(one);
    expect(box.next()).toBeUndefined();
    it.at += hour;
  }

  expect(box.next()).toBeUndefined();
  it.at = Date.parse("2027-01-01T01:00:00Z");
  expect(box.next()?.id).toBe(mails[3]!.id);
});

test("comes back once without an answer, as often as the user says later, and keeps no words", async () => {
  const one = mail();
  const { it, box, file, open } = mailbox([one]);
  await box.refresh();
  box.told(box.next()!);
  it.at += 2 * hour;
  expect(box.next()).toBeUndefined();
  it.at += hour;
  box.told(box.next()!);
  box.later(one);
  it.at += 3 * hour;
  expect(box.next()?.id).toBe(one.id);
  box.told(one);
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
