/** A task as seien needs it, whatever tool it came from. */
export type CoachTask = {
  id: string;
  title: string;
  description: string | null;
  priority: "urgent" | "high" | "medium" | "low" | "none";
  dueDate: string | null;
  /** Lower comes first among tasks of the same priority and due date. */
  order: number;
};

/** A tool seien can read tasks from and record answers in. seien only reads, asks and records. */
export type TaskSource = {
  /** Tasks that are not finished yet. */
  openTasks(): Promise<CoachTask[]>;
  /** Marks the task finished. */
  complete(task: CoachTask): Promise<void>;
  /** Leaves a note on the task. */
  note(task: CoachTask, text: string): Promise<void>;
};
