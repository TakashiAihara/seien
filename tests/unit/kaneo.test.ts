import { describe, expect, test } from "bun:test";
import { createKaneoSource, KaneoError, kaneoApiRoot } from "../../src/main/kaneo";

type Call = { url: string; init: RequestInit | undefined };

function fakeFetch(pages: unknown[], calls: Call[], status = 200) {
  let page = 0;

  return async (url: string, init?: RequestInit) => {
    calls.push({ url, init });

    if (init?.method === undefined) {
      const body = pages[Math.min(page++, pages.length - 1)];
      return new Response(JSON.stringify(body), { status });
    }

    return new Response("{}", { status });
  };
}

function board(columns: unknown[], totalPages = 1) {
  return { data: { columns }, pagination: { totalPages } };
}

describe("kaneoApiRoot", () => {
  test("adds /api to the address the user typed", () => {
    expect(kaneoApiRoot("https://kaneo.example.com")).toBe("https://kaneo.example.com/api");
    expect(kaneoApiRoot("https://kaneo.example.com/")).toBe("https://kaneo.example.com/api");
    expect(kaneoApiRoot(" https://kaneo.example.com/api/ ")).toBe("https://kaneo.example.com/api");
  });

  test("refuses addresses that are not http(s)", () => {
    expect(() => kaneoApiRoot("ftp://kaneo.example.com")).toThrow(KaneoError);
    expect(() => kaneoApiRoot("not a url")).toThrow();
  });
});

describe("createKaneoSource", () => {
  test("reads the open tasks of every page and leaves the finished column out", async () => {
    const calls: Call[] = [];
    const source = createKaneoSource({
      url: "https://kaneo.example.com",
      projectId: "p 1",
      apiKey: "secret",
      fetch: fakeFetch(
        [
          board(
            [
              {
                slug: "to-do",
                isFinal: false,
                tasks: [{ id: "a", title: "A", priority: "high", dueDate: "2026-12-24T00:00:00Z" }],
              },
              { slug: "done", isFinal: true, tasks: [{ id: "z", title: "Z", priority: "low" }] },
            ],
            2,
          ),
          board(
            [
              {
                slug: "to-do",
                isFinal: false,
                tasks: [{ id: "b", title: "B", priority: "no-priority" }],
              },
              { slug: "done", isFinal: true, tasks: [] },
            ],
            2,
          ),
        ],
        calls,
      ),
    });

    const tasks = await source.openTasks();

    expect(tasks.map((t) => [t.id, t.priority, t.dueDate, t.order])).toEqual([
      ["a", "high", "2026-12-24T00:00:00Z", 0],
      ["b", "none", null, 1],
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      "https://kaneo.example.com/api/task/tasks/p%201?limit=100&page=1",
      "https://kaneo.example.com/api/task/tasks/p%201?limit=100&page=2",
    ]);
    expect((calls[0]!.init!.headers as Record<string, string>)["x-api-key"]).toBe("secret");
    expect(calls[0]!.init!.redirect).toBe("error");
  });

  test("moves a finished task to the first final column and leaves a note", async () => {
    const calls: Call[] = [];
    const source = createKaneoSource({
      url: "https://kaneo.example.com/api",
      projectId: "p1",
      apiKey: "secret",
      fetch: fakeFetch(
        [
          board([
            { slug: "to-do", isFinal: false, tasks: [] },
            { slug: "archived-done", isFinal: true, position: 5, tasks: [] },
            { slug: "done", isFinal: true, position: 3, tasks: [] },
          ]),
        ],
        calls,
      ),
    });
    const task = {
      id: "t1",
      title: "T",
      description: null,
      priority: "none" as const,
      dueDate: null,
      order: 0,
    };

    await source.complete(task);
    await source.note(task, "seien: done");

    const writes = calls.filter((c) => c.init?.method !== undefined);
    expect(writes.map((c) => [c.init!.method, c.url, c.init!.body])).toEqual([
      ["PUT", "https://kaneo.example.com/api/task/status/t1", JSON.stringify({ status: "done" })],
      [
        "POST",
        "https://kaneo.example.com/api/comment/t1",
        JSON.stringify({ content: "seien: done" }),
      ],
    ]);
  });

  test("fails when kaneo answers with an error or a project has no final column", async () => {
    const failing = createKaneoSource({
      url: "https://kaneo.example.com",
      projectId: "p1",
      apiKey: "secret",
      fetch: fakeFetch([{}], [], 401),
    });
    expect(failing.openTasks()).rejects.toThrow("kaneo answered 401");

    const noFinal = createKaneoSource({
      url: "https://kaneo.example.com",
      projectId: "p1",
      apiKey: "secret",
      fetch: fakeFetch([board([{ slug: "to-do", isFinal: false, tasks: [] }])], []),
    });
    const task = {
      id: "t1",
      title: "T",
      description: null,
      priority: "none" as const,
      dueDate: null,
      order: 0,
    };
    expect(noFinal.complete(task)).rejects.toThrow("no column for finished tasks");
  });

  test("skips tasks without an id or title", async () => {
    const source = createKaneoSource({
      url: "https://kaneo.example.com",
      projectId: "p1",
      apiKey: "secret",
      fetch: fakeFetch(
        [
          board([
            {
              slug: "to-do",
              isFinal: false,
              tasks: [{ id: "a" }, { title: "x" }, { id: "b", title: "B" }],
            },
          ]),
        ],
        [],
      ),
    });
    expect((await source.openTasks()).map((t) => t.id)).toEqual(["b"]);
  });
});
