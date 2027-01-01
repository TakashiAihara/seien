import { expect, test } from "bun:test";
import { performancePrompt, readPerformance } from "../../src/main/decider";
import { serverAddress } from "../../src/main/llm";
import { emotions, parts } from "../../src/shared/performance";
import { stanceNames } from "../../src/shared/stance";

test("performancePrompt names every choice", () => {
  for (const choice of [...emotions, ...Object.values(parts).flat(), ...stanceNames]) {
    expect(performancePrompt("ask")).toContain(`- ${choice}: `);
  }
});

test("readPerformance finds the first usable choice", () => {
  const text = '{x} {"emotion":"sad"} {"arms":"heart","emotion":"sad","speed":"slow"}';
  expect(readPerformance(text, "talk")).toEqual({
    emotion: "sad",
    motion: { arms: "heart", head: "still", body: "still", size: "normal", speed: "slow" },
  });
  expect(() => readPerformance("happy", "talk")).toThrow("outside the choices");
});

test.each([
  ["", "https://api.anthropic.com"],
  ["https://api.anthropic.com/", "https://api.anthropic.com"],
  ["http://localhost:11434/v1/messages", "http://localhost:11434"],
  ["https://example.com/models/v1/", "https://example.com/models"],
])("serverAddress(%p) is %p", (typed, address) => {
  expect(serverAddress(typed)).toBe(address);
});
