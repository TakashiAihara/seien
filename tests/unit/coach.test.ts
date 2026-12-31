import { describe, expect, test } from "bun:test";
import { activeSnoozes, laterChoices, localeOf, pickTask } from "../../src/main/coach";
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

test("a task the user chose a time for comes first once that time has come", () => {
  const now = new Date("2026-12-22T03:00:00Z");
  const tasks = [task("first", { priority: "urgent" }), task("chosen"), task("longer ago")];
  const promises = { chosen: "2026-12-22T02:00:00Z", "longer ago": "2026-12-22T01:00:00Z" };
  expect(pickTask(tasks, {}, now, promises)?.id).toBe("longer ago");
  expect(pickTask(tasks, {}, now, { chosen: "2026-12-22T03:00:01Z" })?.id).toBe("first");
});

test("laterChoices offers times that still lie ahead", () => {
  const at = (hours: number, minutes = 0) =>
    laterChoices(new Date(2026, 11, 31, hours, minutes)).map(
      (choice) => `${choice.at.getDate()} ${choice.at.getHours()}:${choice.at.getMinutes()}`,
    );

  expect(at(10)).toEqual(["31 11:0", "31 17:0", "1 9:0"]);
  expect(at(15, 45)).toEqual(["31 16:45", "31 20:0", "1 9:0"]);
  expect(at(19)).toEqual(["31 20:0", "1 9:0"]);
  expect(at(2, 30)).toEqual(["31 3:30", "31 9:0"]);
});
