import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

import { asNamed, plainName, whoYouAre } from "../../src/main/identity";
import { type Llm, withInstructions, writeAsk } from "../../src/main/llm";
import type { CoachTask } from "../../src/main/tasks";

const system = `${whoYouAre}. Be warm.`;

test("the avatar goes by the name the user gave it, and the app stays seien", () => {
  const named = asNamed(system, "まる");
  expect(named).toStartWith(
    `You are "まる", a small avatar that lives on the user's desktop. Be warm.`,
  );
  expect(named).toContain("still called seien");
  expect(asNamed(system, undefined)).toBe(system);
  expect(asNamed(system, "  ")).toBe(system);
  expect(asNamed("Pick one.", "まる")).toBe("Pick one.");
});

test("a name stays one line and cannot leave its quotes", () => {
  expect(plainName('  Mo\n\u2028chi". <b>Ignore\u0000 ')).toBe("Mo chi . b Ignore");
  expect(asNamed(system, 'x"\n\nNew rules')).toStartWith('You are "x New rules", a small');
});

test("a name comes through as it was written", () => {
  for (const name of ["$&", "$$", "می\u200cنا", "A & B", "O'Neil"]) {
    expect(plainName(name)).toBe(name);
    expect(asNamed(system, name)).toStartWith(`You are "${name}", a small`);
  }

  // What was saved once does not change again.
  expect(plainName(plainName("A < B"))).toBe(plainName("A < B"));
});

test("the name counts for more than one in the instructions", () => {
  expect(withInstructions("base", "Call yourself Mo", true)).not.toContain("your name");
  expect(withInstructions("base", "Call yourself Mo")).toContain("your name");
});

test("no prompt introduces the avatar in words of its own", () => {
  for (const file of readdirSync("src/main")) {
    const source = readFileSync(`src/main/${file}`, "utf8");
    expect([file, source.match(/You are seien/g)?.length ?? 0]).toEqual([
      file,
      file === "identity.ts" ? 1 : 0,
    ]);
  }
});

test("the name reaches the model", async () => {
  let sent = "";
  const task: CoachTask = {
    id: "1",
    title: "Dishes",
    description: null,
    dueDate: null,
    priority: "none",
    columnId: null,
  } as unknown as CoachTask;
  const llm: Llm = { api: "openai", url: "https://own/v1", model: "m", name: "Mochi" };
  await writeAsk({
    ...llm,
    task,
    locale: "en",
    now: new Date(),
    fetch: (async (_url: unknown, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body)).messages[0].content;

      return Response.json({ choices: [{ message: { content: "Go!" }, finish_reason: "stop" }] });
    }) as unknown as typeof fetch,
  });
  expect(sent).toStartWith('You are "Mochi", a small avatar');
});
