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

/** A place seien can read tasks from and record answers in. seien only reads, asks and records. */
export type TaskSource = {
  /** Tasks that are not finished yet. */
  openTasks(): Promise<CoachTask[]>;
  /** Marks the task finished. */
  complete(task: CoachTask): Promise<void>;
  /** Leaves a note on the task. */
  note(task: CoachTask, text: string): Promise<void>;
};

/**
 * Several places as one. The answer to a task goes back to the place it came from. A place that
 * cannot be read does not hide the tasks of the others: `failed` is told, and only when there is
 * nothing at all to show does reading fail.
 */
export function combineSources(
  sources: readonly TaskSource[],
  failed: (error: unknown) => void,
): TaskSource {
  const origin = new Map<string, TaskSource>();

  function originOf(task: CoachTask): TaskSource {
    const source = origin.get(task.id);

    if (!source) {
      throw new Error("The task came from none of these places");
    }

    return source;
  }

  return {
    async openTasks() {
      const results = await Promise.allSettled(sources.map((source) => source.openTasks()));
      const tasks: CoachTask[] = [];
      const errors: unknown[] = [];

      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") {
          errors.push(result.reason);
          continue;
        }

        for (const task of result.value) {
          if (!origin.has(task.id) || origin.get(task.id) === sources[index]) {
            origin.set(task.id, sources[index]!);
            tasks.push({ ...task, order: tasks.length });
          }
        }
      }

      if (errors.length > 0 && tasks.length === 0) {
        throw errors[0];
      }

      errors.forEach(failed);

      return tasks;
    },

    complete: async (task) => originOf(task).complete(task),
    note: async (task, text) => originOf(task).note(task, text),
  };
}
