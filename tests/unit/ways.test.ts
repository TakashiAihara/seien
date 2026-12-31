import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJournal } from "../../src/main/journal";
import type { ReactionEntry } from "../../src/main/material";
import { journalRows } from "../../src/main/memory-save";
import { reviewTools, waysToReview } from "../../src/main/review";
import { createWays, wayFile } from "../../src/main/ways";

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

const day = 24 * 60 * 60_000;
const taxes = {
  name: "Taxes",
  description: "Paperwork for the tax office",
  body: "Ask for the envelope first.",
  why: "the envelope helps",
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), "seien-ways-"));
  const directory = join(root, "ways");
  const clock = { now: Date.now() };
  const removed: string[] = [];
  const journal = createJournal(join(root, "journal.jsonl"));
  const open = () =>
    createWays({
      directory,
      recordsFile: join(root, "ways.json"),
      journal,
      removed: (name) => void removed.push(name),
      now: () => new Date(clock.now),
    });

  return { ways: open(), open, journal, directory, clock, removed };
}

test("names files so that every system takes them", () => {
  expect(wayFile("経費 精算")).toBe("経費-精算.md");
  expect(wayFile("../a/b: c?")).toBe("a-b-c.md");
  expect(wayFile("CON")).toBe("way-CON.md");
  expect(wayFile("???")).toBe("way-.md");
});

describe("a way", () => {
  test("is written as a skill, and found again after a restart", () => {
    const { ways, open, directory } = setup();
    expect(ways.learn({ ...taxes, description: 'A "quoted"\nline' })).toBeUndefined();
    expect(readFileSync(join(directory, "Taxes.md"), "utf8")).toBe(
      '---\nname: "Taxes"\ndescription: "A quoted line"\n---\n\nAsk for the envelope first.\n',
    );
    expect(open().all()).toMatchObject([{ name: "Taxes", yours: false, resting: false }]);
    expect(open().awake()[0]!.read()).toBe("Ask for the envelope first.");
  });

  test("goes to rest after 90 days without use, and wakes up again", () => {
    const { ways, clock } = setup();
    ways.learn(taxes);
    clock.now += 80 * day;
    ways.awake()[0]!.read();
    clock.now += 80 * day;
    expect(ways.awake()).toHaveLength(1);
    clock.now += 11 * day;
    expect(ways.awake()).toEqual([]);
    expect(ways.all()).toMatchObject([{ resting: true }]);
    ways.wake("Taxes.md");
    expect(ways.awake()).toHaveLength(1);
  });

  test("stays as the user left it", () => {
    const { ways, directory } = setup();
    ways.learn(taxes);
    expect(ways.learn({ ...taxes, body: "Better." })).toBeUndefined();
    const file = join(directory, "Taxes.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("Better", "Mine"));
    expect(ways.all()[0]!.yours).toBe(true);
    expect(ways.learn(taxes)).toContain("The user wrote");
    expect(readFileSync(file, "utf8")).toContain("Mine.");
  });

  test("can be taken back step by step, but not over a later change", () => {
    const { ways, journal, directory, removed } = setup();
    ways.learn(taxes);
    ways.learn({ ...taxes, body: "Better." });
    const rows = () => journalRows(journal.entries(), { user: "", self: "", days: "" }, ways.text);
    expect(rows().map(({ undoable, changed }) => [undoable, changed])).toEqual([
      [true, true],
      [false, false],
    ]);
    expect(() => ways.undo(journal.entries()[0]!)).toThrow("changed again");
    ways.undo(journal.entries()[1]!);
    expect(ways.all()).toMatchObject([{ body: taxes.body, yours: false }]);
    ways.undo(journal.entries()[0]!);
    expect(existsSync(join(directory, "Taxes.md"))).toBe(false);
    expect(removed).toEqual(["Taxes"]);
  });

  test("leaves no trace when the user deletes it", () => {
    const { ways, journal, removed } = setup();
    ways.learn(taxes);
    ways.remove("Taxes.md");
    expect(ways.all()).toEqual([]);
    expect(journal.entries()).toEqual([]);
    expect(removed).toEqual(["Taxes"]);
    expect(() => ways.remove("../journal.jsonl")).toThrow("no longer there");
  });

  test("keeps its description when the user edits it", () => {
    const { ways } = setup();
    ways.learn(taxes);
    expect(() => ways.save("Taxes.md", "just text")).toThrow("Keep the description");
    ways.save("Taxes.md", "---\ndescription: Papers\n---\n\nNew.");
    expect(ways.all()).toMatchObject([{ name: "Taxes", description: "Papers", yours: true }]);
  });
});

describe("a review", () => {
  const step = (answer: ReactionEntry["answer"], line?: string): ReactionEntry => ({
    at: new Date().toISOString(),
    asked: "step",
    answer,
    minutesUntilAnswer: 1,
    ...(line === undefined ? {} : { task: "Taxes", line }),
  });
  const material = {
    talks: [{ at: new Date().toISOString(), user: "税金はまず封筒を出すと進む" }],
    reactions: [
      step("step-done", "1"),
      step("step-done", "2"),
      step("step-done", "3"),
      step("too-much", "4"),
      step("step-done"),
    ],
    newReactions: 5,
    takenOut: ["way: Cooking"],
  };
  const input = { name: "Taxes", description: "Paperwork", text: "Envelope first." };

  test("writes a way only with the user's words or steps they did", async () => {
    const { toolbox, ways } = reviewTools({ user: "", self: "", days: "" }, material);
    const failed = async (more: object) =>
      (await toolbox.use("write_way", { ...input, ...more })).failed;
    expect(await failed({})).toBe(true);
    expect(await failed({ answers: ["a1", "a2"] })).toBe(true);
    expect(await failed({ answers: ["a1", "a2", "a4"] })).toBe(true);
    expect(await failed({ answers: ["a1", "a2", "a5"] })).toBe(true);
    expect(await failed({ quote: "封筒は嫌い" })).toBe(true);
    expect(await failed({ name: "cooking", quote: "まず封筒を出す" })).toBe(true);
    expect(await failed({ answers: ["a1", "a2", "a3"] })).toBe(false);
    expect(await failed({ text: "Envelope, then pen.", quote: "まず封筒を出す" })).toBe(false);
    expect(ways()).toEqual([
      {
        name: "Taxes",
        description: "Paperwork",
        body: "Envelope, then pen.",
        why: "まず封筒を出す",
      },
    ]);
  });

  test("reads a way before it writes it anew, and leaves the user's alone", async () => {
    const { ways } = setup();
    ways.learn(taxes);
    const { toolbox } = reviewTools({ user: "", self: "", days: "" }, material, [
      ...waysToReview(ways),
      { name: "Mine", description: "d", text: "t", byTheUser: true },
    ]);
    const write = (name: string) =>
      toolbox.use("write_way", { ...input, name, quote: "まず封筒を出す" });
    expect((await write("Taxes")).text).toContain("Read it first");
    expect(await toolbox.use("read_way", { name: "Taxes" })).toEqual({
      text: taxes.body,
      failed: false,
    });
    expect((await write("Taxes")).failed).toBe(false);
    expect((await write("Mine")).failed).toBe(true);
  });
});
