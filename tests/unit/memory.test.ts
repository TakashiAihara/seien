import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeFacts, createMemory, maxFacts } from "../../src/main/memory";

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

function memoryFile(): string {
  return join(mkdtempSync(join(tmpdir(), "seien-memory-")), "memory.json");
}

describe("changeFacts", () => {
  test("keeps each fact once, as one line", () => {
    expect(changeFacts(["a"], { add: [" b\n c ", "a", " "], remove: [] })).toEqual(["a", "b c"]);
  });

  test("lets a changed fact take the place of the old one", () => {
    expect(changeFacts(["a", "b"], { add: ["a2"], remove: ["a"] })).toEqual(["b", "a2"]);
  });

  test("drops the oldest facts when there are too many", () => {
    const facts = Array.from({ length: maxFacts }, (_, index) => `fact ${index}`);
    const next = changeFacts(facts, { add: ["new"], remove: [] });
    expect(next).toHaveLength(maxFacts);
    expect(next[0]).toBe("fact 1");
    expect(next.at(-1)).toBe("new");
  });
});

describe("createMemory", () => {
  test("finds the facts again after a restart", () => {
    const file = memoryFile();
    createMemory(file).change({ add: ["コーヒーが好き"], remove: [] });
    expect(createMemory(file).facts()).toEqual(["コーヒーが好き"]);
  });

  test("sets a file it cannot read aside instead of overwriting it", () => {
    const file = memoryFile();
    writeFileSync(file, '{"facts": ["half');
    const memory = createMemory(file);
    expect(memory.facts()).toEqual([]);
    memory.change({ add: ["new"], remove: [] });
    expect(readFileSync(`${file}.unreadable`, "utf8")).toBe('{"facts": ["half');
  });

  test("changes nothing when the file cannot be written", () => {
    const file = memoryFile();
    const memory = createMemory(file);
    mkdirSync(join(file, "in the way"), { recursive: true });
    expect(() => memory.change({ add: ["new"], remove: [] })).toThrow();
    expect(memory.facts()).toEqual([]);
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });
});
