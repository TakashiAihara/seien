import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { careRules } from "../../src/main/care";
import { wordsFor } from "../../src/main/coach";
import { freshest, kindRules, supportRules } from "../../src/main/principles";

describe("the principles", () => {
  test("are in every prompt that speaks to the user", () => {
    const source = readFileSync("src/main/llm.ts", "utf8");

    for (const name of ["system", "talkSystem", "stepSystem", "cheerSystem"]) {
      const start = source.indexOf(`const ${name} = `);
      const prompt = source.slice(start, source.indexOf("`;", start));
      expect(start).toBeGreaterThan(0);
      expect(prompt).toContain("${kindRules}");
      expect(prompt).toContain("${supportRules}");
    }

    expect(kindRules).toContain("Never blame");
    expect(supportRules).toContain("Never praise what you do not know they did");
    const diary = readFileSync("src/main/diary-writer.ts", "utf8");
    expect(diary).toContain("never blame, never count");
    expect(diary).toContain("${supportRules}");
    // In danger, being with the user comes before praise.
    expect(careRules).toContain("comes before everything about praise");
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
      const praise = wordsFor(locale).dones("X");
      expect(new Set(praise).size).toBe(3);
      expect(praise.every((line) => line.includes("X"))).toBe(true);
    }
  });
});
