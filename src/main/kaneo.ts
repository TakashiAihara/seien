import type { CoachTask, TaskSource } from "./tasks";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

type BoardTask = {
  id?: unknown;
  title?: unknown;
  description?: unknown;
  priority?: unknown;
  dueDate?: unknown;
};

type BoardColumn = { slug?: unknown; isFinal?: unknown; position?: unknown; tasks?: unknown };

type Board = {
  data?: { columns?: unknown };
  pagination?: { totalPages?: unknown };
};

const priorities = new Map<string, CoachTask["priority"]>([
  ["urgent", "urgent"],
  ["high", "high"],
  ["medium", "medium"],
  ["low", "low"],
]);

export class KaneoError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "KaneoError";
  }
}

/** The API root: the address the user typed, with /api added when it is missing. */
export function kaneoApiRoot(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  const parsed = new URL(trimmed);

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new KaneoError("The kaneo address must start with https:// or http://");
  }

  return trimmed.endsWith("/api") ? trimmed : `${trimmed}/api`;
}

function toTask(task: BoardTask, order: number): CoachTask | undefined {
  if (typeof task.id !== "string" || typeof task.title !== "string") {
    return undefined;
  }

  return {
    id: task.id,
    title: task.title,
    description: typeof task.description === "string" ? task.description : null,
    priority: (typeof task.priority === "string" && priorities.get(task.priority)) || "none",
    dueDate: typeof task.dueDate === "string" ? task.dueDate : null,
    order,
  };
}

export function createKaneoSource(options: {
  url: string;
  projectId: string;
  apiKey: string;
  fetch?: Fetch;
}): TaskSource {
  const root = kaneoApiRoot(options.url);
  const send = options.fetch ?? fetch;

  async function call(path: string, init: RequestInit = {}): Promise<unknown> {
    const response = await send(`${root}${path}`, {
      ...init,
      headers: { "content-type": "application/json", "x-api-key": options.apiKey },
      // A key must not follow a redirect to another host.
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      throw new KaneoError(`kaneo answered ${response.status}`, response.status);
    }

    return response.json();
  }

  async function columns(): Promise<BoardColumn[]> {
    const all: BoardColumn[] = [];

    for (let page = 1; ; page++) {
      const board = (await call(
        `/task/tasks/${encodeURIComponent(options.projectId)}?limit=100&page=${page}`,
      )) as Board;
      const pageColumns = board.data?.columns;

      if (!Array.isArray(pageColumns)) {
        throw new KaneoError("kaneo sent a board without columns");
      }

      all.push(...(pageColumns as BoardColumn[]));
      const totalPages = board.pagination?.totalPages;

      if (typeof totalPages !== "number" || page >= totalPages) {
        return all;
      }
    }
  }

  async function finalStatus(): Promise<string> {
    const finals = (await columns())
      .filter((column) => column.isFinal === true && typeof column.slug === "string")
      .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
    const slug = finals[0]?.slug;

    if (typeof slug !== "string") {
      throw new KaneoError("The kaneo project has no column for finished tasks");
    }

    return slug;
  }

  return {
    async openTasks() {
      const tasks: CoachTask[] = [];
      const seen = new Set<string>();

      for (const column of await columns()) {
        if (column.isFinal === true || !Array.isArray(column.tasks)) {
          continue;
        }

        for (const raw of column.tasks as BoardTask[]) {
          const task = toTask(raw, tasks.length);

          if (task && !seen.has(task.id)) {
            seen.add(task.id);
            tasks.push(task);
          }
        }
      }

      return tasks;
    },

    async complete(task) {
      const status = await finalStatus();
      await call(`/task/status/${encodeURIComponent(task.id)}`, {
        method: "PUT",
        body: JSON.stringify({ status }),
      });
    },

    async note(task, text) {
      await call(`/comment/${encodeURIComponent(task.id)}`, {
        method: "POST",
        body: JSON.stringify({ content: text }),
      });
    },
  };
}
