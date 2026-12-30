import { expect, test } from "bun:test";
import { askPrompt } from "../../src/main/llm";

test("askPrompt sends the task and the language, with long descriptions cut", () => {
  const prompt = JSON.parse(
    askPrompt(
      {
        id: "t",
        title: "確定申告",
        description: "x".repeat(5000),
        priority: "urgent",
        dueDate: "2027-03-15T00:00:00Z",
        order: 0,
      },
      "ja",
      new Date("2026-12-22T03:00:00Z"),
    ),
  );

  expect(prompt.task).toMatchObject({
    title: "確定申告",
    priority: "urgent",
    dueDate: "2027-03-15T00:00:00Z",
  });
  expect(prompt.task.description).toHaveLength(1000);
  expect(prompt.instruction).toContain("Japanese");
  expect(prompt.now).toBe("2026-12-22T03:00:00.000Z");
});
