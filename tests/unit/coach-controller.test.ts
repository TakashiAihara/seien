import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { BrowserWindow } from "electron";
import { createActivityLog } from "../../src/main/activity-log";
import type { Bubble } from "../../src/main/bubble";
import { createCoachController } from "../../src/main/coach-controller";
import type { Settings } from "../../src/main/settings";
import type { CoachTask, TaskSource } from "../../src/main/tasks";
import type { BubbleView } from "../../src/shared/bubble-api";

function task(id: string): CoachTask {
  return { id, title: id, description: null, priority: "none", dueDate: null, order: 0 };
}

/** A source whose calls are recorded and can be held back or made to fail. */
function fakeSource(name: string, tasks: CoachTask[], calls: string[]) {
  let held: Promise<void> | undefined;
  const failing = new Set<string>();

  async function call(what: string): Promise<void> {
    calls.push(`${name}:${what}`);
    await held;

    if (failing.has(what.split(" ")[0]!)) {
      throw new Error("down");
    }
  }

  const source: TaskSource = {
    async openTasks() {
      await call("open");
      return tasks;
    },
    complete: (t) => call(`complete ${t.id}`),
    note: (t) => call(`note ${t.id}`),
  };

  return {
    source,
    failing,
    hold(): () => void {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = promise;

      return () => {
        held = undefined;
        resolve();
      };
    },
  };
}

function setup(persist: () => void = () => {}) {
  const calls: string[] = [];
  const views: BubbleView[] = [];
  const performed: unknown[] = [];
  const logged: Record<string, unknown>[] = [];
  let visible = false;
  const bubble: Bubble = {
    show(view) {
      views.push(view);
      visible = true;
    },
    hide() {
      visible = false;
    },
    isVisible: () => visible,
    isDestroyed: () => false,
    follow() {},
  };
  const a = fakeSource("a", [task("t1"), task("t2")], calls);
  const b = fakeSource("b", [task("t1")], calls);
  const settings: Settings = { coach: { kaneo: { url: "https://a", projectId: "p" } } };
  const avatar = {
    isDestroyed: () => false,
    webContents: { send: (_channel: string, value: unknown) => performed.push(value) },
  };
  const coach = createCoachController({
    avatar: avatar as unknown as BrowserWindow,
    bubble: () => bubble,
    bubbleVisible: () => visible,
    settings,
    secrets: () => ({ kaneo: "k" }),
    persist,
    log: createActivityLog({
      sink: (line) => logged.push(JSON.parse(line)),
      secrets: () => ["k-secret"],
    }),
    locale: "en",
    createSource: ({ url }) => (url === "https://a" ? a.source : b.source),
  });

  /** The types recorded for each question, in order. */
  const episodes = () =>
    [...new Set(logged.map((entry) => entry.episode))].map((id) =>
      logged.filter((entry) => entry.episode === id).map((entry) => entry.type),
    );

  return {
    coach,
    calls,
    views,
    performed,
    logged,
    episodes,
    settings,
    a,
    b,
    isVisible: () => visible,
  };
}

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

