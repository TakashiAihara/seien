import { expect, test } from "bun:test";
import { performancePrompt, readPerformance } from "../../src/main/decider";
import { serverAddress } from "../../src/main/llm";
import { emotions, gestures } from "../../src/shared/performance";

test("performancePrompt names every choice", () => {
  for (const choice of [...emotions, ...gestures]) {
    expect(performancePrompt).toContain(`- ${choice}: `);
  }
});

test("readPerformance finds the first usable choice", () => {
  expect(readPerformance('{x} {"emotion":"sad"} {"gesture":"bow","emotion":"sad"}')).toEqual({
    emotion: "sad",
    gesture: "bow",
  });
  expect(() => readPerformance("happy")).toThrow("outside the choices");
});

test.each([
  ["", "https://api.anthropic.com"],
  ["https://api.anthropic.com/", "https://api.anthropic.com"],
  ["http://localhost:11434/v1/messages", "http://localhost:11434"],
  ["https://example.com/models/v1/", "https://example.com/models"],
])("serverAddress(%p) is %p", (typed, address) => {
  expect(serverAddress(typed)).toBe(address);
});
