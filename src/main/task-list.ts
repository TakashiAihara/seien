import { randomUUID } from "node:crypto";

import {
  maxTitleLength,
  type OwnTask,
  type TaskChange,
  type TaskDetails,
  taskPriorities,
  type TaskPriority,
} from "../shared/tasks-api";
import { readJsonFile, writeJsonFile } from "./json-file";
import type { TaskSource } from "./tasks";

/** More open tasks than this would not help anyone. */
const maxOpen = 500;
/** How long a finished task can still be reopened. */
const keepDoneMs = 30 * 24 * 60 * 60_000;
/** Tells seien's own tasks from those of other tools wherever only the id is known. */
const idPrefix = "own-";

/** The list of tasks seien keeps itself, so that it needs no other tool. */
export type TaskList = TaskSource & {
  /** Open tasks in the order they were added, then the finished ones of the last weeks. */
  all(): readonly OwnTask[];
  open(): readonly OwnTask[];
  /** Makes all the changes and writes them to disk; throws, changing nothing, when one fails. */
  change(changes: readonly TaskChange[]): void;
  onChange(listener: () => void): void;
};

export const isOwnId = (id: string) => id.startsWith(idPrefix);

const isPriority = (value: unknown): value is TaskPriority =>
  (taskPriorities as readonly unknown[]).includes(value);

/** Whether this is a day that exists, written like "2027-01-31". */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00Z`);

  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** One line without surrounding space, short enough for the bubble. */
export const toTitle = (text: string) =>
  text.replaceAll(/\s+/g, " ").trim().slice(0, maxTitleLength);

/** Reads what a page, a model or a file gave as a change; undefined when it is not one. */
export function readChange(value: unknown): TaskChange | undefined {
  const { kind, id, task } = (value ?? {}) as { kind?: unknown; id?: unknown; task?: unknown };

  if (kind === "add") {
    const details = readDetails(task);

    return details?.title
      ? { kind, task: { dueDate: null, priority: "none", ...details, title: details.title } }
      : undefined;
  }

  if (typeof id !== "string") {
    return undefined;
  }

  if (kind === "edit") {
    const details = readDetails(task);

    return details && { kind, id, task: details };
  }

  return kind === "finish" || kind === "reopen" || kind === "remove" ? { kind, id } : undefined;
}

function readDetails(value: unknown): Partial<TaskDetails> | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }

  const { title, dueDate, priority } = value as Record<string, unknown>;
  const details: Partial<TaskDetails> = {};

  if (title !== undefined) {
    if (typeof title !== "string" || toTitle(title) === "") {
      return undefined;
    }

    details.title = toTitle(title);
  }

  if (dueDate !== undefined) {
    if (dueDate !== null && !isDay(dueDate)) {
      return undefined;
    }

    details.dueDate = dueDate;
  }

  if (priority !== undefined) {
    if (!isPriority(priority)) {
      return undefined;
    }

    details.priority = priority;
  }

  return details;
}

/** The list after the changes. Throws when one is about a task that is not there. */
export function changeTasks(
  tasks: readonly OwnTask[],
  changes: readonly TaskChange[],
  now: Date,
  newId: () => string = () => idPrefix + randomUUID().slice(0, 8),
): OwnTask[] {
  let next = tasks.filter(
    ({ doneAt }) => doneAt === undefined || now.getTime() - Date.parse(doneAt) < keepDoneMs,
  );

  for (const change of changes) {
    if (change.kind === "add") {
      if (next.filter((task) => task.doneAt === undefined).length >= maxOpen) {
        throw new Error(`The list can hold at most ${maxOpen} open tasks.`);
      }

      next.push({ id: newId(), ...change.task });
      continue;
    }

    const index = next.findIndex((task) => task.id === change.id);
    const task = next[index];

    if (!task) {
      throw new Error("This task is no longer on the list.");
    }

    const { doneAt: _doneAt, ...open } = task;

    if (change.kind === "remove") {
      next = next.filter((other) => other !== task);
    } else if (change.kind === "edit") {
      next[index] = { ...task, ...change.task };
    } else {
      next[index] = change.kind === "finish" ? { ...open, doneAt: now.toISOString() } : open;
    }
  }

  return next;
}

function tasksIn(value: unknown): OwnTask[] {
  const { tasks } = (value ?? {}) as { tasks?: unknown };

  if (!Array.isArray(tasks)) {
    throw new TypeError("The task file holds no tasks");
  }

  return tasks.flatMap((entry: unknown): OwnTask[] => {
    const { id, doneAt } = (entry ?? {}) as { id?: unknown; doneAt?: unknown };
    const add = readChange({ kind: "add", task: entry });

    if (typeof id !== "string" || !isOwnId(id) || add?.kind !== "add") {
      return [];
    }

    const done = typeof doneAt === "string" && !Number.isNaN(Date.parse(doneAt));

    return [{ id, ...add.task, ...(done ? { doneAt } : {}) }];
  });
}

export function createTaskList(file: string): TaskList {
  let tasks = readJsonFile(file, tasksIn, []);
  const listeners: (() => void)[] = [];
  const open = () => tasks.filter((task) => task.doneAt === undefined);

  function change(changes: readonly TaskChange[]): void {
    const next = changeTasks(tasks, changes, new Date());
    writeJsonFile(file, { tasks: next });
    tasks = next;
    listeners.forEach((listener) => listener());
  }

  return {
    all: () => [...open(), ...tasks.filter((task) => task.doneAt !== undefined)],
    open,
    change,
    onChange: (listener) => void listeners.push(listener),

    async openTasks() {
      return open().map(({ id, title, dueDate, priority }, order) => ({
        id,
        title,
        dueDate,
        priority,
        description: null,
        order,
      }));
    },

    async complete(task) {
      // The user may have finished or deleted it in the window while the question was open.
      if (open().some(({ id }) => id === task.id)) {
        change([{ kind: "finish", id: task.id }]);
      }
    },

    // The user has nobody to tell here, and the log already holds every answer.
    async note() {},
  };
}
