import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { wordsFor } from "../../src/main/coach";
import { freshest, kindRules } from "../../src/main/principles";

describe("the principles", () => {
  test("are in every prompt that speaks to the user", () => {
    const source = readFileSync("src/main/llm.ts", "utf8");

    for (const name of ["system", "talkSystem", "stepSystem", "cheerSystem"]) {
      const start = source.indexOf(`const ${name} = `);
      const prompt = source.slice(start, source.indexOf("`;", start));
      expect(start).toBeGreaterThan(0);
      expect(prompt).toContain("${kindRules}");
    }

    expect(kindRules).toContain("Never blame");
    expect(readFileSync("src/main/diary-writer.ts", "utf8")).toContain("never blame, never count");
  });

  test("name only files that exist", () => {
    const text = readFileSync("docs/principles.md", "utf8");
    const files = [...text.matchAll(/`(src\/[\w./-]+)`/g)].map(([, file]) => file!);
    expect(files.length).toBeGreaterThan(5);

    for (const file of files) {
      expect(readFileSync(file, "utf8").length).toBeGreaterThan(0);
    }
  });

  test("keep the fixed lines from repeating", () => {
    expect(freshest(["a", "b", "c"], [])).toBe("a");
    expect(freshest(["a", "b", "c"], ["a", "b"])).toBe("c");
    expect(freshest(["a", "b", "c"], ["b", "c", "a"])).toBe("b");

    for (const locale of ["ja", "en"] as const) {
      const lines = wordsFor(locale).asks("X");
      expect(new Set(lines).size).toBe(3);
      expect(lines.every((line) => line.includes("X"))).toBe(true);
    }
  });
});
