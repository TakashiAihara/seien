import { expect, test } from "bun:test";
import { askPrompt, talkContext, withInstructions } from "../../src/main/llm";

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

test("talkContext tells the open tasks without their descriptions", () => {
  const context = talkContext({
    tasks: [
      {
        id: "t",
        title: "確定申告",
        description: "secret detail",
        priority: "urgent",
        dueDate: null,
        order: 0,
      },
    ],
    asking: undefined,
    now: new Date("2026-12-22T03:00:00Z"),
  });

  expect(context).toContain("確定申告");
  expect(context).not.toContain("secret detail");
});

test("withInstructions adds the user's words after the base, and nothing when there are none", () => {
  expect(withInstructions("base", undefined)).toBe("base");

  const text = withInstructions("base", "関西弁で話して");
  expect(text).toStartWith("base");
  expect(text).toContain("<instructions>\n関西弁で話して\n</instructions>");
});
