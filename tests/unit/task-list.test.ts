import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeTasks, createTaskList, isDay, readChange } from "../../src/main/task-list";
import { type CoachTask, combineSources, type TaskSource } from "../../src/main/tasks";
import type { OwnTask } from "../../src/shared/tasks-api";

const now = new Date("2027-01-10T00:00:00Z");
const details = { dueDate: null, priority: "none" } as const;
const one: OwnTask = { id: "own-1", title: "one", ...details };
const file = () => join(mkdtempSync(join(tmpdir(), "seien-list-")), "tasks.json");

test("adds, edits, finishes, reopens and removes", () => {
  const added = changeTasks(
    [one],
    [readChange({ kind: "add", task: { title: "two" } })!],
    now,
    () => "own-2",
  );
  expect(added).toEqual([one, { id: "own-2", title: "two", ...details }]);

  const edited = changeTasks(
    added,
    [{ kind: "edit", id: "own-2", task: { priority: "high" } }],
    now,
  );
  expect(edited[1]).toEqual({ id: "own-2", title: "two", dueDate: null, priority: "high" });

  const done = changeTasks(edited, [{ kind: "finish", id: "own-1" }], now);
  expect(done[0]).toEqual({ ...one, doneAt: now.toISOString() });
  expect(changeTasks(done, [{ kind: "reopen", id: "own-1" }], now)[0]).toEqual(one);
  expect(changeTasks(done, [{ kind: "remove", id: "own-1" }], now)).toHaveLength(1);
});

test("changes nothing when one change is about a task that is gone", () => {
  const list = createTaskList(file());
  list.change([{ kind: "add", task: { title: "one", ...details } }]);
  const before = list.all();

  expect(() =>
    list.change([
      { kind: "finish", id: before[0]!.id },
      { kind: "finish", id: "own-x" },
    ]),
  ).toThrow("no longer on the list");
  expect(list.all()).toEqual(before);
});

test("forgets a finished task after 30 days", () => {
  const old = { ...one, doneAt: "2026-12-01T00:00:00Z" };
  const recent = { ...one, id: "own-2", doneAt: "2027-01-01T00:00:00Z" };

  expect(changeTasks([old, recent], [], now)).toEqual([recent]);
});

test("keeps the list over a restart, and starts empty from a broken file", () => {
  const path = file();
  const list = createTaskList(path);
  let told = 0;
  list.onChange(() => (told += 1));
  list.change([{ kind: "add", task: { title: "one", dueDate: "2027-01-31", priority: "low" } }]);

  expect(told).toBe(1);
  expect(createTaskList(path).open()).toEqual(list.open());

  writeFileSync(path, "{");
  expect(createTaskList(path).all()).toEqual([]);
});

test("reads only changes that make sense", () => {
  expect(readChange({ kind: "add", task: { title: " a\n b " } })).toEqual({
    kind: "add",
    task: { title: "a b", ...details },
  });

  for (const bad of [
    null,
    { kind: "add" },
    { kind: "add", task: { title: "  " } },
    { kind: "add", task: { title: "a", dueDate: "2027-02-30" } },
    { kind: "add", task: { title: "a", priority: "huge" } },
    { kind: "finish" },
    { kind: "explode", id: "own-1" },
  ]) {
    expect(readChange(bad)).toBeUndefined();
  }

  expect(isDay("2028-02-29")).toBe(true);
  expect(isDay("2027-1-1")).toBe(false);
});

test("reads every place, and fails only when there is nothing to show", async () => {
  const task = (id: string): CoachTask => ({
    id,
    title: id,
    description: null,
    order: 0,
    ...details,
  });
  const place = (tasks: CoachTask[] | Error, finished: string[] = []): TaskSource => ({
    async openTasks() {
      if (tasks instanceof Error) {
        throw tasks;
      }

      return tasks;
    },
    complete: async ({ id }) => void finished.push(id),
    note: async () => {},
  });
  const finished: string[] = [];
  const failures: unknown[] = [];
  const down = new Error("down");
  const both = combineSources(
    [place([task("a")]), place([task("b")], finished), place(down)],
    (e) => failures.push(e),
  );
  const tasks = await both.openTasks();

  expect(tasks.map(({ id, order }) => [id, order])).toEqual([
    ["a", 0],
    ["b", 1],
  ]);
  expect(failures).toEqual([down]);
  await both.complete(tasks[1]!);
  expect(finished).toEqual(["b"]);
  await expect(combineSources([place([]), place(down)], () => {}).openTasks()).rejects.toThrow(
    "down",
  );
});
