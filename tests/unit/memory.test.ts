import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyChange,
  createMemory,
  draftOf,
  looksSecret,
  notesIn,
  toNote,
} from "../../src/main/memory";
import { saveNotes } from "../../src/main/memory-save";
import { noteLimits } from "../../src/shared/memory-api";

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

const folder = () => mkdtempSync(join(tmpdir(), "seien-memory-"));
const adding = (...add: string[]) => ({ about: "user" as const, add, remove: [] });

describe("the text of a file", () => {
  test("starts with a heading, and keeps each note once", () => {
    const text = applyChange("", adding("a", "a"));
    expect(text).toBe("# About the user\n\n- a\n");
    expect(applyChange(text, adding("a", "b"))).toBe("# About the user\n\n- a\n- b\n");
  });

  test("leaves what the user wrote around the notes alone", () => {
    const text = "Call me Kai.\r\n\r\n* old\r\n  - kept\r\n\r\nOne more line.";
    expect(applyChange(text, { about: "user", add: ["new"], remove: ["old"] })).toBe(
      "Call me Kai.\n\n  - kept\n\nOne more line.\n\n- new\n",
    );
  });

  test("makes one short line of a note", () => {
    expect(toNote(" - Likes\n\u202Ecoffee \u200B")).toBe("Likes coffee");
    expect(toNote("x".repeat(300))).toHaveLength(200);
  });
});

test("tells keys and card numbers from ordinary words", () => {
  for (const text of [
    `The key is sk-ant-${"a1".repeat(10)}`,
    `ghp_${"a1".repeat(18)}`,
    "Card 4242 4242 4242 4242",
    "0123456789abcdef0123456789abcdef",
  ]) {
    expect(looksSecret(text)).toBe(true);
  }

  for (const text of [
    "Phone 090-1234-5678",
    "Born on 1990-01-02",
    "Works at https://example.com/some/long/path/to/a/page",
    "請求書は毎月 25 日に出す",
  ]) {
    expect(looksSecret(text)).toBe(false);
  }
});

describe("draftOf", () => {
  test("says what is wrong with a change, and leaves it out", () => {
    const draft = draftOf({ user: "- a\n", self: "" });
    expect(draft.make({ about: "user", add: [], remove: ["b"] })).toContain("no such note");
    expect(draft.make(adding("a"))).toContain("already");
    expect(draft.make(adding(`sk-ant-${"a1".repeat(10)}`))).toContain("must not");
    expect(draft.changes()).toEqual([]);
  });

  test("keeps a full file from growing until something makes room", () => {
    const long = Array.from({ length: 16 }, (_, i) => `- ${String(i).padEnd(185, "x")}`);
    const draft = draftOf({ user: `${long.join("\n")}\n`, self: "" });
    expect(draft.make(adding("y".repeat(100)))).toContain("no room");
    const [first, second] = draft.notes("user");
    expect(draft.make({ about: "user", add: ["both"], remove: [first!, second!] })).toBeUndefined();
    expect(draft.make(adding("y".repeat(100)))).toBeUndefined();
  });

  test("lets a file that is too long already get shorter", () => {
    const draft = draftOf({ user: `- a\n- ${"b".repeat(4000)}\n`, self: "" });
    expect(draft.make({ about: "user", add: [], remove: ["a"] })).toBeUndefined();
  });
});

describe("createMemory", () => {
  test("finds the notes again after a restart, in files the user can read", () => {
    const directory = folder();
    createMemory(directory).change([adding("コーヒーが好き")], "talk");
    expect(createMemory(directory).known()).toEqual({ user: "- コーヒーが好き", self: "" });
    expect(readFileSync(join(directory, "USER.md"), "utf8")).toBe(
      "# About the user\n\n- コーヒーが好き\n",
    );
    expect(existsSync(join(directory, "SEIEN.md"))).toBe(false);
  });

  test("goes by what the user made of a file in an editor", () => {
    const directory = folder();
    const memory = createMemory(directory);
    memory.change([adding("a", "b")], "talk");
    writeFileSync(join(directory, "USER.md"), "\uFEFFNew words.\r\n- b\r\n");
    expect(memory.known().user).toBe("New words.\r\n- b");
    memory.change([adding("c")], "talk");
    expect(notesIn(memory.texts().user)).toEqual(["b", "c"]);
  });

  test("hears of a change made in an editor", async () => {
    const directory = folder();
    const memory = createMemory(directory);
    const { promise, resolve } = Promise.withResolvers<void>();
    memory.onChange(resolve);
    writeFileSync(join(directory, "SEIEN.md"), "- Short lines work.\n");
    await promise;
    expect(memory.known().self).toBe("- Short lines work.");
  });

  test("gives the model no more than a file may hold, in whole lines", () => {
    const directory = folder();
    const lines = Array.from({ length: 40 }, (_, i) => `- ${String(i).padEnd(100, "x")}`);
    writeFileSync(join(directory, "USER.md"), lines.join("\n"));
    const { user } = createMemory(directory).known();
    expect(user.length).toBeLessThanOrEqual(noteLimits.user);
    expect(lines).toContain(user.split("\n").at(-1)!);
  });

  test("brings in everything an earlier version kept, once", () => {
    const directory = folder();
    const formerFile = join(directory, "memory.json");
    const facts = Array.from({ length: 100 }, (_, i) => `fact ${i} ${"x".repeat(150)}`);
    writeFileSync(formerFile, JSON.stringify({ facts }));
    const memory = createMemory(join(directory, "memory"), { formerFile });
    expect(notesIn(memory.texts().user)).toEqual(facts);
    expect(existsSync(formerFile)).toBe(false);
    expect(existsSync(`${formerFile}.imported`)).toBe(true);

    memory.write("user", "- only this");
    const again = createMemory(join(directory, "memory"), { formerFile });
    expect(notesIn(again.texts().user)).toEqual(["only this"]);
  });

  test("changes nothing when a file cannot be written", () => {
    const directory = folder();
    const memory = createMemory(directory);
    memory.change([adding("a")], "talk");
    mkdirSync(join(directory, "SEIEN.md.tmp", "in the way"), { recursive: true });
    const both = [adding("b"), { about: "self" as const, add: ["c"], remove: [] }];
    expect(() => memory.change(both, "talk")).toThrow();
    expect(notesIn(memory.texts().user)).toEqual(["a"]);
  });
});

test("the window does not write over what the avatar learned in the meantime", () => {
  const memory = createMemory(folder());
  const page = {
    form: () => ({ texts: memory.texts() }),
    write: memory.write,
  };
  expect(saveNotes(page, "user", "", "- a")).toEqual({ ok: true });
  const shown = memory.texts().user;
  memory.change([adding("b")], "talk");
  expect(saveNotes(page, "user", shown, "- c")).toMatchObject({ ok: false, changed: true });
  expect(saveNotes(page, "user", memory.texts().user, "x".repeat(3001))).toMatchObject({
    ok: false,
  });
  expect(saveNotes(page, "nobody", "", "")).toMatchObject({ ok: false });
  expect(notesIn(memory.texts().user)).toEqual(["a", "b"]);
});
