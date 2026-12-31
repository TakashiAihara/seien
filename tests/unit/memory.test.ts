import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyChange,
  createMemory,
  draftOf,
  looksSecret,
  type NoteChange,
  notesIn,
  toNote,
} from "../../src/main/memory";
import { journalRows, saveNotes } from "../../src/main/memory-save";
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
      "Call me Kai.\n\n* new\n  - kept\n\nOne more line.\n",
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
    const draft = draftOf({ user: "- a\n", self: "", days: "" });
    expect(draft.make({ about: "user", add: [], remove: ["b"] })).toContain("no such note");
    expect(draft.make(adding("a"))).toContain("already");
    expect(draft.make(adding(`sk-ant-${"a1".repeat(10)}`))).toContain("must not");
    expect(draft.changes()).toEqual([]);
  });

  test("keeps a full file from growing until something makes room", () => {
    const long = Array.from({ length: 16 }, (_, i) => `- ${String(i).padEnd(185, "x")}`);
    const draft = draftOf({ user: `${long.join("\n")}\n`, self: "", days: "" });
    expect(draft.make(adding("y".repeat(100)))).toContain("no room");
    const [first, second] = draft.notes("user");
    expect(draft.make({ about: "user", add: ["both"], remove: [first!, second!] })).toBeUndefined();
    expect(draft.make(adding("y".repeat(100)))).toBeUndefined();
  });

  test("lets a file that is too long already get shorter", () => {
    const draft = draftOf({ user: `- a\n- ${"b".repeat(4000)}\n`, self: "", days: "" });
    expect(draft.make({ about: "user", add: [], remove: ["a"] })).toBeUndefined();
  });
});

describe("createMemory", () => {
  test("has a day on its mind for 60 days, and keeps it in the file", () => {
    const memory = createMemory(folder());
    const text = "- 2026-10-01: old\n- 2026-12-01: recent\n- no day\n";
    memory.write("days", text);
    expect(memory.known(new Date("2026-12-31T12:00:00")).days).toBe(
      "- 2026-12-01: recent\n- no day",
    );
    expect(memory.texts().days).toBe(text);
  });

  test("finds the notes again after a restart, in files the user can read", () => {
    const directory = folder();
    createMemory(directory).change([adding("コーヒーが好き")], "talk");
    expect(createMemory(directory).known()).toEqual({
      user: "- コーヒーが好き",
      self: "",
      days: "",
    });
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

describe("the journal", () => {
  const rows = (memory: ReturnType<typeof createMemory>) =>
    journalRows(memory.journal(), memory.texts());

  test("tells when, by whom and why each note came, also after a restart", () => {
    const directory = folder();
    const memory = createMemory(directory);
    memory.change([{ ...adding("likes tea"), why: "I like tea" }], "talk");
    memory.write("user", "- likes tea\n- has a cat");
    writeFileSync(
      join(directory, "journal.jsonl"),
      `${readFileSync(join(directory, "journal.jsonl"), "utf8")}half a li`,
    );
    expect(rows(createMemory(directory))).toMatchObject([
      { by: "user", added: [{ text: "has a cat", there: true }], removed: [], undoable: true },
      { by: "talk", added: [{ text: "likes tea", there: true }], why: "I like tea" },
    ]);
  });

  test("takes a change back, as long as nothing came after it", () => {
    const edited: NoteChange[] = [];
    const memory = createMemory(folder(), { edited: (change) => edited.push(change) });
    memory.change([adding("tea", "coffee")], "talk");
    memory.change([{ about: "user", add: ["hot drinks"], remove: ["tea", "coffee"] }], "review");
    expect(rows(memory).map(({ undoable }) => undoable)).toEqual([true, false]);
    memory.undo(rows(memory)[0]!.id);
    expect(notesIn(memory.texts().user)).toEqual(["tea", "coffee"]);
    expect(edited).toEqual([{ about: "user", add: ["tea", "coffee"], remove: ["hot drinks"] }]);
    expect(rows(memory).map(({ undoable }) => undoable)).toEqual([true]);
    expect(() => memory.undo("gone")).toThrow("no longer listed");
  });

  test("puts a note in other words where it stands", () => {
    const memory = createMemory(folder());
    memory.write("user", "- a\n- b\n- c");
    memory.amend("user", "b", " B! ");
    expect(memory.texts().user).toBe("- a\n- B!\n- c\n");
    expect(() => memory.amend("user", "b", "x")).toThrow("no such note");
    expect(() => memory.amend("user", "a", " ")).toThrow("Enter");
  });

  test("forgets a note with everything it came from", () => {
    const directory = folder();
    const memory = createMemory(directory);
    memory.change([{ ...adding("secret one", "other"), why: "secret words" }], "talk");
    memory.change([{ about: "user", add: ["secret two"], remove: ["secret one"] }], "review");
    memory.forget("user", "secret two");
    expect(notesIn(memory.texts().user)).toEqual(["other"]);
    expect(readFileSync(join(directory, "journal.jsonl"), "utf8")).not.toContain("secret");
    expect(rows(memory)).toMatchObject([{ added: [{ text: "other", there: true }] }]);
  });

  test("notes what the user does in an editor, which may empty the file first", async () => {
    const directory = folder();
    const edited: NoteChange[] = [];
    const memory = createMemory(directory, { edited: (change) => edited.push(change) });
    memory.change([adding("a", "b")], "talk");
    const { promise, resolve } = Promise.withResolvers<void>();
    memory.onChange(resolve);
    writeFileSync(join(directory, "USER.md"), "");
    await Bun.sleep(400);
    writeFileSync(join(directory, "USER.md"), "- a\n- c\n");
    await promise;
    expect(edited).toEqual([{ about: "user", add: ["c"], remove: ["b"] }]);
  });
});
