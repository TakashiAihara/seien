import { describe, expect, test } from "bun:test";
import { activeSnoozes, localeOf, pickTask } from "../../src/main/coach";
import type { CoachTask } from "../../src/main/tasks";

function task(id: string, fields: Partial<CoachTask> = {}): CoachTask {
  return { id, title: id, description: null, priority: "none", dueDate: null, order: 0, ...fields };
}

const now = new Date("2026-12-22T03:00:00Z");

describe("pickTask", () => {
  test("picks the most urgent priority first", () => {
    const picked = pickTask(
      [
        task("low", { priority: "low", order: 0 }),
        task("urgent", { priority: "urgent", order: 1 }),
        task("high", { priority: "high", order: 2 }),
      ],
      {},
      now,
    );
    expect(picked?.id).toBe("urgent");
  });

  test("picks the earliest due date within a priority, with undated tasks last", () => {
    const picked = pickTask(
      [
        task("none", { priority: "high", order: 0 }),
        task("later", { priority: "high", dueDate: "2026-12-30T00:00:00Z", order: 1 }),
        task("sooner", { priority: "high", dueDate: "2026-12-23T00:00:00Z", order: 2 }),
      ],
      {},
      now,
    );
    expect(picked?.id).toBe("sooner");
  });

  test("keeps the tool's order when nothing else separates the tasks", () => {
    expect(pickTask([task("b", { order: 1 }), task("a", { order: 0 })], {}, now)?.id).toBe("a");
  });

  test("skips a task until its snooze ends", () => {
    const tasks = [task("first", { priority: "urgent" }), task("second", { priority: "low" })];
    const snoozes = { first: "2026-12-22T04:00:00Z" };

    expect(pickTask(tasks, snoozes, now)?.id).toBe("second");
    expect(pickTask(tasks, snoozes, new Date("2026-12-22T04:00:01Z"))?.id).toBe("first");
  });

  test("returns nothing when every task is snoozed or there are none", () => {
    expect(pickTask([], {}, now)).toBeUndefined();
    expect(pickTask([task("a")], { a: "2026-12-22T05:00:00Z" }, now)).toBeUndefined();
  });
});

test("activeSnoozes drops snoozes that have ended", () => {
  expect(
    activeSnoozes({ old: "2026-12-22T02:59:59Z", current: "2026-12-22T03:00:01Z" }, now),
  ).toEqual({ current: "2026-12-22T03:00:01Z" });
});

test("localeOf speaks Japanese only for Japanese locales", () => {
  expect(localeOf("ja")).toBe("ja");
  expect(localeOf("ja-JP")).toBe("ja");
  expect(localeOf("en-US")).toBe("en");
  expect(localeOf("fr")).toBe("en");
});
