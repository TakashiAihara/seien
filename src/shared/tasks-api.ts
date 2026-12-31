export const taskPriorities = ["urgent", "high", "medium", "low", "none"] as const;
export type TaskPriority = (typeof taskPriorities)[number];

/** The most characters the title of a task can have. */
export const maxTitleLength = 200;

/** What the user can say about a task on seien's own list. */
export type TaskDetails = {
  title: string;
  /** The day it is due, such as "2027-01-31", or null. */
  dueDate: string | null;
  priority: TaskPriority;
};

export type OwnTask = TaskDetails & {
  id: string;
  /** When it was finished (ISO 8601); absent while it is open. */
  doneAt?: string;
};

/** One change to the list, whoever makes it: the user in the window or the model in a talk. */
export type TaskChange =
  | { kind: "add"; task: TaskDetails }
  | { kind: "edit"; id: string; task: Partial<TaskDetails> }
  | { kind: "finish" | "reopen" | "remove"; id: string };

export type TaskChangeResult = { ok: true } | { ok: false; error: string };

export type TasksApi = {
  load(): Promise<OwnTask[]>;
  change(change: TaskChange): Promise<TaskChangeResult>;
  /** Called with the whole list after every change, also one the avatar made. */
  onChange(listener: (tasks: OwnTask[]) => void): void;
};
