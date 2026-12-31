import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHistory, type HistoryEntry, summarize } from "../../src/main/history";

let directory: string;
let file: string;

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
  directory = mkdtempSync(join(tmpdir(), "seien-history-"));
  file = join(directory, "history.json");
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

const day = 24 * 60 * 60_000;

test("keeps what happened across restarts, and drops what is older than 60 days", () => {
  let now = new Date("2027-01-01T09:00:00Z");
  createHistory(file, () => now).add("asked");
  now = new Date(now.getTime() + 59 * day);
  createHistory(file, () => now).add("done");
  expect(createHistory(file).entries()).toHaveLength(2);
  now = new Date(now.getTime() + 2 * day);
  createHistory(file, () => now).add("later");
  expect(
    createHistory(file)
      .entries()
      .map((entry) => entry.kind),
  ).toEqual(["done", "later"]);
});

test("forgets everything when told to", () => {
  const history = createHistory(file);
  history.add("asked");
  history.clear();
  expect(history.entries()).toEqual([]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ entries: [] });
});

test("sets aside a file it cannot read, and skips entries it does not know", () => {
  writeFileSync(file, "{");
  expect(createHistory(file).entries()).toEqual([]);
  expect(existsSync(`${file}.unreadable`)).toBe(true);

  const good = { at: "2027-01-01T00:00:00Z", kind: "done" };
  writeFileSync(
    file,
    JSON.stringify({
      entries: [good, { at: "x", kind: "done" }, { at: good.at, kind: "?" }, null],
    }),
  );
  expect(createHistory(file).entries()).toEqual([good as HistoryEntry]);
});

describe("summarize", () => {
  const at = (hoursAgo: number, now: Date) =>
    new Date(now.getTime() - hoursAgo * 60 * 60_000).toISOString();

  test("tells the latest answers and how the user answers around this hour", () => {
    const now = new Date(2027, 0, 10, 0, 20);
    const entries: HistoryEntry[] = [
      { at: at(48.5, now), kind: "later" }, // 23:50, two days before: the same hour of the day
      { at: at(24, now), kind: "later" },
      { at: at(12, now), kind: "done" }, // noon
      { at: at(2, now), kind: "done" },
      { at: at(0.5, now), kind: "asked" },
    ];

    expect(summarize(entries, now)).toEqual({
      minutesSinceLastAsk: 30,
      latestAnswers: [
        { answer: "done", minutesAgo: 120 },
        { answer: "done", minutesAgo: 720 },
        { answer: "later", minutesAgo: 1440 },
      ],
      aroundThisHour: { done: 0, later: 2 },
    });
  });

  test("has nothing to tell at first", () => {
    expect(summarize([], new Date())).toEqual({
      minutesSinceLastAsk: null,
      latestAnswers: [],
      aroundThisHour: { done: 0, later: 0 },
    });
  });
});