describe("createCoachController", () => {
  test("ignores the buttons of an earlier question", async () => {
    const { coach, calls, views } = setup();
    await coach.askNow("tray");
    await coach.askNow("tray");

    await coach.answer(views[0]!.id, "done");
    expect(calls).toEqual(["a:open", "a:open"]);

    await coach.answer(views[1]!.id, "done");
    expect(calls.slice(2)).toEqual(["a:complete t1", "a:note t1"]);
  });

  test("takes the open question away while the next one is prepared", async () => {
    const { coach, calls, views, a, isVisible } = setup();
    await coach.askNow("tray");
    const release = a.hold();
    const asking = coach.askNow("tray");

    expect(isVisible()).toBe(false);
    await coach.answer(views[0]!.id, "done");
    release();
    await asking;
    expect(calls).toEqual(["a:open", "a:open"]);
    expect(isVisible()).toBe(true);
  });

  test("asks nothing new while an answer is being recorded", async () => {
    const { coach, calls, views, a } = setup();
    await coach.askNow("tray");
    const release = a.hold();
    const answering = coach.answer(views[0]!.id, "done");
    await coach.askNow("tray");
    await coach.answer(views[0]!.id, "later");
    release();
    await answering;

    expect(calls).toEqual(["a:open", "a:complete t1", "a:note t1"]);
    expect(views).toHaveLength(2);
    expect(views[1]!.buttons).toEqual([]);
  });

  test("drops the question and an ask under way when the connection changes", async () => {
    const { coach, calls, views, settings, a, isVisible } = setup();
    await coach.askNow("tray");
    settings.coach!.kaneo = { url: "https://b", projectId: "p" };
    coach.reset();
    expect(isVisible()).toBe(false);
    await coach.answer(views[0]!.id, "done");
    expect(calls).toEqual(["a:open"]);

    settings.coach!.kaneo = { url: "https://a", projectId: "p" };
    const release = a.hold();
    const old = coach.askNow("tray");
    settings.coach!.kaneo = { url: "https://b", projectId: "p" };
    coach.reset();
    await coach.askNow("tray");
    release();
    await old;

    expect(views).toHaveLength(2);
    await coach.answer(views[1]!.id, "done");
    expect(calls.slice(-2)).toEqual(["b:complete t1", "b:note t1"]);
  });

  test("says that only the comment is missing when the task was already moved", async () => {
    const { coach, views, performed, a } = setup();
    a.failing.add("note");
    await coach.askNow("tray");
    await coach.answer(views[0]!.id, "done");

    expect(views[1]!.text).toContain("You did it!");
    expect(views[1]!.text).toContain("Only the comment in kaneo is missing.");
    expect(performed.at(-1)).toEqual({ emotion: "happy", gesture: "celebrate" });
  });

  test("says that an answer was not recorded when the task could not be moved", async () => {
    const { coach, calls, views, a } = setup();
    a.failing.add("complete");
    await coach.askNow("tray");
    await coach.answer(views[0]!.id, "done");

    expect(views[1]!.text).toContain("couldn't record");
    expect(calls).not.toContain("a:note t1");
  });

  test("neither puts a task off nor says so when that cannot be saved", async () => {
    const { coach, calls, views, settings } = setup(() => {
      throw new Error("disk full");
    });
    await coach.askNow("tray");
    await coach.answer(views[0]!.id, "later");

    expect(views[1]!.text).toContain("couldn't record");
    expect(calls).toEqual(["a:open"]);
    expect(settings.coach!.snoozes).toBeUndefined();
  });

  test("records a question from what set it off to how the answer ended", async () => {
    const { coach, views, logged, episodes } = setup();
    await coach.askNow("tray");
    await coach.answer(views[0]!.id, "done");

    expect(episodes()).toEqual([
      [
        "ask",
        "picked",
        "default-line",
        "said",
        "default-motion",
        "performed",
        "answered",
        "said",
        "default-motion",
        "performed",
      ],
    ]);
    expect(logged[0]).toMatchObject({ trigger: "tray" });
    expect(logged[1]).toMatchObject({
      task: { id: "t1" },
      from: [{ id: "t1" }, { id: "t2" }],
    });
    expect(logged[3]).toMatchObject({ text: views[0]!.text, buttons: ["Done", "Later"] });
    expect(logged[6]).toMatchObject({ answer: "done", task: "t1" });
    expect(logged[9]).toMatchObject({ emotion: "happy", gesture: "celebrate" });
  });

  test("records why a task was skipped, a question withdrawn, and what failed", async () => {
    const { coach, views, logged, episodes, a } = setup();
    await coach.askNow("tray");
    await coach.answer(views[0]!.id, "later");
    await coach.askNow("tray");
    a.failing.add("open");
    await coach.askNow("tray");
    coach.reset();

    const second = logged.filter((entry) => entry.type === "picked")[1]!;
    expect(second).toMatchObject({ task: { id: "t2" } });
    expect((second.from as { putOffUntil?: string }[])[0]!.putOffUntil).toBeString();
    expect(episodes()[1]!.at(-1)).toBe("withdrawn");
    expect(logged.find((entry) => entry.type === "failed")).toMatchObject({
      what: "read the tasks",
      error: { name: "Error", message: "down" },
    });
  });

  test("records that a new connection interrupted an ask", async () => {
    const { coach, episodes, a } = setup();
    const release = a.hold();
    const asking = coach.askNow("tray");
    coach.reset();
    release();
    await asking;

    expect(episodes()).toEqual([["ask", "interrupted"]]);
  });
});
