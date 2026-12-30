import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { BrowserWindow } from "electron";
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
    locale: "en",
    createSource: ({ url }) => (url === "https://a" ? a.source : b.source),
  });

  return { coach, calls, views, performed, settings, a, b, isVisible: () => visible };
}

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

describe("createCoachController", () => {
  test("ignores the buttons of an earlier question", async () => {
    const { coach, calls, views } = setup();
    await coach.askNow(true);
    await coach.askNow(true);

    await coach.answer(views[0]!.id, "done");
    expect(calls).toEqual(["a:open", "a:open"]);

    await coach.answer(views[1]!.id, "done");
    expect(calls.slice(2)).toEqual(["a:complete t1", "a:note t1"]);
  });

  test("takes the open question away while the next one is prepared", async () => {
    const { coach, calls, views, a, isVisible } = setup();
    await coach.askNow(true);
    const release = a.hold();
    const asking = coach.askNow(true);

    expect(isVisible()).toBe(false);
    await coach.answer(views[0]!.id, "done");
    release();
    await asking;
    expect(calls).toEqual(["a:open", "a:open"]);
    expect(isVisible()).toBe(true);
  });

  test("asks nothing new while an answer is being recorded", async () => {
    const { coach, calls, views, a } = setup();
    await coach.askNow(true);
    const release = a.hold();
    const answering = coach.answer(views[0]!.id, "done");
    await coach.askNow(true);
    await coach.answer(views[0]!.id, "later");
    release();
    await answering;

    expect(calls).toEqual(["a:open", "a:complete t1", "a:note t1"]);
    expect(views).toHaveLength(2);
    expect(views[1]!.buttons).toEqual([]);
  });

  test("drops the question and an ask under way when the connection changes", async () => {
    const { coach, calls, views, settings, a, isVisible } = setup();
    await coach.askNow(true);
    settings.coach!.kaneo = { url: "https://b", projectId: "p" };
    coach.reset();
    expect(isVisible()).toBe(false);
    await coach.answer(views[0]!.id, "done");
    expect(calls).toEqual(["a:open"]);

    settings.coach!.kaneo = { url: "https://a", projectId: "p" };
    const release = a.hold();
    const old = coach.askNow(true);
    settings.coach!.kaneo = { url: "https://b", projectId: "p" };
    coach.reset();
    await coach.askNow(true);
    release();
    await old;

    expect(views).toHaveLength(2);
    await coach.answer(views[1]!.id, "done");
    expect(calls.slice(-2)).toEqual(["b:complete t1", "b:note t1"]);
  });

  test("says that only the comment is missing when the task was already moved", async () => {
    const { coach, views, performed, a } = setup();
    a.failing.add("note");
    await coach.askNow(true);
    await coach.answer(views[0]!.id, "done");

    expect(views[1]!.text).toContain("You did it!");
    expect(views[1]!.text).toContain("Only the comment in kaneo is missing.");
    expect(performed.at(-1)).toEqual({ emotion: "happy", gesture: "celebrate" });
  });

  test("says that an answer was not recorded when the task could not be moved", async () => {
    const { coach, calls, views, a } = setup();
    a.failing.add("complete");
    await coach.askNow(true);
    await coach.answer(views[0]!.id, "done");

    expect(views[1]!.text).toContain("couldn't record");
    expect(calls).not.toContain("a:note t1");
  });

  test("neither puts a task off nor says so when that cannot be saved", async () => {
    const { coach, calls, views, settings } = setup(() => {
      throw new Error("disk full");
    });
    await coach.askNow(true);
    await coach.answer(views[0]!.id, "later");

    expect(views[1]!.text).toContain("couldn't record");
    expect(calls).toEqual(["a:open"]);
    expect(settings.coach!.snoozes).toBeUndefined();
  });
});
