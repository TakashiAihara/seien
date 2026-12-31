import { expect, test } from "bun:test";
import { createToolTasks, readReport } from "../../src/main/tool-tasks";

const minute = 60_000;

/** A model that answers every request with one call of the report. */
function setup() {
  let now = 0;
  let requests = 0;
  let tasks: unknown[] | "down" = [{ ref: "1", title: "one" }];
  const place = { is: "somewhere" };
  const all = createToolTasks({ place: () => place.is, now: () => now });
  const tool = { id: "a__read", description: "", inputSchema: {} };
  const hands = async () => ({ tools: [tool], use: async () => ({ text: "", failed: false }) });
  const open = (reading: "never" | "when old" | "for the user") =>
    all
      .source({
        reading,
        model: {
          model: "m",
          apiKey: "k",
          fetch: async () => {
            requests += 1;

            return tasks === "down"
              ? new Response("{}", { status: 400 })
              : Response.json({
                  id: "m",
                  type: "message",
                  role: "assistant",
                  content: [{ type: "tool_use", id: "c", name: "report_tasks", input: { tasks } }],
                  stop_reason: "tool_use",
                });
          },
        },
        readers: hands,
        writers: hands,
      })
      .openTasks();

  return {
    all,
    place,
    open,
    pass: (minutes: number) => (now += minutes * minute),
    answer: (next: typeof tasks) => (tasks = next),
    requests: () => requests,
  };
}

test("reads again once an hour, or sooner when the user asks", async () => {
  const { all, open, pass, requests } = setup();
  expect(await open("never")).toEqual([]);
  expect(requests()).toBe(0);

  const [both] = await Promise.all([open("when old"), open("for the user")]);
  expect(both).toMatchObject([{ title: "one" }]);
  expect(requests()).toBe(1);

  pass(6);
  await open("when old");
  expect(requests()).toBe(1);
  await open("for the user");
  expect(requests()).toBe(2);

  pass(60);
  await open("when old");
  expect(requests()).toBe(3);
  expect(all.status()).toContain("1 open tasks");
});

test("keeps what it knew when reading fails, and does not try again every minute", async () => {
  const { all, open, pass, answer, requests } = setup();
  answer("down");
  await expect(open("when old")).rejects.toThrow();
  await Bun.sleep(1);
  pass(1);
  await expect(open("when old")).rejects.toThrow();
  await Bun.sleep(1);
  expect(requests()).toBe(1);
  expect(all.status()).toContain("Could not read the tasks");

  answer([{ ref: "1", title: "one" }]);
  expect(await open("for the user")).toHaveLength(1);
  pass(61);
  answer("down");
  expect(await open("when old")).toHaveLength(1);

  all.forget();
  expect(await open("never")).toEqual([]);
});

test("reads only what is usable from the report", () => {
  expect(readReport({})).toBeUndefined();
  const tasks = readReport({
    tasks: [
      { ref: " a ", title: " x\ny ", priority: "huge", due_date: "soon", description: " " },
      { ref: "b", title: "z", priority: "low", due_date: "2027-01-02", description: "d" },
      { ref: "c" },
      null,
    ],
  })!;
  expect(tasks).toMatchObject([
    { ref: "a", title: "x y", priority: "none", dueDate: null, description: null, order: 0 },
    { ref: "b", title: "z", priority: "low", dueDate: "2027-01-02", description: "d", order: 1 },
  ]);
  expect(readReport({ tasks: [{ ref: "a", title: "renamed" }] })![0]!.id).toBe(tasks[0]!.id);
});
