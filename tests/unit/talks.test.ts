import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTalks } from "../../src/main/talks";

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

const setup = () => {
  const directory = mkdtempSync(join(tmpdir(), "seien-talks-"));
  const talks = createTalks(directory);
  const say = (at: string, user: string, avatar?: string) =>
    talks.add({ at: new Date(at).toISOString(), user, ...(avatar ? { avatar } : {}) });

  return { directory, talks, say };
};

describe("search", () => {
  test("puts together what belongs together, whatever form the letters have", () => {
    const { talks, say } = setup();
    say("2027-01-04T09:00:00", "おはよう");
    say("2027-01-04T10:00:00", "引っ越しを考えてる", "どこへ？");
    say("2027-01-04T10:02:00", "神戸のＡＢＣ不動産", "いいですね");
    say("2027-01-04T10:30:00", "おなかすいた");
    expect(talks.search({ words: ["abc"] })).toEqual([
      { at: "2027-01-04T10:00", user: "引っ越しを考えてる", you: "どこへ？" },
      { at: "2027-01-04T10:02", user: "神戸のＡＢＣ不動産", you: "いいですね" },
    ]);
    expect(talks.search({ words: ["転職", " "] })).toEqual([]);
  });

  test("prefers what holds more of the words, and then what is newer", () => {
    const { talks, say } = setup();
    say("2027-01-01T10:00:00", "red blue");
    for (let day = 2; day <= 9; day += 1) {
      say(`2027-01-0${day}T10:00:00`, `red ${day}`);
    }
    const found = talks.search({ words: ["red", "blue"] }).map(({ user }) => user);
    expect(found).toEqual(["red blue", "red 5", "red 6", "red 7", "red 8", "red 9"]);
  });

  test("keeps to the days, also without words and over the end of a month", () => {
    const { talks, say, directory } = setup();
    say("2027-01-30T10:00:00", "a");
    say("2027-01-31T23:50:00", "b");
    say("2027-02-01T00:10:00", "c");
    say("2027-02-02T10:00:00", "d");
    expect(readdirSync(directory).sort()).toEqual(["2027-01.jsonl", "2027-02.jsonl"]);
    const found = talks.search({ words: [], from: "2027-01-31", to: "2027-02-01" });
    expect(found.map(({ user }) => user)).toEqual(["b", "c"]);
  });
});

test("survives a restart and a broken line, forgets after a year, and can be cleared", () => {
  const { directory, talks, say } = setup();
  say("2026-01-15T10:00:00", "old");
  say("2027-01-15T10:00:00", "a year later");
  appendFileSync(join(directory, "2027-01.jsonl"), "half a li\n");
  expect(createTalks(directory).summary()).toEqual({
    count: 2,
    since: new Date("2026-01-15T10:00:00").toISOString(),
  });
  say("2027-02-01T10:00:00", "now");
  expect(talks.search({ words: ["old"] })).toEqual([]);
  talks.clear();
  expect(talks.summary()).toEqual({ count: 0 });
  expect(readdirSync(directory)).toEqual([]);
});
