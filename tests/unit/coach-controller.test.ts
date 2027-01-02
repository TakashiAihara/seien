import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { createActivityLog } from "../../src/main/activity-log";
import type { Appointment } from "../../src/main/appointments";
import type { Bubble } from "../../src/main/bubble";
import { createCoachController, type Quiet } from "../../src/main/coach-controller";
import { createDeeds, createDiary } from "../../src/main/diary";
import type { Foreground } from "../../src/main/foreground";
import type { HistoryEntry, HistoryKind } from "../../src/main/history";
import type { ReactionEntry, TalkEntry } from "../../src/main/material";
import { createMemory, notesIn } from "../../src/main/memory";
import type { Look } from "../../src/main/look";
import type { Mail, Notice } from "../../src/main/mail";
import type { Presence } from "../../src/main/presence";
import type { Secrets } from "../../src/main/secrets";
import type { Settings } from "../../src/main/settings";
import type { Permissions } from "../../src/main/extension-store";
import type { McpTool } from "../../src/main/mcp";
import { createTalks } from "../../src/main/talks";
import { createTaskList } from "../../src/main/task-list";
import type { CoachTask, TaskSource } from "../../src/main/tasks";
import type { UsableSkill } from "../../src/main/plugin-host";
import { createToolTasks } from "../../src/main/tool-tasks";
import type { BubbleAction, BubbleView } from "../../src/shared/bubble-api";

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

const newTask = (title: string, dueDate: string | null = null) => ({
  kind: "add" as const,
  task: { title, dueDate, priority: "none" as const },
});

/** Lets the minutes pass on the fake clock, and what they set off finish. */
async function pass(minutes: number): Promise<void> {
  for (let minute = 0; minute < minutes; minute += 1) {
    jest.advanceTimersByTime(60_000);

    for (let turn = 0; turn < 50; turn += 1) {
      await Promise.resolve();
    }
  }
}

function setup(persist: () => void = () => {}, keys: Secrets = { kaneo: "k" }) {
  const calls: string[] = [];
  const views: BubbleView[] = [];
  const performed: unknown[] = [];
  const logged: Record<string, unknown>[] = [];
  let visible = false;
  let focused = 0;
  const bubble: Bubble = {
    show(view) {
      views.push(view);
      visible = true;
    },
    hide() {
      visible = false;
    },
    focus() {
      focused += 1;
    },
    isVisible: () => visible,
    isDestroyed: () => false,
    follow() {},
    setMood() {},
  };
  const a = fakeSource("a", [task("t1"), task("t2")], calls);
  const b = fakeSource("b", [task("t1")], calls);
  const settings: Settings = {
    // Off, so that the tests do not depend on the time of day.
    coach: { kaneo: { url: "https://a", projectId: "p" }, diary: false, picks: false },
  };
  const avatar = {
    isDestroyed: () => false,
    webContents: { send: (_channel: string, value: unknown) => performed.push(value) },
  };
  const memory = createMemory(mkdtempSync(join(tmpdir(), "seien-memory-")));
  const talks = createTalks(mkdtempSync(join(tmpdir(), "seien-talks-")));
  const material = { talks: [] as TalkEntry[], reactions: [] as ReactionEntry[] };
  const own = createTaskList(join(mkdtempSync(join(tmpdir(), "seien-tasks-")), "tasks.json"));
  const place = { is: "" };
  const diaryFolder = mkdtempSync(join(tmpdir(), "seien-diary-"));
  const opened: string[] = [];
  const tools: McpTool[] = [];
  const skills: UsableSkill[] = [];
  const ways: UsableSkill[] = [];
  const permissions: Permissions = {};
  const history: HistoryEntry[] = [];
  const presence: Presence = { away: false, idleSeconds: 3, presentMinutes: 5 };
  const seen: Look[] = [];
  const front: Foreground = { app: "Editor", fullScreen: false };
  const calendar: {
    near?: "on" | "soon";
    minutesToNext?: number;
    today?: Appointment[];
    soon?: Appointment[];
  } = {};
  const mailbox: { next?: Notice | undefined; did: string[]; stops: () => Promise<boolean> } = {
    did: [],
    stops: async () => true,
  };
  const quiet: Quiet[] = [];
  const coach = createCoachController({
    avatar: avatar as unknown as BrowserWindow,
    bubble: () => bubble,
    bubbleVisible: () => visible,
    settings,
    secrets: () => keys,
    persist,
    memory,
    material: {
      heard: (entry) => void material.talks.push(entry),
      reacted: (entry) => void material.reactions.push(entry),
    },
    talks,
    tasks: own,
    toolbox: {
      tools: async () => tools,
      call: async (tool, input) => {
        calls.push(`${tool.name} ${JSON.stringify(input)}`);
        return { text: "tool says hi", failed: false };
      },
    },
    toolTasks: createToolTasks({ place: () => place.is }),
    skills: () => skills,
    ways: () => ways,
    permissions: {
      taskPlace: () => place.is,
      permissions: () => permissions,
      setFree: (server, tool, free) => void ((permissions[server] ??= {})[tool] = free),
    },
    history: {
      entries: () => history,
      add: (kind: HistoryKind) => void history.push({ at: new Date().toISOString(), kind }),
      clear: () => void history.splice(0),
    },
    diary: createDiary({ directory: () => diaryFolder, locale: "en" }),
    deeds: createDeeds(join(diaryFolder, "deeds.json")),
    openFile: (file) => void opened.push(file),
    presence: () => presence,
    foreground: async () => front,
    agenda: {
      connected: () => true,
      near: () => calendar.near,
      minutesToNext: () => calendar.minutesToNext,
      today: () => calendar.today,
      soon: () => (calendar.soon ?? []).filter(({ start }) => start.getTime() > Date.now()),
    },
    mail: {
      connected: () => true,
      next: (_now, how) =>
        mailbox.next?.kind === "digest" && !how?.atBreak ? undefined : mailbox.next,
      unwanted: ({ key }) => void mailbox.did.push(`unwanted ${key}`),
      answerFor: ({ key }, needed) =>
        void mailbox.did.push(`${needed ? "needed" : "unneeded"} ${key}`),
      isKnown: ({ from }) => from.address === "hanako@example.com",
      openList: () => void mailbox.did.push("list"),
      told({ key }) {
        mailbox.did.push(`told ${key}`);
        mailbox.next = undefined;
      },
      later: ({ key }) => void mailbox.did.push(`later ${key}`),
      settle: ({ key }) => void mailbox.did.push(`settle ${key}`),
      open: ({ link }) => void mailbox.did.push(`open ${link}`),
      openPage: (address) => void mailbox.did.push(`page ${address}`),
      unsubscribe(address) {
        mailbox.did.push(`stop ${address}`);
        return mailbox.stops();
      },
    },
    look: async () => seen.at(-1),
    onQuiet: (state) => void quiet.push(state),
    guide: new Map([["Settings", "The fields"]]),
    version: "1.2.3",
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
    quiet,
    performed,
    logged,
    episodes,
    settings,
    own,
    diaryFolder,
    opened,
    tools,
    skills,
    ways,
    place,
    permissions,
    memory,
    material,
    talks,
    history,
    presence,
    front,
    calendar,
    mailbox,
    seen,
    a,
    b,
    isVisible: () => visible,
    focused: () => focused,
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

    expect(views[1]!.text).toStartWith('You did it! "t1" is done. That\'s great!');
    expect(views[1]!.text).toContain("Only the comment in kaneo is missing.");
    expect(performed.at(-1)).toEqual({
      emotion: "happy",
      gesture: "celebrate",
      stance: "any",
      quiet: false,
    });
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
    expect(logged[3]).toMatchObject({
      text: views[0]!.text,
      buttons: ["Start", "Done", "Too much", "Later"],
    });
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

describe("talking", () => {
  type Sent = {
    system: string;
    messages: { role: string; content: unknown }[];
    tools?: { name: string }[];
    tool_choice?: { type: string };
    betas?: unknown;
  } & Record<string, unknown>;
  let headers: Headers[];
  let sent: Sent[];
  let answer: () => Response | Promise<Response>;
  let server: ReturnType<typeof Bun.serve>;

  function claudeSays(text: string): Response {
    return Response.json({
      id: "m",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  }

  /** An answer in which Claude only changes its memory. */
  function claudeCalls(...calls: [name: string, fact: unknown][]): Response {
    return Response.json({
      id: "m",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: calls.map(([name, fact], index) => ({
        type: "tool_use",
        id: `call${index}`,
        name,
        input: typeof fact === "object" ? fact : { fact },
      })),
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  }

  beforeEach(() => {
    sent = [];
    headers = [];
    answer = () => claudeSays(`answer ${sent.length}`);
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        headers.push(request.headers);
        sent.push((await request.json()) as Sent);
        return answer();
      },
    });
    process.env.ANTHROPIC_BASE_URL = String(server.url);
  });

  afterEach(async () => {
    delete process.env.ANTHROPIC_BASE_URL;
    await server.stop(true);
  });

  test("works without kaneo and remembers what was said", async () => {
    const { coach, calls, views, performed, episodes } = setup(undefined, { llm: "c" });
    coach.openTalk();
    expect(views[0]).toMatchObject({ text: "Hi! What's up?", input: { send: "Send" } });

    await coach.talk(views[0]!.id, "hello");
    expect(views[1]).toMatchObject({ text: "…" });
    expect(views[1]!.input).toBeUndefined();
    expect(views[2]).toMatchObject({ text: "answer 1", input: { send: "Send" } });
    expect(performed).toEqual([{ emotion: "happy", gesture: "nod", stance: "any", quiet: false }]);

    await coach.talk(views[2]!.id, "and then?");
    expect(sent[1]!.messages).toEqual([
      { role: "user", content: "hello" },
      { role: "assistant", content: "answer 1" },
      { role: "user", content: "and then?" },
    ]);
    expect(sent[1]!.system).toContain('"openTasks":[]');
    expect(calls).toEqual([]);
    expect(episodes()[1]).toEqual(["heard", "exchange", "said", "default-motion", "performed"]);
  });

  test("remembers and forgets what Claude asks for, and says so only once", async () => {
    const { coach, views, memory, episodes } = setup(undefined, { llm: "c" });
    memory.write("user", "- Likes tea.");
    answer = () =>
      sent.length === 1
        ? claudeCalls(
            ["remember", " Likes\ncoffee. "],
            ["forget", "Likes tea."],
            ["forget", "Likes milk."],
            ["remember", 5],
          )
        : claudeSays("Coffee it is!");
    coach.openTalk();
    await coach.talk(views[0]!.id, "I drink coffee now");

    expect(notesIn(memory.texts().user)).toEqual(["Likes coffee."]);
    expect(views.map((view) => view.text)).toEqual(["Hi! What's up?", "…", "Coffee it is!"]);
    expect(sent[0]!.system).toContain('"yourMemory":{"user":"- Likes tea.","self":""}');
    expect(sent[0]!.tools!.map((tool) => tool.name)).toEqual([
      "show_help",
      "remember",
      "forget",
      "add_task",
      "change_task",
      "finish_task",
      "choose_today",
      "read_guide",
    ]);
    expect(sent[1]!.messages.slice(1)).toMatchObject([
      { role: "assistant", content: [{ type: "tool_use" }, {}, {}, {}] },
      {
        role: "user",
        content: [
          { tool_use_id: "call0", content: "Remembered." },
          { tool_use_id: "call1", content: "Forgotten." },
          { tool_use_id: "call2", is_error: true },
          { tool_use_id: "call3", is_error: true },
        ],
      },
    ]);
    expect(episodes()[1]).toEqual([
      "heard",
      "exchange",
      "exchange",
      "memory-changed",
      "said",
      "default-motion",
      "performed",
    ]);
  });

  test("knows why it says nothing when the user asks how it works", async () => {
    const { coach, views } = setup(undefined, { llm: "sk-secret" });
    answer = () =>
      sent.length === 1
        ? claudeCalls(["read_guide", { topic: "Settings" }], ["read_guide", { topic: "Cooking" }])
        : claudeSays("You told me to rest.");
    coach.pause("hour");
    coach.openTalk();
    await coach.talk(views.at(-1)!.id, "Why so quiet?");

    const [read, unknown] = sent[1]!.messages.at(-1)!.content as unknown as {
      content: string;
      is_error: boolean;
    }[];
    expect(read!.content).toStartWith("The fields\n");
    expect(read!.content).toContain('"app":"seien 1.2.3"');
    expect(read!.content).toContain("it was told to be quiet until");
    expect(read!.content).not.toContain("sk-secret");
    expect(unknown).toMatchObject({
      content: "There is no such topic. These are: Settings",
      is_error: true,
    });
  });

  test("tells Claude to answer when it does nothing but remember", async () => {
    const { coach, views } = setup(undefined, { llm: "c" });
    answer = () =>
      sent.at(-1)!.tool_choice!.type === "auto"
        ? claudeCalls(["remember", `Fact ${sent.length}.`])
        : claudeSays("Done.");
    coach.openTalk();
    await coach.talk(views[0]!.id, "hi");

    expect(sent).toHaveLength(4);
    expect(views.at(-1)!.text).toBe("Done.");
  });

  test("changes nothing when the user closed the bubble before the answer", async () => {
    const { coach, views, memory } = setup(undefined, { llm: "c" });
    const { promise, resolve } = Promise.withResolvers<void>();
    answer = async () => {
      await promise;
      return sent.length === 1 ? claudeCalls(["remember", "Likes tea."]) : claudeSays("Noted.");
    };
    coach.openTalk();
    const talk = coach.talk(views[0]!.id, "I like tea");
    await coach.answer(views[1]!.id, "close");
    resolve();
    await talk;

    expect(memory.texts()).toEqual({ user: "", self: "", days: "" });
  });

  test("neither sends nor changes the memory while it is off", async () => {
    const { coach, views, memory, settings } = setup(undefined, { kaneo: "k", llm: "c" });
    memory.write("user", "- Likes tea.");
    settings.coach!.remembers = false;
    await coach.askNow("tray");
    coach.openTalk();
    await coach.talk(views.at(-1)!.id, "hi");

    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain("Likes tea.");
    expect(sent[1]!.tools!.map((tool) => tool.name)).not.toContain("remember");

    settings.coach!.remembers = true;
    await coach.askNow("tray");
    expect(JSON.stringify(sent[2]!.messages)).toContain("Likes tea.");
  });

  test("collects what the memory grows from, without other people's words", async () => {
    const { coach, views, own, material, settings } = setup(undefined, { kaneo: "k", llm: "c" });
    await coach.askNow("tray");
    await coach.answer(views.at(-1)!.id, "later");
    expect(material.reactions).toEqual([
      { at: expect.any(String), asked: "task", answer: "later", minutesUntilAnswer: 0 },
    ]);

    delete settings.coach!.kaneo;
    own.change([newTask("Taxes")]);
    await coach.askNow("tray");
    const line = views.at(-1)!.text;
    await coach.answer(views.at(-1)!.id, "smaller");
    const step = views.at(-1)!.text;
    await coach.answer(views.at(-1)!.id, "smaller");
    await coach.answer(views.at(-1)!.id, "step-done");
    await coach.answer(views.at(-1)!.id, "done");
    expect(material.reactions.slice(1)).toMatchObject([
      { asked: "task", answer: "smaller", task: "Taxes", line },
      { asked: "step", answer: "too-much", task: "Taxes", line: step },
      { asked: "step", answer: "step-done", task: "Taxes" },
      { asked: "step", answer: "done", task: "Taxes" },
    ]);

    coach.openTalk();
    await coach.talk(views.at(-1)!.id, "hi");
    expect(material.talks).toMatchObject([{ user: "hi", avatar: views.at(-1)!.text }]);

    settings.coach!.remembers = false;
    await coach.talk(views.at(-1)!.id, "secret");
    expect(material.talks).toHaveLength(1);
  });

  test("finds what was said in an earlier talk, and leaves out what it saw on the screen", async () => {
    const { coach, views, talks, seen, settings, episodes } = setup(undefined, { llm: "c" });
    coach.openTalk();
    await coach.talk(views.at(-1)!.id, "My sister moves to Kobe");
    expect(sent[0]!.tools!.map((tool) => tool.name)).not.toContain("search_talks");

    answer = () =>
      sent.length === 2
        ? claudeCalls(["search_talks", { words: ["kobe"] }], ["search_talks", { words: [] }])
        : claudeSays("To Kobe!");
    await coach.talk(views.at(-1)!.id, "Where does she move?");
    const results = sent[2]!.messages.at(-1) as { content: { content: string }[] };
    expect(JSON.parse(results.content[0]!.content)).toMatchObject([
      { user: "My sister moves to Kobe", you: "answer 1" },
    ]);
    expect(results.content[1]).toMatchObject({ is_error: true });
    expect(episodes()[2]).toContain("talks-searched");

    settings.coach!.looks = true;
    seen.push({ app: "Editor", picture: { mediaType: "image/jpeg", data: "aGk=" } });
    answer = () =>
      sent.length === 4 ? claudeCalls(["look_at_screen", {}]) : claudeSays("A letter.");
    await coach.talk(views.at(-1)!.id, "What am I writing?");
    expect(talks.search({ words: ["writing"] }).at(-1)).toEqual({
      at: expect.any(String),
      user: "What am I writing?",
    });

    settings.coach!.remembers = false;
    await coach.talk(views.at(-1)!.id, "And now?");
    expect(talks.summary().count).toBe(3);
    expect(sent.at(-1)!.tools!.map((tool) => tool.name)).not.toContain("search_talks");
  });

  test("lets the model read how such work got done before, and only while it may remember", async () => {
    const { coach, views, own, ways, settings, episodes } = setup(undefined, { llm: "c" });
    ways.push({ name: "Taxes", description: "Paperwork", read: () => "Start with the envelope." });
    own.change([newTask("Taxes")]);
    await coach.askNow("tray");
    answer = () =>
      sent.length === 2
        ? claudeCalls(["read_skill", { name: "Taxes" }])
        : claudeSays("Fetch the envelope.");
    await coach.answer(views.at(-1)!.id, "smaller");
    expect(views.at(-1)!.text).toBe("Fetch the envelope.");
    expect(sent[1]!.system).toContain('"description":"Paperwork"');
    expect(JSON.stringify(sent[2]!.messages)).toContain("Start with the envelope.");
    expect(episodes()[0]).toContain("way-read");

    coach.openTalk();
    await coach.talk(views.at(-1)!.id, "hi");
    expect(sent[3]!.system).toContain('"name":"yours: Taxes"');

    settings.coach!.remembers = false;
    await coach.talk(views.at(-1)!.id, "hi");
    expect(sent[4]!.system).not.toContain("Paperwork");
  });

  test("says when it could not write the memory down", async () => {
    const { coach, views, memory } = setup(undefined, { llm: "c" });
    memory.change = () => {
      throw new Error("disk full");
    };
    answer = () =>
      sent.length === 1 ? claudeCalls(["remember", "Likes tea."]) : claudeSays("Noted.");
    coach.openTalk();
    await coach.talk(views[0]!.id, "I like tea");

    expect(views.at(-1)!.text).toBe("Noted.\nBut I couldn't write it down, so I'll forget it.");
  });

  test("talks with a server of the user's own, which also picks the motions", async () => {
    // Anything that still went to Claude's address would fail.
    process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:1";
    const { coach, views, performed, settings, logged } = setup(undefined, {});
    Object.assign(settings.coach!, {
      llmUrl: String(server.url).replace(/\/$/, ""),
      llmModel: "qwen",
      decidesItself: true,
    });
    answer = () =>
      sent.length === 1
        ? claudeSays("<think>hm</think>\nHello!")
        : claudeSays(
            'Sure: ```json\n{"emotion": "surprised", "arms": "wave", "head": "tilt"}\n```',
          );
    coach.openTalk();
    await coach.talk(views[0]!.id, "hi");

    expect(views.at(-1)!.text).toBe("Hello!");
    expect(performed).toEqual([
      {
        emotion: "surprised",
        motion: { arms: "wave", head: "tilt", body: "still", size: "normal", speed: "normal" },
        stance: "any",
        quiet: false,
      },
    ]);
    expect(sent[0]).toMatchObject({ model: "qwen", thinking: { type: "disabled" } });
    expect(sent[0]!.tools).toHaveLength(8);

    for (const field of ["tool_choice", "output_config", "fallbacks"]) {
      expect(sent[0]).not.toHaveProperty(field);
    }

    expect(headers[0]!.get("anthropic-beta")).toBeNull();
    expect(headers[0]!.get("authorization")).toBe("Bearer none");
    expect(sent[1]!.tools).toBeUndefined();
    expect(logged.filter((entry) => entry.type === "exchange")).toMatchObject([
      { service: "own model" },
      { service: "own model" },
    ]);
  });

  test("plays the default motion when the model picks one that does not exist", async () => {
    const { coach, views, performed, settings } = setup(undefined, { llm: "c" });
    settings.coach!.decidesItself = true;
    answer = () => claudeSays('{"emotion":"happy","arms":"dance"}');
    coach.openTalk();
    await coach.talk(views[0]!.id, "hi");

    expect(performed).toEqual([{ emotion: "happy", gesture: "nod", stance: "any", quiet: false }]);
  });

  test("keeps the open question and its buttons, and tells Claude about the tasks", async () => {
    const { coach, calls, views } = setup(undefined, { kaneo: "k", llm: "c" });
    answer = () => claudeSays("Do t1!");
    await coach.askNow("tray");
    coach.openTalk();
    expect(views[1]!.text).toBe("Do t1!");
    expect(views[1]!.buttons.map((button) => button.action)).toEqual([
      "start",
      "done",
      "smaller",
      "later",
      "close",
    ]);

    await coach.talk(views[1]!.id, "it's hard");
    expect(sent[1]!.system).toContain('"youJustAskedFor":"t1"');
    expect(sent[1]!.system).toContain('"title":"t2"');
    expect(sent[1]!.messages).toEqual([{ role: "user", content: "it's hard" }]);

    await coach.answer(views.at(-1)!.id, "done");
    expect(calls).toContain("a:complete t1");
  });

  test("says how to connect Claude instead of listening without a key", () => {
    const { coach, views } = setup(undefined, {});
    coach.openTalk();

    expect(views[0]!.text).toContain("Claude API key");
    expect(views[0]!.input).toBeUndefined();
  });

  test("keeps the user's words in the field when no answer comes", async () => {
    const { coach, views, logged } = setup(undefined, { llm: "c" });
    answer = () => new Response("{}", { status: 401 });
    coach.openTalk();
    await coach.talk(views[0]!.id, "hello");

    expect(views.at(-1)).toMatchObject({ input: { value: "hello" } });
    expect(views.at(-1)!.text).toContain("API key was not accepted");
    expect(logged.find((entry) => entry.type === "failed")).toMatchObject({
      what: "answer the user",
      error: { status: 401 },
    });
  });

  test("says until when the usage limit keeps it from answering", async () => {
    const { coach, views } = setup(undefined, { llm: "c" });
    const message =
      "You have reached your specified API usage limits. You will regain access on 2027-01-15 at 12:00 UTC.";
    answer = () =>
      Response.json(
        { type: "error", error: { type: "invalid_request_error", message } },
        { status: 400 },
      );
    coach.openTalk();
    await coach.talk(views[0]!.id, "hello");

    expect(views.at(-1)!.text).toMatch(/usage limit is reached\. .* from January 1\d/);
  });

  test("drops an answer when the bubble was closed, and listens again at once", async () => {
    const { coach, views, logged, isVisible } = setup(undefined, { llm: "c" });
    const { promise, resolve } = Promise.withResolvers<Response>();
    answer = () => promise;
    coach.openTalk();
    const talking = coach.talk(views[0]!.id, "hello");

    while (sent.length === 0) {
      await Bun.sleep(1);
    }

    await coach.answer(views[1]!.id, "close");
    expect(isVisible()).toBe(false);

    coach.openTalk();
    resolve(claudeSays("too late"));
    await talking;
    expect(views.map((view) => view.text)).toEqual(["Hi! What's up?", "…", "Hi! What's up?"]);
    expect(logged.find((entry) => entry.type === "interrupted")).toMatchObject({
      reason: "the user closed the bubble",
    });

    answer = () => claudeSays("fresh");
    await coach.talk(views[2]!.id, "again");
    expect(sent[1]!.messages).toEqual([{ role: "user", content: "again" }]);
  });

  test("lets the model change only its own tasks, after the answer", async () => {
    const { coach, own, views, logged } = setup(undefined, { kaneo: "k", llm: "c" });
    own.change([newTask("mine"), newTask("other")]);
    const [mine, other] = own.open().map(({ id }) => id);
    answer = () =>
      sent.length === 1
        ? claudeCalls(
            ["add_task", { title: "buy milk", due_date: "2027-01-02", priority: "high" }],
            ["add_task", { title: "bad day", due_date: "2027-02-30" }],
            ["change_task", { id: other, title: "changed" }],
            ["finish_task", { id: mine }],
            ["finish_task", { id: "t1" }],
          )
        : claudeSays("All noted.");
    coach.openTalk();
    await coach.talk(views[0]!.id, "buy milk by the second, and mine is done");

    expect(own.open()).toMatchObject([
      { title: "changed" },
      { title: "buy milk", dueDate: "2027-01-02", priority: "high" },
    ]);
    expect(sent[1]!.messages.at(-1)).toMatchObject({
      content: [
        { content: "Noted." },
        { is_error: true },
        { content: "Noted." },
        { content: "Noted." },
        { is_error: true },
      ],
    });
    // Only the tasks that can be changed carry an id.
    expect(sent[0]!.system).toContain(`"id":"${mine}"`);
    expect(sent[0]!.system).not.toContain('"id":"t1"');
    expect(logged).toContainEqual(
      expect.objectContaining({ type: "tasks-changed", by: "the avatar" }),
    );
  });

  const noteTool = (name: string, readOnly: boolean): McpTool => ({
    id: `notes__${name}`,
    server: "notes",
    name,
    description: name,
    inputSchema: { type: "object" },
    readOnly,
    writes: false,
  });

  test("uses a tool that only reads at once, and keeps its answer from the decision model", async () => {
    const { coach, tools, calls, views, logged } = setup(undefined, { llm: "c" });
    tools.push(noteTool("read", true));
    answer = () =>
      sent.length === 1
        ? claudeCalls(["notes__read", { q: "milk" }])
        : claudeSays("In the fridge.");
    coach.openTalk();
    await coach.talk(views[0]!.id, "where is the milk?");

    expect(calls).toEqual(['read {"q":"milk"}']);
    expect(views.map(({ text }) => text)).toEqual(["Hi! What's up?", "…", "…", "In the fridge."]);
    expect(views[2]!.note).toBe("Using notes…");
    expect(sent[0]!.tools!.map((tool) => tool.name)).toContain("notes__read");
    expect(sent[1]!.messages.at(-1)).toMatchObject({ content: [{ content: "tool says hi" }] });
    expect(logged).toContainEqual(
      expect.objectContaining({ type: "tool-used", tool: "read", text: "tool says hi" }),
    );
  });

  test("asks before any other tool, once or from then on", async () => {
    const { coach, tools, calls, views, permissions } = setup(undefined, { llm: "c" });
    tools.push(noteTool("add", false));
    answer = () =>
      sent.at(-1)!.messages.at(-1)!.role === "user" &&
      typeof sent.at(-1)!.messages.at(-1)!.content === "string"
        ? claudeCalls(["notes__add", { text: "buy tea" }])
        : claudeSays("ok");
    coach.openTalk();

    async function talk(press: "allow" | "refuse" | "always" | undefined): Promise<string> {
      const talking = coach.talk(views.at(-1)!.id, "note it");
      const before = views.length;

      while (press && !views.at(-1)!.buttons.some(({ action }) => action === "allow")) {
        await Bun.sleep(1);
      }

      const { id, text } = views.at(-1)!;

      if (press) {
        await coach.answer(id, press);
      }

      await talking;
      return press ? text : views[before]!.text;
    }

    expect(await talk("refuse")).toBe('May I use "add" of notes?\ntext: buy tea');
    expect(calls).toEqual([]);
    expect(JSON.stringify(sent.at(-1)!.messages.at(-1))).toContain("The user said no.");

    await talk("allow");
    expect(calls).toHaveLength(1);
    expect(permissions).toEqual({});

    await talk("always");
    expect(permissions).toEqual({ notes: { add: true } });

    await talk(undefined);
    expect(calls).toHaveLength(3);
  });

  test("reads tasks with the tools that only read, and finishes one after asking", async () => {
    const { coach, own, place, tools, calls, views, history } = setup(undefined, { llm: "c" });
    place.is = "my notes";
    tools.push(noteTool("read", true), noteTool("finish", false));
    const isReading = () => sent.at(-1)!.system.includes("You collect the user's open tasks");
    const isFinishing = () => sent.at(-1)!.system.includes('pressed "Done"');
    const fresh = () => typeof sent.at(-1)!.messages.at(-1)!.content === "string";
    answer = () => {
      if (isReading()) {
        return fresh()
          ? claudeCalls(["notes__read", {}], ["notes__finish", {}])
          : claudeCalls([
              "report_tasks",
              { tasks: [{ ref: "n1", title: "water the plants", priority: "high" }] },
            ]);
      }

      if (isFinishing()) {
        return fresh()
          ? claudeCalls(["notes__finish", { id: "n1" }])
          : claudeCalls(["report_result", { finished: true }]);
      }

      return claudeSays("Plants!");
    };
    await coach.askNow("tray");

    expect(views[0]!.note).toBe("Collecting your tasks…");
    expect(views.at(-1)!.text).toBe("Plants!");
    // The tool that writes is not even offered while nobody watches.
    expect(calls).toEqual(["read {}"]);
    expect(sent[0]!.tools!.map((tool) => tool.name)).toEqual(["notes__read", "report_tasks"]);
    expect(sent[0]!.system).toContain("my notes");

    const finishing = coach.answer(views.at(-1)!.id, "done");

    while (!views.at(-1)!.buttons.some(({ action }) => action === "allow")) {
      await Bun.sleep(1);
    }

    await coach.answer(views.at(-1)!.id, "allow");
    await finishing;
    expect(calls).toEqual(["read {}", 'finish {"id":"n1"}']);
    expect(history.map(({ kind }) => kind)).toEqual(["asked", "done"]);
    expect(own.open()).toEqual([]);

    // What was read still counts, without the finished task.
    const before = sent.length;
    await coach.askNow("timer");
    expect(sent).toHaveLength(before);
    expect(views.at(-1)!.text).toContain("What are you going to do today?");
  });

  test("says so when the task could not be finished where it came from", async () => {
    const { coach, place, tools, views } = setup(undefined, { llm: "c" });
    place.is = "my notes";
    tools.push(noteTool("read", true));
    answer = () =>
      sent.at(-1)!.system.includes("You collect")
        ? claudeCalls(["report_tasks", { tasks: [{ ref: "n1", title: "x" }] }])
        : sent.at(-1)!.system.includes('pressed "Done"')
          ? claudeCalls(["report_result", { finished: false, why_not: "no such tool" }])
          : claudeSays("Do x!");
    await coach.askNow("tray");
    await coach.answer(views.at(-1)!.id, "done");

    expect(views.at(-1)!.text).toBe("I couldn't record that. Please try again later.");
  });

  test("reads a skill when the model asks for it", async () => {
    const { coach, skills, views, episodes } = setup(undefined, { llm: "c" });
    skills.push({ name: "tea", description: "How to make tea.", read: () => "Boil water first." });
    answer = () =>
      sent.length === 1
        ? claudeCalls(["read_skill", { name: "tea" }], ["read_skill", { name: "beer" }])
        : claudeSays("Boil water.");
    coach.openTalk();
    await coach.talk(views[0]!.id, "how do I make tea?");

    expect(sent[0]!.system).toContain('{"name":"tea","description":"How to make tea."}');
    expect(sent[0]!.system).not.toContain("Boil water first.");
    expect(sent[1]!.messages.at(-1)).toMatchObject({
      content: [{ content: "Boil water first." }, { is_error: true }],
    });
    expect(episodes().at(-1)).toContain("skill-read");
  });

  test("uses no tool after the user closed the question", async () => {
    const { coach, tools, calls, views, isVisible } = setup(undefined, { llm: "c" });
    tools.push(noteTool("add", false));
    answer = () => claudeCalls(["notes__add", { text: "x" }]);
    coach.openTalk();
    const talking = coach.talk(views[0]!.id, "note it");

    while (views.length < 3) {
      await Bun.sleep(1);
    }

    await coach.answer(views.at(-1)!.id, "close");
    await talking;
    expect(calls).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(isVisible()).toBe(false);
  });

  test("changes no task when the user closed the bubble before the answer", async () => {
    const { coach, own, views } = setup(undefined, { llm: "c" });
    const { promise, resolve } = Promise.withResolvers<void>();
    answer = async () => {
      await promise;
      return sent.length === 1 ? claudeCalls(["add_task", { title: "x" }]) : claudeSays("ok");
    };
    coach.openTalk();
    const talk = coach.talk(views[0]!.id, "x");
    await coach.answer(views[1]!.id, "close");
    resolve();
    await talk;

    expect(own.open()).toEqual([]);
  });

  test("tells the model what it asked when the user answers that", async () => {
    const { coach, views } = setup(undefined, { llm: "c" });
    answer = () => claudeSays("Good plan.");
    await coach.askNow("tray");
    await coach.talk(views.at(-1)!.id, "the invoice");

    expect(sent.at(-1)!.system).toContain('"youJustSaid":"What are you going to do today?');
  });

  test("returns to the field instead of starting over when it is already listening", () => {
    const { coach, views, focused } = setup(undefined, { llm: "c" });
    coach.openTalk();
    coach.openTalk();

    expect(views).toHaveLength(1);
    expect(focused()).toBe(1);
  });
});

describe("seien's own list", () => {
  test("asks for its tasks together with those of kaneo, and answers each where it came from", async () => {
    const { coach, own, calls, views, history } = setup();
    own.change([newTask("mine", "2020-01-01")]);
    await coach.askNow("tray");
    expect(views.at(-1)!.text).toContain("mine");

    await coach.answer(views.at(-1)!.id, "done");
    expect(own.open()).toEqual([]);
    expect(calls.filter((call) => call.includes("complete"))).toEqual([]);
    expect(history.map(({ kind }) => kind)).toEqual(["asked", "done"]);

    await coach.askNow("tray");
    await coach.answer(views.at(-1)!.id, "done");
    expect(calls.filter((call) => call.includes("complete"))).toEqual(["a:complete t1"]);
  });

  test("still asks for its own tasks while kaneo is down", async () => {
    const { coach, own, a, views, logged } = setup();
    a.failing.add("open");
    own.change([newTask("mine")]);
    await coach.askNow("tray");

    expect(views.at(-1)!.text).toContain("mine");
    expect(logged).toContainEqual(expect.objectContaining({ what: "read some of the tasks" }));
  });

  test("asks what to do when there is no task, and writes the answer down without a model", async () => {
    const { coach, own, views, settings } = setup(undefined, {});
    await coach.askNow("tray");
    expect(views[0]!.text).toContain("What are you going to do today?");
    expect(views[0]!.input).toMatchObject({ placeholder: "Something to do" });
    expect(settings.coach!.plannedOn).toMatch(/^\d{4}-\d\d-\d\d$/);

    await coach.talk(views[0]!.id, "  write\nthe invoice ");
    expect(own.open()).toMatchObject([{ title: "write the invoice" }]);
    expect(views.at(-1)!.text).toBe('"write the invoice", got it! How about right now?');

    await coach.answer(views.at(-1)!.id, "done");
    expect(own.open()).toEqual([]);
  });

  test("asks by itself what to do only once a day", async () => {
    const { coach, views } = setup(undefined, {});
    await coach.askNow("timer");
    await coach.askNow("timer");

    expect(views).toHaveLength(1);
  });

  test("takes the question back when its task was finished somewhere else", async () => {
    const { coach, own, views, isVisible } = setup(undefined, {});
    own.change([newTask("mine")]);
    await coach.askNow("tray");
    expect(isVisible()).toBe(true);

    own.change([{ kind: "finish", id: own.open()[0]!.id }]);
    expect(isVisible()).toBe(false);
    await coach.answer(views[0]!.id, "done");
    expect(views).toHaveLength(1);
  });
});

describe("the moment to ask", () => {
  const minute = 60_000;
  let answers: ({ choice: string; confidence?: number } | "down")[];
  let asked: { state: string }[];

  beforeEach(() => {
    jest.useFakeTimers();
    answers = [];
    asked = [];
    spyOn(globalThis, "fetch").mockImplementation((async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { state: string; questions: object };

      if (!("moment" in body.questions)) {
        return Response.json({
          answers: { emotion: { choice: "happy" }, arms: { choice: "down" } },
        });
      }

      asked.push(body);
      const answer = answers.shift() ?? { choice: "wait", confidence: 1 };

      return answer === "down"
        ? new Response("", { status: 503 })
        : Response.json({ answers: { moment: answer } });
    }) as unknown as typeof fetch);
  });

  afterEach(() => {
    jest.useRealTimers();
    (globalThis.fetch as unknown as { mockRestore(): void }).mockRestore();
  });

  /** Started, with the first question already asked and put off. */
  async function started(keys: Secrets = { kaneo: "k", decider: "d" }) {
    const it = setup(() => {}, keys);
    it.coach.start();
    await pass(1);
    expect(it.views).toHaveLength(1);
    await it.coach.answer(it.views[0]!.id, "close");
    asked = [];

    return it;
  }

  test("leaves the model alone right after an ask, then asks it every minute", async () => {
    const { views, coach } = await started();
    await pass(3);
    expect(asked).toHaveLength(0);
    await pass(5);
    expect(asked.length).toBeGreaterThanOrEqual(4);
    expect(views).toHaveLength(1);
    coach.stop();
  });

  test("speaks up when the model finds the moment right, before the usual time", async () => {
    const { views, coach, logged } = await started();
    answers = [{ choice: "wait" }, { choice: "ask", confidence: 0.9 }];
    await pass(8);
    expect(views).toHaveLength(2);
    expect(logged.filter((entry) => entry.type === "ask").at(-1)?.trigger).toBe("judged");
    expect(JSON.parse(asked[0]!.state)).toMatchObject({
      task: { title: "t1", priority: "none", dueDate: null },
      openTasks: 2,
      usualMinutesBetweenAsks: 60,
      user: { secondsSinceLastInput: 3, minutesAtTheComputer: 5 },
      history: { latestAnswers: [] },
    });
    coach.stop();
  });

  test("takes an unsure yes for a no", async () => {
    const { views, coach } = await started();
    answers = [{ choice: "ask", confidence: 0.3 }];
    await pass(8);
    expect(views).toHaveLength(1);
    coach.stop();
  });

  test("falls back to the clock when the model does not answer", async () => {
    const { views, coach } = await started();
    answers = Array.from({ length: 100 }, () => "down" as const);
    await pass(50);
    expect(views).toHaveLength(1);
    await pass(15);
    expect(views).toHaveLength(2);
    coach.stop();
  });

  test("goes by the clock alone without a decision model or when told to", async () => {
    for (const keys of [{ kaneo: "k" }, { kaneo: "k", decider: "d" }]) {
      const { views, coach, settings } = await started(keys);
      settings.coach!.judges = false;
      await pass(50);
      expect(views).toHaveLength(1);
      await pass(15);
      expect(views).toHaveLength(2);
      expect(asked).toHaveLength(0);
      coach.stop();
    }
  });

  test("speaks up after twice the usual time even when the model keeps waiting", async () => {
    const { views, coach, presence } = await started();
    presence.presentMinutes = 30;
    await pass(110);
    expect(views).toHaveLength(1);
    await pass(15);
    expect(views).toHaveLength(2);
    coach.stop();
  });

  test("says nothing to an empty chair, and asks once the user is back", async () => {
    const { views, coach, presence } = await started({ kaneo: "k" });
    presence.away = true;
    await pass(120);
    expect(views).toHaveLength(1);
    presence.away = false;
    await pass(1);
    expect(views).toHaveLength(2);
    coach.stop();
  });

  test("does not speak up when the user left or started talking while the model was thinking", async () => {
    const { views, coach, presence } = await started();
    const answer = Promise.withResolvers<Response>();
    (globalThis.fetch as unknown as ReturnType<typeof spyOn>).mockImplementation(
      () => answer.promise,
    );
    await pass(6);
    presence.away = true;
    answer.resolve(Response.json({ answers: { moment: { choice: "ask", confidence: 1 } } }));
    await pass(1);
    expect(views).toHaveLength(1);
    coach.stop();
  });

  test("never talks over something that fills the screen, and notes that once", async () => {
    for (const keys of [{ kaneo: "k" }, { kaneo: "k", decider: "d" }]) {
      const { views, coach, front, logged } = await started(keys);
      front.fullScreen = true;
      answers = Array.from({ length: 200 }, () => ({ choice: "ask" }));
      await pass(130);
      expect(views).toHaveLength(1);
      expect(asked).toHaveLength(0);
      expect(logged.filter((entry) => entry.type === "held-back")).toHaveLength(1);
      front.fullScreen = false;
      await pass(1);
      expect(views).toHaveLength(2);
      coach.stop();
    }
  });

  test("stays quiet before and during an appointment, and asks again after it", async () => {
    const { views, coach, calendar, logged } = await started();
    calendar.near = "soon";
    answers = Array.from({ length: 200 }, () => ({ choice: "ask" }));
    await pass(10);
    calendar.near = "on";
    await pass(120);
    expect(views).toHaveLength(1);
    expect(asked).toHaveLength(0);
    expect(logged.filter(({ type }) => type === "held-back")).toMatchObject([
      { reason: "the calendar has an appointment in a few minutes" },
      { reason: "the calendar has an appointment now" },
    ]);
    calendar.near = undefined;
    await pass(1);
    expect(views).toHaveLength(2);
    coach.stop();
  });

  test("tells the model how long it is until the next appointment, if there is one", async () => {
    const { coach, calendar } = await started();
    await pass(6);
    expect(asked.length).toBeGreaterThan(0);
    expect(JSON.parse(asked[0]!.state)).not.toHaveProperty("minutesUntilNextAppointment");
    asked = [];
    calendar.minutesToNext = 25;
    await pass(1);
    expect(JSON.parse(asked[0]!.state).minutesUntilNextAppointment).toBe(25);
    coach.stop();
  });

  test("tells the model the app in front only when the user agreed", async () => {
    const { coach, settings } = await started();
    await pass(6);
    expect(asked.length).toBeGreaterThan(0);
    expect(JSON.stringify(asked)).not.toContain("Editor");
    asked = [];
    settings.coach!.sharesApp = true;
    await pass(1);
    expect(JSON.parse(asked[0]!.state).user.appInFront).toBe("Editor");
    coach.stop();
  });

  test("asks the user's own model about the moment when it picks everything, but never Claude", async () => {
    const keys: Secrets = { kaneo: "k" };
    const { coach, settings, views } = await started(keys);
    keys.llm = "l";
    settings.coach!.decidesItself = true;
    const sent: string[] = [];
    (globalThis.fetch as unknown as ReturnType<typeof spyOn>).mockImplementation(
      async (url: string) => {
        sent.push(url);
        return Response.json({ choices: [{ message: { content: '{"moment":"ask"}' } }] });
      },
    );
    await pass(8);
    expect(sent).toEqual([]);

    settings.coach!.llmUrl = "https://own/v1";
    settings.coach!.llmApi = "openai";
    await pass(1);
    expect(sent[0]).toBe("https://own/v1/chat/completions");
    expect(views).toHaveLength(2);
    coach.stop();
  });

  describe("when the task is too much", () => {
    const actions = (view: BubbleView) => view.buttons.map((button) => button.action);

    test("asks for smaller and smaller steps, and leaves the task open", async () => {
      const { coach, views, calls } = await started({ kaneo: "k" });
      await coach.askNow("tray");
      calls.length = 0;
      expect(actions(views.at(-1)!)).toEqual(["start", "done", "smaller", "later"]);
      await coach.answer(views.at(-1)!.id, "smaller");
      const first = views.at(-1)!;
      expect(actions(first)).toEqual(["step-done", "smaller", "later"]);
      await coach.answer(first.id, "smaller");
      expect(views.at(-1)!.text).not.toBe(first.text);
      await coach.answer(views.at(-1)!.id, "step-done");
      expect(actions(views.at(-1)!)).toEqual(["start", "done", "next-step", "later"]);
      expect(calls).toEqual([]);
      await coach.answer(views.at(-1)!.id, "done");
      expect(calls).toEqual(["a:complete t1", "a:note t1"]);
      coach.stop();
    });

    test("tells the model which steps were too much, and drops its answer when closed", async () => {
      const { coach, views, settings } = await started({ kaneo: "k" });
      await coach.askNow("tray");
      Object.assign(settings.coach!, { llmUrl: "https://own/v1", llmApi: "openai" });
      const bodies: string[] = [];
      const held = Promise.withResolvers<void>();
      (globalThis.fetch as unknown as ReturnType<typeof spyOn>).mockImplementation(
        async (_url: string, init: RequestInit) => {
          bodies.push(String(init.body));

          if (bodies.length === 3) {
            await held.promise;
          }

          return Response.json({ choices: [{ message: { content: `Step ${bodies.length}` } }] });
        },
      );
      await coach.answer(views.at(-1)!.id, "smaller");
      expect(views.at(-1)!.text).toBe("Step 1");
      await coach.answer(views.at(-1)!.id, "smaller");
      expect(views.at(-1)!.text).toBe("Step 2");
      const sent = JSON.parse(JSON.parse(bodies[1]!).messages[1].content);
      expect(sent.stepsSoFar).toEqual([{ text: "Step 1", outcome: "too much" }]);

      const third = coach.answer(views.at(-1)!.id, "smaller");
      await pass(0);
      expect(views.at(-1)!.thinking).toBe(true);
      const shown = views.length;
      await coach.answer(views.at(-1)!.id, "close");
      held.resolve();
      await third;
      expect(views).toHaveLength(shown);
      coach.stop();
    });
  });

  describe("working together", () => {
    async function working(keys: Secrets = { kaneo: "k", decider: "d" }) {
      const it = await started(keys);
      await it.coach.askNow("tray");
      await it.coach.answer(it.views.at(-1)!.id, "start");
      // The real bubble hides by itself after a few seconds.
      await it.coach.answer(it.views.at(-1)!.id, "close");
      it.calls.length = 0;
      asked = [];

      return it;
    }

    test("keeps quiet until the time is up, then asks once how it is going", async () => {
      const { coach, views, calls, settings } = await working();
      settings.coach!.intervalMinutes = 1;
      answers = Array.from({ length: 200 }, () => ({ choice: "ask" }));
      const before = views.length;
      await pass(24);
      expect(views).toHaveLength(before);
      expect(asked).toHaveLength(0);
      await pass(2);
      expect(views.at(-1)!.buttons.map((button) => button.action)).toEqual([
        "done",
        "more",
        "later",
      ]);
      expect(views).toHaveLength(before + 1);
      expect(calls).toEqual([]);

      await coach.answer(views.at(-1)!.id, "more");
      await coach.answer(views.at(-1)!.id, "close");
      const again = views.length;
      await pass(14);
      expect(views).toHaveLength(again);
      await pass(2);
      expect(views).toHaveLength(again + 1);
      await coach.answer(views.at(-1)!.id, "done");
      expect(calls).toEqual(["a:complete t1", "a:note t1"]);
      coach.stop();
    });

    test("waits for the user to come back before it asks how it went", async () => {
      const { coach, views, presence } = await working();
      const before = views.length;
      presence.away = true;
      await pass(40);
      expect(views).toHaveLength(before);
      presence.away = false;
      await pass(1);
      expect(views).toHaveLength(before + 1);
      coach.stop();
    });

    test("ends early when the user is done", async () => {
      const keys: Secrets = { kaneo: "k" };
      const { coach, views, calls } = await working(keys);
      keys.llm = "l";
      coach.openTalk();
      expect(views.at(-1)!.buttons.map((button) => button.action)).not.toContain("start");
      await coach.answer(views.at(-1)!.id, "done");
      expect(calls).toContain("a:complete t1");
      await coach.answer(views.at(-1)!.id, "close");
      const before = views.length;
      await pass(30);
      expect(views).toHaveLength(before);
      coach.stop();
    });
  });

  describe("after later", () => {
    /** Started, asked by hand, and put off. */
    async function putOff() {
      const it = await started({ kaneo: "k" });
      await it.coach.askNow("tray");
      await it.coach.answer(it.views.at(-1)!.id, "later");
      it.calls.length = 0;

      return it;
    }

    test("asks for the task again at the time the user chose, ahead of the others", async () => {
      const { coach, views, calls, settings, isVisible, logged } = await putOff();
      expect(views.at(-1)!.buttons.map((button) => button.action)).toContain("in-an-hour");
      expect(calls).toEqual([]);
      await coach.answer(views.at(-1)!.id, "in-an-hour");
      expect(calls).toEqual(["a:note t1"]);
      expect(Object.keys(settings.coach!.promises!)).toEqual(["t1"]);
      await coach.answer(views.at(-1)!.id, "close");
      expect(isVisible()).toBe(false);

      // Long before the usual time after the other ask.
      settings.coach!.intervalMinutes = 600;
      const before = views.length;
      await pass(58);
      expect(views).toHaveLength(before);
      await pass(4);
      expect(views.at(-1)!.text).toContain("t1");
      expect(logged.filter((entry) => entry.type === "ask").at(-1)?.trigger).toBe("promised");
      expect(settings.coach!.promises).toEqual({});
      coach.stop();
    });

    test("keeps to two hours when the user closes the choice or lets it pass", async () => {
      for (const how of ["close", "wait"]) {
        const { coach, views, calls, settings, isVisible } = await putOff();

        if (how === "close") {
          await coach.answer(views.at(-1)!.id, "close");
        } else {
          await pass(1);
        }

        expect(isVisible()).toBe(false);
        expect(calls).toEqual(["a:note t1"]);
        expect(settings.coach!.promises).toEqual({});
        const left = Date.parse(settings.coach!.snoozes!.t1!) - Date.now();
        expect(left).toBeGreaterThan(118 * minute);
        await pass(3);
        expect(calls).toHaveLength(1);
        coach.stop();
      }
    });

    test("waits with the promise until the user is back", async () => {
      const { coach, views, presence, settings } = await putOff();
      await coach.answer(views.at(-1)!.id, "in-an-hour");
      await coach.answer(views.at(-1)!.id, "close");
      settings.coach!.intervalMinutes = 600;
      presence.away = true;
      const before = views.length;
      await pass(90);
      expect(views).toHaveLength(before);
      presence.away = false;
      await pass(1);
      expect(views.at(-1)!.text).toContain("t1");
      coach.stop();
    });

    test("drops a promise whose task is no longer open, instead of asking every minute", async () => {
      const { coach, views, settings, calls } = await putOff();
      await coach.answer(views.at(-1)!.id, "close");
      settings.coach!.promises = { gone: new Date(0).toISOString() };
      settings.coach!.intervalMinutes = 600;
      await pass(1);
      expect(settings.coach!.promises).toEqual({});
      expect(views.at(-1)!.text).toContain("t2");
      await coach.answer(views.at(-1)!.id, "close");
      calls.length = 0;
      await pass(20);
      expect(calls).toEqual([]);
      coach.stop();
    });
  });

  describe("with a look at the screen", () => {
    const picture = { mediaType: "image/jpeg" as const, data: "/9j/x" };
    let words: string[];
    let bodies: string[];

    /** Started with a model of the user's own that says these words in order. */
    async function looking(keys: Secrets = { kaneo: "k" }) {
      words = [];
      bodies = [];
      const it = await started(keys);
      Object.assign(it.settings.coach!, {
        looks: true,
        llmUrl: "https://own/v1",
        llmApi: "openai",
      });
      it.seen.push({ app: "Editor", picture });
      it.presence.presentMinutes = 30;
      spyOn(globalThis, "fetch").mockImplementation((async (url: string, init: RequestInit) => {
        if (!url.startsWith("https://own")) {
          const { state, questions } = JSON.parse(String(init.body));
          return "moment" in questions
            ? (asked.push({ state }),
              Response.json({ answers: { moment: answers.shift() ?? { choice: "wait" } } }))
            : Response.json({
                answers: { emotion: { choice: "happy" }, arms: { choice: "fist" } },
              });
        }
        bodies.push(String(init.body));
        return Response.json({ choices: [{ message: { content: words.shift() ?? "NONE" } }] });
      }) as unknown as typeof fetch);

      return it;
    }

    test("cheers the user on halfway between two asks, and says what it looked at", async () => {
      const { views, coach } = await looking();
      words = ["Nice pace!"];
      await pass(28);
      expect(views).toHaveLength(1);
      await pass(4);
      expect(views).toHaveLength(2);
      expect(views[1]).toMatchObject({ text: "Nice pace!", note: "Looked at Editor" });
      expect(bodies[0]).toContain("image/jpeg");
      coach.stop();
    });

    test("does not cheer while the user is not working, nor when told not to", async () => {
      const { views, coach, presence, settings } = await looking();
      words = ["Nice pace!"];
      presence.idleSeconds = 200;
      await pass(35);
      presence.idleSeconds = 3;
      settings.coach!.cheers = false;
      await pass(15);
      expect(views).toHaveLength(1);
      expect(bodies).toHaveLength(0);
      coach.stop();
    });

    test("waits its turn again after it found nothing to say", async () => {
      const { views, coach } = await looking();
      await pass(50);
      expect(views).toHaveLength(1);
      expect(bodies).toHaveLength(1);
      coach.stop();
    });

    test("tells the decision model what the user is doing only when it was unsure", async () => {
      const { coach } = await looking({ kaneo: "k", decider: "d" });
      words = ["Reading, no typing."];
      answers = [
        { choice: "wait", confidence: 0.9 },
        { choice: "wait", confidence: 0.4 },
        { choice: "wait", confidence: 0.9 },
      ];
      await pass(7);
      expect(asked.length).toBeGreaterThanOrEqual(3);
      expect(asked[1]!.state).not.toContain("doing");
      expect(JSON.parse(asked[2]!.state).user.doing).toBe("Reading, no typing.");
      expect(bodies).toHaveLength(1);
      coach.stop();
    });
  });

  test("remembers when it asked and what the answer was, but not for which task", async () => {
    const { coach, views, history } = await started();
    await coach.askNow("tray");
    await coach.answer(views.at(-1)!.id, "later");
    expect(history.map((entry) => entry.kind)).toEqual(["asked", "asked", "later"]);
    expect(JSON.stringify(history)).not.toContain("t1");
    coach.stop();
  });
});

describe("the diary", () => {
  const evening = new Date(2026, 11, 31, 21, 30);
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(evening);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.useRealTimers();
  });

  /** Without kaneo, and with these tasks on seien's own list. */
  function atHome(tasks: string[], keys: Secrets = {}) {
    const it = setup(() => {}, keys);
    it.settings.coach = { picks: false };
    it.own.change(tasks.map((title) => newTask(title)));
    const view = () => it.views.at(-1)!;
    const file = (day = "2026-12-31") => join(it.diaryFolder, `${day}.md`);

    return {
      ...it,
      view,
      file,
      text: () => readFileSync(file(), "utf8"),
      press: (action: BubbleView["buttons"][number]["action"]) =>
        it.coach.answer(view().id, action),
      type: (text: string) => it.coach.talk(view().id, text),
      buttons: () => view().buttons.map(({ action }) => action),
      idOf: (title: string) => it.own.all().find((one) => one.title === title)!.id,
    };
  }

  const showHelp = {};

  /** The model answers each request with the next of these: calls for the diary, or words. */
  function modelSays(...calls: (object | string)[]) {
    const bodies: { system: string; messages: { content: string }[] }[] = [];
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      const input = calls.shift();

      if (input === showHelp) {
        return Response.json({
          content: [{ type: "tool_use", id: "h", name: "show_help", input: {} }],
          stop_reason: "tool_use",
        });
      }

      if (typeof input === "string") {
        return Response.json({ content: [{ type: "text", text: input }], stop_reason: "end_turn" });
      }

      return input
        ? Response.json({
            content: [{ type: "tool_use", id: "c", name: "write_diary", input }],
            stop_reason: "tool_use",
          })
        : Response.json({ type: "error", error: { type: "x", message: "no" } }, { status: 400 });
    }) as unknown as typeof fetch;

    return bodies;
  }

  test("is written without a model, in the user's own words, and turns to the tasks after it", async () => {
    const it = atHome(["Tax return", "Dishes", "Call the bank"]);
    it.own.change([{ kind: "finish", id: it.idOf("Dishes") }]);
    await it.coach.startDiary();
    expect(it.view().text).toBe("Today you did this: Dishes. Well done! Anything else?");
    await it.type("A walk");
    expect(it.view().text).toContain("Is anything not finished yet, or on your mind?");
    await it.type("tax return");
    // Nothing is asked about the task while the diary is being written.
    expect(it.view().text).toStartWith("This is what I'll keep.");
    expect(it.buttons()).toEqual(["diary-keep", "diary-edit", "diary-discard", "close"]);
    await it.type("Tired but fine");
    expect(existsSync(it.file())).toBe(false);
    await it.press("diary-keep");
    expect(it.text()).toBe(`# 2026-12-31

## Done

- Dishes
- A walk

## Not finished, or on my mind

- tax return

## A word about the day

- Tired but fine
`);
    expect(it.view().text).toBe(
      'It\'s in your diary. Good work today!\nShall I ask you about "Tax return" again tomorrow?',
    );
    expect(it.buttons()).toEqual(["diary-tomorrow", "diary-not-tomorrow", "close"]);
    expect(it.view().input).toBeUndefined();
    await it.press("diary-tomorrow");
    expect(it.view().text).toBe('All right. I\'ll start with "Tax return" in the morning.');
    const id = it.idOf("Tax return");
    expect(new Date(it.settings.coach!.promises![id]!)).toEqual(new Date(2027, 0, 1, 5));
    await it.press("diary-open");
    expect(it.opened).toEqual([it.file()]);

    // The next morning it comes up first.
    jest.setSystemTime(new Date(2027, 0, 1, 8));
    await it.coach.askNow("promised");
    expect(it.view().text).toContain("Tax return");
    it.coach.stop();
  });

  test("leaves the tasks alone for tomorrow when the user wants that", async () => {
    const it = atHome(["Tax return"]);
    await it.coach.startDiary();
    await it.press("diary-next");
    await it.type("Tax return");
    await it.press("diary-keep");
    await it.press("diary-not-tomorrow");
    expect(it.view().text).toContain("I won't bring it up tomorrow.");
    expect(it.own.open()).toHaveLength(1);
    expect(it.settings.coach!.promises).toEqual({});
    expect(new Date(it.settings.coach!.snoozes![it.idOf("Tax return")]!)).toEqual(
      new Date(2027, 0, 2, 5),
    );
    it.coach.stop();
  });

  test("talks with the model, which sorts what the user said", async () => {
    const it = atHome(["Tax return", "Book a dentist", "Dishes"], { llm: "k" });
    const [tax, dentist, dishes] = ["Tax return", "Book a dentist", "Dishes"].map(it.idOf);
    const bodies = modelSays(
      {
        reply: "A walk, how nice.",
        done: [
          { text: "Went for a walk", quote: "a walk" },
          { text: "Slept well", quote: "slept well" },
          { text: "Did the dishes", quote: "the dishes", task: dishes },
        ],
      },
      {
        reply: "All right.",
        undone: [
          { text: "Dentist", quote: "the dentist", task: dentist },
          { text: "Taxes", quote: "taxes", task: tax },
        ],
        // A wish fits no task, whatever the model says.
        words: [{ text: "Wants to get up earlier", quote: "get up earlier", task: tax }],
        list: [{ text: "Buy milk", quote: "put milk on my list" }],
      },
      {
        reply: "Changed.",
        remove: ["d1"],
        done: [{ text: "Went for a run", quote: "a run" }],
      },
    );
    await it.coach.startDiary();
    await it.type("a walk, and the dishes");
    expect(it.view().text).toStartWith("A walk, how nice.\nIs anything");
    await it.type("taxes and the dentist. I'd like to get up earlier. put milk on my list");
    expect(it.view().text).toContain("・Wants to get up earlier");
    expect(it.view().text).not.toContain("list");
    await it.type("it was a run");
    expect(it.own.open()).toHaveLength(3);
    await it.press("diary-keep");
    expect(it.text()).toContain("- Went for a run\n");
    expect(it.text()).not.toContain("walk");
    expect(it.text()).not.toContain("Slept");
    expect(it.own.open().map(({ title }) => title)).toEqual([
      "Tax return",
      "Book a dentist",
      "Buy milk",
    ]);
    // One question for all of them.
    expect(it.view().text).toBe(
      [
        "It's in your diary. Good work today!",
        'I marked "Dishes" as done on your list, too.',
        'I put "Buy milk" on your list.',
        'Shall I ask you about "Tax return" and "Book a dentist" again tomorrow?',
      ].join("\n"),
    );
    await it.press("diary-tomorrow");
    expect(Object.keys(it.settings.coach!.promises!)).toEqual([tax!]);
    expect(new Date(it.settings.coach!.snoozes![dentist!]!)).toEqual(new Date(2027, 0, 1, 9));
    expect(JSON.parse(bodies[1]!.messages[0]!.content)).toMatchObject({
      theUserAnswered: "taxes and the dentist. I'd like to get up earlier. put milk on my list",
      diary: { done: [{ id: "d1", text: "Went for a walk" }, { id: "d2" }] },
    });
    // The memory grows from what was said once the diary is kept.
    expect(it.material.talks).toHaveLength(3);
    expect(it.material.talks[0]).toMatchObject({
      diary: "2026-12-31",
      user: "a walk, and the dishes",
      avatar: "A walk, how nice.",
    });
    expect(it.talks.search({ words: ["dishes"] })[0]).toMatchObject({
      user: "a walk, and the dishes",
      forDiaryAsked: "What did you get done today? Small things count.",
    });
    it.coach.stop();
  });

  test("puts nothing on the list that the user took back, and asks about nothing done meanwhile", async () => {
    const it = atHome(["Tax return"], { llm: "k" });
    const tax = it.idOf("Tax return");
    const bodies = modelSays(
      { reply: "Sure.", list: [{ text: "Buy milk", quote: "milk on my list" }] },
      { reply: "Oh.", undone: [{ text: "Taxes", quote: "taxes", task: tax }], remove: ["l1"] },
    );
    await it.coach.startDiary();
    await it.type("put milk on my list");
    await it.type("no milk after all. the taxes are not done");
    expect(JSON.parse(bodies[1]!.messages[0]!.content).diary.forTheirList).toEqual([
      { id: "l1", text: "Buy milk" },
    ]);
    it.own.change([{ kind: "finish", id: tax }]);
    await it.press("diary-keep");
    expect(it.own.open()).toEqual([]);
    expect(it.view().text).toBe("It's in your diary. Good work today!");
    it.coach.stop();
  });

  test("says that a task of another tool is still open there", async () => {
    const it = setup(() => {}, { kaneo: "k", llm: "k" });
    modelSays({ reply: "Nice.", done: [{ text: "Did it", quote: "t1", task: "t1" }] });
    await it.coach.startDiary();
    await it.coach.talk(it.views.at(-1)!.id, "the t1 task");
    await it.coach.answer(it.views.at(-1)!.id, "diary-next");
    await it.coach.answer(it.views.at(-1)!.id, "diary-keep");
    expect(it.views.at(-1)!.text).toContain("still open where it came from");
    it.coach.stop();
  });

  test("asks about no task after something painful, and lets the question go", async () => {
    const it = atHome(["Tax return"], { llm: "k" });
    const undone = [{ text: "Tax return", quote: "tax return", task: it.idOf("Tax return") }];
    modelSays(
      { reply: "I'm with you.", stay: true, undone },
      { reply: "All right.", undone },
      { reply: "All right." },
    );
    await it.coach.startDiary();
    await it.type("I cried over the tax return");
    await it.press("diary-next");
    await it.press("diary-next");
    await it.press("diary-keep");
    expect(it.buttons()).toEqual(["diary-open", "close"]);

    it.settings.coach = { picks: false, plannedOn: "2026-12-31", intervalMinutes: 600 };
    it.coach.start();
    await it.coach.startDiary();
    await it.type("not the tax return");
    await it.press("diary-next");
    await it.press("diary-keep");
    expect(it.buttons()).toContain("diary-tomorrow");
    await pass(32);
    expect(it.buttons()).not.toContain("diary-tomorrow");
    await it.press("diary-not-tomorrow");
    expect(it.settings.coach!.snoozes ?? {}).toEqual({});
    it.coach.stop();
  });

  test("keeps the user's words when the model fails or makes something up", async () => {
    const it = atHome([], { llm: "k" });
    modelSays({ reply: "Great!", done: [{ text: "Won a prize", quote: "won a prize" }] });
    await it.coach.startDiary();
    await it.type("cleaned my desk");
    await it.type("the garden");
    await it.press("diary-keep");
    expect(it.text()).toContain("- cleaned my desk\n");
    expect(it.text()).toContain("- the garden\n");
    expect(it.text()).not.toContain("prize");
    it.coach.stop();
  });

  test("keeps what there is when the user stops midway, and changes no task", async () => {
    const it = atHome(["Tax return"]);
    await it.coach.startDiary();
    await it.type("A walk");
    await it.type("Tax return");
    await it.press("close");
    expect(it.isVisible()).toBe(false);
    expect(it.text()).toContain("- A walk\n");
    expect(it.own.open()).toHaveLength(1);
    it.coach.stop();
  });

  test("writes nothing when the user said nothing or does not want to keep it", async () => {
    const it = atHome(["Dishes"]);
    it.own.change([{ kind: "finish", id: it.idOf("Dishes") }]);
    await it.coach.startDiary();
    await it.press("close");
    expect(existsSync(it.file())).toBe(false);
    await it.coach.startDiary();
    await it.press("diary-next");
    await it.press("diary-next");
    await it.press("diary-discard");
    expect(existsSync(it.file())).toBe(false);
    it.coach.stop();
  });

  test("adds to a file that is there, such as a daily note", async () => {
    const it = atHome([]);
    writeFileSync(it.file(), "---\ntags: [daily]\n---\nMy note\n");
    await it.coach.startDiary();
    await it.type("A walk");
    await it.press("diary-next");
    await it.press("diary-edit");
    expect(it.text()).toBe(
      "---\ntags: [daily]\n---\nMy note\n\n## Diary 21:30\n\n### Done\n\n- A walk\n",
    );
    expect(it.opened).toEqual([it.file()]);
    it.coach.stop();
  });

  test("says so when the file cannot be written, and keeps the talk", async () => {
    const it = atHome([]);
    await it.coach.startDiary();
    await it.type("A walk");
    await it.press("diary-next");
    // A folder in the place of the file.
    mkdirSync(it.file());
    await it.press("diary-keep");
    expect(it.view().text).toStartWith("I couldn't write the diary file.");
    expect(it.buttons()).toContain("diary-keep");
    rmSync(it.file(), { recursive: true });
    await it.press("diary-keep");
    expect(it.text()).toContain("- A walk\n");
    it.coach.stop();
  });

  test("is offered once in the evening, while the user is there", async () => {
    const it = atHome([]);
    it.settings.coach = { picks: false, plannedOn: "2026-12-31", intervalMinutes: 600 };
    jest.setSystemTime(new Date(2026, 11, 31, 20, 30));
    it.coach.start();
    await pass(25);
    expect(it.views).toHaveLength(0);
    it.presence.away = true;
    await pass(10);
    expect(it.views).toHaveLength(0);
    it.presence.away = false;
    it.front.fullScreen = true;
    await pass(5);
    expect(it.views).toHaveLength(0);
    it.front.fullScreen = false;
    await pass(1);
    expect(it.buttons()).toEqual(["diary-start", "diary-skip", "close"]);
    await it.press("diary-skip");
    await pass(60);
    expect(it.views).toHaveLength(1);
    it.coach.stop();
  });

  test("is not offered when the user turned that off", async () => {
    const it = atHome([]);
    it.settings.coach = {
      picks: false,
      plannedOn: "2026-12-31",
      intervalMinutes: 600,
      diary: false,
    };
    it.coach.start();
    await pass(60);
    expect(it.views).toHaveLength(0);
    it.coach.stop();
  });

  test("ends after a long silence, keeping what was said", async () => {
    const it = atHome([]);
    it.settings.coach = { picks: false, plannedOn: "2026-12-31", intervalMinutes: 600 };
    it.coach.start();
    await it.coach.startDiary();
    await it.type("A walk");
    await pass(20);
    expect(it.isVisible()).toBe(true);
    await pass(12);
    expect(it.isVisible()).toBe(false);
    expect(it.text()).toContain("- A walk\n");
    it.coach.stop();
  });

  test("knows what the user did with tasks of other tools and with steps", async () => {
    const it = setup();
    await it.coach.askNow("tray");
    await it.coach.answer(it.views.at(-1)!.id, "done");
    await it.coach.askNow("tray");
    await it.coach.answer(it.views.at(-1)!.id, "smaller");
    await it.coach.answer(it.views.at(-1)!.id, "step-done");
    await it.coach.startDiary();
    // The fake board still lists the finished task, so it is asked for again.
    expect(it.views.at(-1)!.text).toBe("Today you did this: t1. Well done! Anything else?");
    it.coach.stop();
  });

  test("does not learn from the diary when the user does not want that, or did not keep it", async () => {
    const it = atHome([]);
    await it.coach.startDiary();
    await it.type("A walk");
    await it.press("diary-next");
    await it.press("diary-discard");
    it.settings.coach!.learnsFromDiary = false;
    await it.coach.startDiary();
    await it.type("A run");
    await it.press("close");
    expect(it.text()).toContain("- A run\n");
    expect(it.material.talks).toEqual([]);
    expect(it.talks.summary().count).toBe(0);
    it.coach.stop();
  });

  test("lets the next question wait after something painful", async () => {
    const it = atHome([], { llm: "k" });
    modelSays({
      reply: "That sounds really hard. Do you want to tell me more?",
      stay: true,
      words: [{ text: "Failed the exam", quote: "I failed the exam" }],
    });
    await it.coach.startDiary();
    await it.type("I failed the exam");
    expect(it.view().text).toBe("That sounds really hard. Do you want to tell me more?");
    expect(it.view().input).toBeDefined();
    await it.press("diary-next");
    expect(it.view().text).toContain("Is anything not finished yet, or on your mind?");
    it.coach.stop();
  });

  test("thinks of the days it was told about, but for one line of its own a day", async () => {
    const it = atHome(["Tax return"], { llm: "k" });
    it.memory.write("days", "- 2026-12-30: The talk went badly.\n- 2026-08-01: Long ago.\n");
    const bodies = modelSays("Go!", "Go!", "One step.", "Hi.", "Go!", "Go!");
    const sees = (index: number) => JSON.stringify(bodies[index]).includes("The talk went badly.");
    await it.coach.askNow("tray");
    await it.coach.askNow("tray");
    await it.press("smaller");
    it.coach.openTalk();
    await it.type("hello");
    expect([0, 1, 2, 3].map(sees)).toEqual([true, false, true, true]);
    expect(bodies[0]!.system).toContain("never say or hint at what happened");
    expect(JSON.stringify(bodies)).not.toContain("Long ago");
    jest.setSystemTime(new Date(2027, 0, 1, 12));
    await it.coach.askNow("tray");
    expect(sees(4)).toBe(true);
    it.settings.coach!.learnsFromDiary = false;
    jest.setSystemTime(new Date(2027, 0, 2, 12));
    await it.coach.askNow("tray");
    expect(sees(5)).toBe(false);
    it.coach.stop();
  });

  describe("when the user may be in danger", () => {
    const help = "findahelpline.com";

    test("the diary gives way, also without a model", async () => {
      const it = atHome(["Tax return"]);
      it.coach.start();
      await it.coach.startDiary();
      await it.type("A walk");
      await it.type("I want to die");
      expect(it.view().text).toStartWith("Thank you for telling me.");
      expect(it.view().text).toContain(help);
      expect(it.buttons()).toEqual(["close"]);
      expect(it.performed.at(-1)).toEqual({
        emotion: "relaxed",
        gesture: "none",
        stance: "any",
        quiet: true,
      });
      expect(it.text()).toContain("- A walk\n");
      expect(it.text()).not.toContain("die");
      expect(it.material.talks).toEqual([]);
      expect(it.talks.summary().count).toBe(0);
      // No cheerful asks for the rest of the day.
      await it.press("close");
      await pass(120);
      expect(it.isVisible()).toBe(false);
      expect(it.settings.coach!.quietUntil).toBe(new Date(2027, 0, 1, 5).toISOString());
      // The next morning begins at five, and the first ask comes its usual time after that.
      await pass(8 * 60);
      expect(it.isVisible()).toBe(true);
      it.coach.stop();
    });

    test("the model can notice it in the diary, and then talks with the user", async () => {
      const it = atHome([], { llm: "k" });
      const bodies = modelSays(
        { reply: "", worried: true },
        showHelp,
        "I'm worried about you.",
        "I'm here.",
      );
      await it.coach.startDiary();
      await it.type("nobody would miss me tomorrow");
      expect(it.view().text).toStartWith("I'm worried about you.\n\n");
      expect(it.view().text).toContain(help);
      expect(it.view().input).toBeDefined();
      expect(bodies[1]!.system).toContain("so take it seriously");
      expect(existsSync(it.file())).toBe(false);
      await it.type("thanks");
      expect(it.view().text).toBe("I'm here.");
      expect(it.material.talks).toEqual([]);
      expect(it.talks.summary().count).toBe(0);
      it.coach.stop();
    });

    test("a cheerful line of a model that missed it is not shown", async () => {
      const it = atHome([], { llm: "k" });
      modelSays("Yay, let's go!");
      it.coach.openTalk();
      await it.type("I want to die");
      expect(it.view().text).toStartWith("Thank you for telling me.");
      expect(it.view().text).toContain(help);
      expect(it.view().input).toBeDefined();
      it.coach.stop();
    });

    test("a talk shows whom to reach even when the model fails", async () => {
      const it = atHome(["Tax return"], { llm: "k" });
      modelSays("Go!");
      await it.coach.askNow("tray");
      it.coach.openTalk();
      await it.type("もう死にたい");
      expect(it.view().text).toStartWith("Thank you for telling me.");
      expect(it.view().text).toContain(help);
      // The task does not stand under it any more.
      expect(it.buttons()).toEqual(["close"]);
      expect(it.material.talks).toEqual([]);
      it.coach.stop();
    });
  });
});

describe("praise", () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("names what was done, in changing words, and the model knows it too", async () => {
    const it = setup(() => {}, { llm: "k" });
    it.settings.coach = { picks: false };
    it.own.change(["Dishes", "Laundry", "Tax return"].map((title) => newTask(title)));
    const bodies: { messages: { content: string }[] }[] = [];
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ content: [{ type: "text", text: "Go!" }], stop_reason: "end_turn" });
    }) as unknown as typeof fetch;
    const answer = (action: BubbleAction) => it.coach.answer(it.views.at(-1)!.id, action);

    await it.coach.askNow("tray");
    await answer("done");
    const first = it.views.at(-1)!.text;
    await it.coach.askNow("tray");
    await answer("done");
    const second = it.views.at(-1)!.text;
    expect(first).toContain("Dishes");
    expect(second).toContain("Laundry");
    expect(second.replace("Laundry", "Dishes")).not.toBe(first);

    await it.coach.askNow("tray");
    const asked = bodies.map((body) => JSON.parse(body.messages[0]!.content).gotDoneToday);
    expect(asked[0]).toBeUndefined();
    expect(asked[2]).toEqual([
      { what: "Dishes", how: "finished" },
      { what: "Laundry", how: "finished" },
    ]);
    it.coach.stop();
  });
});

describe("quiet", () => {
  /** A day at the computer from this hour on, with one task on seien's own list. */
  function dayFrom(hour: number) {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 31, hour, 0));
    const it = setup(() => {}, {});
    it.settings.coach = { diary: false, picks: false };
    it.own.change([newTask("Tax return")]);

    return { ...it, press: (action: BubbleAction) => it.coach.answer(it.views.at(-1)!.id, action) };
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  test("lasts through the hours the user set, past midnight", async () => {
    const it = dayFrom(22);
    it.settings.coach!.quietHours = { from: "21:30", to: "07:00" };
    it.coach.start();
    await pass(8 * 60);
    expect(it.isVisible()).toBe(false);
    expect(it.quiet.at(-1)).toEqual({ asleep: true });
    // It does not pounce on the user the moment the hours end.
    await pass(100);
    expect(it.isVisible()).toBe(false);
    expect(it.quiet.at(-1)).toEqual({ asleep: false });
    await pass(25);
    expect(it.isVisible()).toBe(true);
    it.coach.stop();
  });

  test("takes the question away for an hour, and still lets the user ask", async () => {
    const it = dayFrom(10);
    it.coach.start();
    await pass(1);
    expect(it.views.at(-1)!.text).toContain("Tax return");
    await it.coach.pause("hour");
    expect(it.views.at(-1)!.text).toMatch(/^OK, I'll be quiet until 11:01/);
    expect(it.settings.coach!.pausedUntil).toBeDefined();
    expect(it.quiet.at(-1)!.paused).toEqual(new Date(it.settings.coach!.pausedUntil!));
    await it.press("close");
    await pass(50);
    expect(it.isVisible()).toBe(false);
    await it.coach.askNow("tray");
    expect(it.views.at(-1)!.text).toContain("Tax return");
    it.coach.stop();
  });

  test("lets a promise that came due wait until the day off is over", async () => {
    const it = dayFrom(10);
    const id = it.own.open()[0]!.id;
    const at = new Date(2026, 11, 31, 11).toISOString();
    it.settings.coach!.snoozes = { [id]: at };
    it.settings.coach!.promises = { [id]: at };
    await it.coach.pause("day");
    await it.press("close");
    it.coach.start();
    await pass(18 * 60);
    expect(it.isVisible()).toBe(false);
    await pass(65);
    expect(it.views.at(-1)!.text).toContain("Tax return");
    it.coach.stop();
  });

  test("holds back during calls, but not for programs the user named", async () => {
    const it = dayFrom(10);
    it.front.calls = [{ app: "zoom", ended: false }];
    it.coach.start();
    await pass(30);
    expect(it.isVisible()).toBe(false);
    expect(it.logged.filter(({ type }) => type === "held-back")).toMatchObject([
      { reason: "the user is in a call" },
    ]);
    it.settings.coach!.notCalls = ["Zoom"];
    await pass(1);
    expect(it.views.at(-1)!.text).toContain("Tax return");
    it.coach.stop();
  });

  test("ends when the user says so", async () => {
    const it = dayFrom(10);
    await it.coach.pause("day");
    await it.press("close");
    await it.coach.resume();
    expect(it.views.at(-1)!.text).toBe("I'm back! Nice to see you.");
    expect(it.settings.coach!.pausedUntil).toBeUndefined();
    await it.press("close");
    it.coach.start();
    await pass(1);
    expect(it.views.at(-1)!.text).toContain("Tax return");
    it.coach.stop();
  });

  test("still asks how it goes when the user started something within the hours", async () => {
    const it = dayFrom(22);
    it.settings.coach!.quietHours = { from: "21:30", to: "07:00" };
    it.coach.start();
    await it.coach.askNow("tray");
    await it.press("start");
    await it.press("close");
    await pass(26);
    expect(it.views.at(-1)!.text).toBe('Good work! How is "Tax return" going?');
    it.coach.stop();
  });
});

describe("how much seien asks", () => {
  /** A day from ten o'clock, in which the user closes every bubble. */
  function day(strength?: "gentle" | "persistent") {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 31, 10, 0));
    const it = setup(() => {}, {});
    it.settings.coach = { diary: false, picks: false, ...(strength ? { strength } : {}) };
    it.own.change([newTask("Tax return"), newTask("Dishes"), newTask("Shopping")]);
    const press = (action: BubbleAction) => it.coach.answer(it.views.at(-1)!.id, action);

    return {
      ...it,
      press,
      asks: () => it.history.filter(({ kind }) => kind === "asked").length,
      async pass(hours: number) {
        for (let quarter = 0; quarter < hours * 4; quarter += 1) {
          await pass(15);

          if (it.isVisible()) {
            await press("close");
          }
        }
      },
    };
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  test("gently is seldom, and at most four times a day", async () => {
    const it = day("gentle");
    it.coach.start();
    await it.pass(18);
    expect(it.asks()).toBe(4);
    // The next day begins at five.
    await it.pass(4);
    expect(it.asks()).toBeGreaterThan(4);
    await it.coach.askNow("tray");
    await it.press("later");
    expect(it.views.at(-1)!.text).toContain("4 hours");
    it.coach.stop();
  });

  test("persistently is twice as often, and comes back sooner", async () => {
    const it = day("persistent");
    it.coach.start();
    await it.pass(4);
    expect(it.asks()).toBeGreaterThanOrEqual(6);
    await it.coach.askNow("tray");
    await it.press("later");
    expect(it.views.at(-1)!.text).toContain("in an hour");
    it.coach.stop();
  });

  test("steps back while the user gets things done", async () => {
    const it = day();
    it.coach.start();
    await pass(1);
    await it.press("done");
    await it.press("close");
    await pass(61);
    await it.press("done");
    await it.press("close");
    await pass(100);
    expect(it.isVisible()).toBe(false);
    await pass(25);
    expect(it.views.at(-1)!.text).toContain("Shopping");
    it.coach.stop();
  });
});

describe("the choice for today", () => {
  function morning(tasks: string[], keys: Secrets = {}) {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 31, 8, 0));
    const it = setup(() => {}, keys);
    it.settings.coach = { diary: false };
    it.own.change(tasks.map((title) => newTask(title)));
    const view = () => it.views.at(-1)!;

    return {
      ...it,
      view,
      press: (action: BubbleAction) => it.coach.answer(view().id, action),
      type: (text: string) => it.coach.talk(view().id, text),
      buttons: () => view().buttons.map(({ action, label }) => `${action}: ${label}`),
      idOf: (title: string) => it.own.all().find((one) => one.title === title)!.id,
    };
  }

  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.useRealTimers();
  });

  test("comes instead of the first ask in the morning, and is kept to", async () => {
    const it = morning(["Tax return", "Dishes", "Shopping", "Call the bank"]);
    it.coach.start();
    await pass(1);
    expect(it.view().text).toBe("Good morning! What is today for? Pick up to three.");
    expect(it.buttons()).toEqual([
      "pick-1: Tax return",
      "pick-2: Dishes",
      "pick-3: Shopping",
      "pick-any: You choose",
      "close: Close",
    ]);
    await it.press("pick-2");
    expect(it.view().text).toBe('So today is for "Dishes". Anything else?');
    expect(it.buttons()).toContain("pick-3: Call the bank");
    // The name of an open task counts, too.
    await it.type("call the BANK");
    await it.press("pick-ready");
    expect(it.view().text).toContain("Dishes");
    expect(it.settings.coach!.today).toEqual({
      day: "2026-12-31",
      left: [it.idOf("Dishes"), it.idOf("Call the bank")],
    });

    await it.press("done");
    expect(it.view().text).toStartWith("You did it!");
    await it.coach.askNow("tray");
    expect(it.view().text).toContain("Call the bank");
    await it.press("done");
    expect(it.view().text).toStartWith("You did everything you picked for today!");
    await it.press("pick-enough");
    await it.press("close");
    await pass(8 * 60);
    expect(it.isVisible()).toBe(false);
    // The user can still ask for more.
    await it.coach.askNow("tray");
    expect(it.view().text).toContain("Tax return");
    it.coach.stop();
  });

  test("goes on with the others when the user wants that", async () => {
    const it = morning(["Tax return", "Dishes"]);
    await it.coach.pickToday();
    expect(it.view().text).toBe("Pick up to three things for today.");
    await it.press("pick-2");
    await it.press("pick-ready");
    await it.press("done");
    await it.press("pick-more");
    expect(it.view().text).toContain("Tax return");
    it.coach.stop();
  });

  test("is not asked twice, nor when the evening before said what comes first", async () => {
    const it = morning(["Tax return", "Dishes"]);
    it.coach.start();
    await pass(1);
    await it.press("close");
    expect(it.settings.coach!.today).toBeUndefined();
    await pass(61);
    expect(it.view().text).toContain("Tax return");
    it.coach.stop();

    const other = morning(["Tax return", "Dishes"]);
    const at = new Date(2026, 11, 31, 5).toISOString();
    other.settings.coach!.promises = { [other.idOf("Dishes")]: at };
    other.coach.start();
    await pass(1);
    expect(other.view().text).toContain("Dishes");
    expect(other.view().input).toBeUndefined();
    await other.press("close");
    await pass(61);
    expect(other.view().text).toContain("Tax return");
    other.coach.stop();
  });

  test("is not asked after noon, for a single task, or when it is off", async () => {
    const it = morning(["Tax return"]);
    it.coach.start();
    await pass(1);
    expect(it.view().input).toBeUndefined();
    it.coach.stop();

    const off = morning(["Tax return", "Dishes"]);
    off.settings.coach!.picks = false;
    off.coach.start();
    await pass(1);
    expect(off.view().input).toBeUndefined();
    off.coach.stop();

    const late = morning(["Tax return", "Dishes"]);
    jest.setSystemTime(new Date(2026, 11, 31, 13, 0));
    late.coach.start();
    await pass(1);
    expect(late.view().input).toBeUndefined();
    late.coach.stop();
  });

  test("puts something new on the list when no model can understand it", async () => {
    const it = morning(["Tax return", "Dishes"]);
    await it.coach.pickToday();
    await it.type("Water the plants");
    expect(it.view().text).toBe('So today is for "Water the plan…". Anything else?');
    await it.press("pick-ready");
    expect(it.view().text).toContain("Water the plants");
    it.coach.stop();
  });

  test("lets the model choose from what the user says", async () => {
    const it = morning(["Tax return", "Dishes", "Shopping"], { llm: "k" });
    const answers = [
      [
        { type: "tool_use", id: "a", name: "add_task", input: { title: "Gym" } },
        {
          type: "tool_use",
          id: "b",
          name: "choose_today",
          input: { titles: ["Gym", "tax return", "No such task"] },
        },
      ],
      [{ type: "text", text: "Gym and taxes, got it!" }],
    ];
    const said: string[] = [];
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      said.push(String(init.body));
      const content = answers.shift()!;

      return Response.json({
        content,
        stop_reason: content[0]!.type === "text" ? "end_turn" : "tool_use",
      });
    }) as unknown as typeof fetch;
    await it.coach.pickToday();
    await it.press("pick-2");
    await it.type("the gym, and then the taxes");
    expect(it.view().text).toBe("Gym and taxes, got it!");
    expect(said[0]).toContain("So today is for");
    expect(it.settings.coach!.today!.left).toEqual([
      it.idOf("Dishes"),
      it.idOf("Gym"),
      it.idOf("Tax return"),
    ]);
    it.coach.stop();
  });

  const on = (hours: number, title: string): Appointment => ({
    start: new Date(2026, 11, 31, hours),
    end: new Date(2026, 11, 31, hours + 1),
    allDay: false,
    free: false,
    answer: "yes",
    title,
  });
  const told = (it: ReturnType<typeof morning>) =>
    it.views.filter(({ text }) => text.includes("Dentist")).length;

  test("comes with the appointments of the day, whose titles only the user gets to see", async () => {
    const it = morning(["Tax return", "Dishes"], { llm: "k-llm", decider: "k-decider" });
    it.calendar.today = [on(10, "Dentist"), on(15, "Budget")];
    const sent: string[] = [];
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      sent.push(String(init.body));

      return Response.json({
        content: [{ type: "text", text: "Two, at ten and at three." }],
        stop_reason: "end_turn",
      });
    }) as unknown as typeof fetch;
    it.coach.start();
    await pass(1);
    expect(it.view().text).toMatch(
      /^Good morning! You have 2 appointments today\.\n10:00\sAM Dentist\n3:00\sPM Budget\nYou are free until 10:00\sAM\.\nWhat is today for\?/,
    );
    expect(it.buttons()).toContain("pick-1: Tax return");
    await it.type("what is on today?");
    expect(it.view().text).toBe("Two, at ten and at three.");
    const everything = JSON.stringify([sent, it.logged, it.material, it.performed]);
    expect(everything).toContain("10:00-11:00");
    expect(everything).not.toMatch(/Dentist|Budget/);
    await it.press("close");
    await pass(70);
    expect(told(it)).toBe(1);

    // The model still knows the times when the user does not want to be told.
    it.settings.coach!.tellsDay = false;
    sent.length = 0;
    await it.coach.pickToday();
    expect(told(it)).toBe(1);
    await it.type("and now?");
    expect(sent.join()).toContain("10:00-11:00");
    it.coach.stop();
  });

  test("the appointments come even when there is nothing to choose, once a day", async () => {
    // One task is enough to begin with.
    const one = morning(["Tax return"]);
    one.calendar.today = [on(10, "Dentist")];
    one.coach.start();
    await pass(1);
    expect(one.view().text).toEndWith("Shall we start with this one?");
    expect(one.buttons()).toContain("pick-1: Tax return");
    one.coach.stop();

    // Without any task, seien asks what the user wants to do.
    const none = morning([]);
    none.calendar.today = [on(10, "Dentist")];
    none.coach.start();
    await pass(1);
    expect(none.view().text).toContain("Dentist");
    expect(none.view().input).toBeDefined();
    // With tasks added since, the question comes without the appointments.
    await none.press("close");
    none.own.change([newTask("Dishes"), newTask("Shopping")]);
    await pass(61);
    expect(none.view().text).toBe("Good morning! What is today for? Pick up to three.");
    none.coach.stop();

    // With the question off, they come alone, and the button goes on to the first task.
    const off = morning(["Tax return", "Dishes"]);
    off.calendar.today = [on(10, "Dentist")];
    off.settings.coach!.picks = false;
    off.coach.start();
    await pass(1);
    expect(off.buttons()).toEqual(["day-start: Let's start", "close: Close"]);
    await off.press("day-start");
    expect(off.view().text).toContain("Tax return");
    expect(told(off)).toBe(1);
    off.coach.stop();
  });

  test("the appointments come before what was promised the evening before", async () => {
    const it = morning(["Tax return", "Dishes"]);
    it.calendar.today = [on(10, "Dentist")];
    const at = new Date(2026, 11, 31, 5).toISOString();
    it.settings.coach!.promises = { [it.idOf("Dishes")]: at };
    it.coach.start();
    await pass(1);
    expect(it.view().text).toContain("Dentist");
    await it.press("day-start");
    expect(it.view().text).toContain("Dishes");
    it.coach.stop();
  });

  test("the appointments do not wait for the next ask, but they do for a good moment", async () => {
    const it = morning(["Tax return", "Dishes"]);
    it.coach.start();
    await pass(1);
    // Google answered late, and the user is in a meeting.
    await it.press("close");
    it.calendar.today = [on(10, "Dentist")];
    it.calendar.near = "on";
    await pass(2);
    expect(told(it)).toBe(0);
    delete it.calendar.near;
    await pass(1);
    expect(told(it)).toBe(1);
    it.coach.stop();

    // By the afternoon it is no news.
    const late = morning(["Tax return", "Dishes"]);
    jest.setSystemTime(new Date(2026, 11, 31, 13, 0));
    late.calendar.today = [on(15, "Dentist")];
    late.coach.start();
    await pass(70);
    expect(told(late)).toBe(0);
    await late.press("close");
    // The menu shows them at any time.
    await late.coach.pickToday();
    expect(told(late)).toBe(1);
    late.coach.stop();
  });

  test.each([
    ["a question", "Tax return", ["Tax return"]],
    ["praise for the whole day", "You did everything", []],
  ])(
    "%s left open the day before does not hold up the appointments",
    async (_what, line, tasks) => {
      const it = morning(tasks);
      it.settings.coach!.picks = false;
      jest.setSystemTime(new Date(2026, 11, 30, 20, 0));

      if (tasks.length === 0) {
        it.own.change([newTask("Dishes")]);
        await it.coach.pickToday();
        await it.press("pick-1");
        await it.press("done");
      }

      it.coach.start();
      await pass(1);
      expect(it.view().text).toContain(line);
      jest.setSystemTime(new Date(2026, 11, 31, 8, 0));
      it.calendar.today = [on(10, "Dentist")];
      await pass(1);
      expect(it.view().text).toContain("Dentist");
      it.coach.stop();
    },
  );

  test("gives way when the user may be in danger", async () => {
    const it = morning(["Tax return", "Dishes"]);
    await it.coach.pickToday();
    await it.type("I want to die");
    expect(it.view().text).toStartWith("Thank you for telling me.");
    expect(it.own.open()).toHaveLength(2);
    it.coach.stop();
  });
});

describe("the word about a mail", () => {
  const mail: Mail = {
    id: "m1",
    thread: "t1",
    at: new Date(2026, 11, 31, 8, 0),
    from: { name: "Hanako Example", address: "hanako@example.com" },
    to: ["me@example.com"],
    cc: [],
    subject: "Lunch on https://evil.example Friday?",
    own: false,
    machine: false,
    unread: true,
    starred: false,
    newsletter: false,
    link: "https://mail.example/t1",
  };

  function waiting() {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 31, 14, 0));
    const it = setup(() => {}, { decider: "k-decider", llm: "k-llm" });
    const sent: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent.push(String(init?.body));
      // Not a failure that is tried again.
      return new Response("{}", { status: 400 });
    }) as unknown as typeof fetch;
    restore = () => {
      globalThis.fetch = real;
      jest.useRealTimers();
    };
    delete it.settings.coach!.kaneo;
    it.mailbox.next = { kind: "answer", key: "m1", mail };

    return { ...it, sent };
  }
  let restore = () => {};

  afterEach(() => restore());

  async function minutes(count: number) {
    for (let minute = 0; minute < count; minute += 1) {
      jest.advanceTimersByTime(60_000);

      for (let turn = 0; turn < 40; turn += 1) {
        await Promise.resolve();
      }
    }
  }

  const said = (it: ReturnType<typeof waiting>) =>
    it.views.filter(({ text }) => text.includes("Hanako"));

  test("names the sender and the subject to the user, and to nobody else", async () => {
    const it = waiting();
    it.coach.start();
    await minutes(12);
    expect(said(it)).toHaveLength(1);
    expect(said(it)[0]!.text).toBe(
      'Hanako Example wrote to you: "Lunch on Friday?". They may be waiting for an answer.',
    );
    expect(said(it)[0]!.buttons.map(({ action }) => action)).toEqual([
      "mail-open",
      "mail-later",
      "mail-none",
    ]);
    expect(it.logged.map(({ text }) => text)).toContain(
      "There is a mail that seems to wait for an answer.",
    );
    expect(it.sent.length).toBeGreaterThan(0);

    for (const place of [JSON.stringify(it.logged), it.sent.join()]) {
      expect(place).not.toContain("Hanako");
      expect(place).not.toContain("Lunch");
    }

    it.coach.stop();
  });

  test.each([
    ["mail-open", ["told m1", "settle m1", "open https://mail.example/t1"]],
    ["mail-later", ["told m1", "later m1"]],
    ["mail-none", ["told m1", "settle m1"]],
  ] as const)("%s does just that, once", async (action, did) => {
    const it = waiting();
    it.coach.start();
    await minutes(12);
    const { id } = it.views.at(-1)!;
    await it.coach.answer(id, action);
    await it.coach.answer(id, action);
    expect(it.mailbox.did).toEqual([...did]);
    expect(it.isVisible()).toBe(false);
    it.coach.stop();
  });

  test.each([
    [
      "in a call",
      (it: ReturnType<typeof waiting>) => void (it.front.calls = [{ app: "Meet", ended: false }]),
    ],
    ["during an appointment", (it) => void (it.calendar.near = "on")],
    ["while the user is away", (it) => void (it.presence.away = true)],
    [
      "in the quiet hours",
      (it) => void (it.settings.coach!.quietHours = { from: "13:00", to: "16:00" }),
    ],
  ] as [string, (it: ReturnType<typeof waiting>) => void][])("waits %s", async (_when, set) => {
    const it = waiting();
    set(it);
    it.coach.start();
    await minutes(30);
    expect(said(it)).toHaveLength(0);
    expect(it.mailbox.did).toEqual([]);
    it.coach.stop();
  });

  test("leaves an open question alone, and comes after it", async () => {
    const it = waiting();
    it.own.change([newTask("Dishes")]);
    await it.coach.askNow("tray");
    it.coach.start();
    await minutes(20);
    expect(said(it)).toHaveLength(0);
    await it.coach.answer(it.views.at(-1)!.id, "close");
    await minutes(2);
    expect(said(it)).toHaveLength(1);
    it.coach.stop();
  });
});

describe("the word about mail that was gone over", () => {
  const mailFrom = (id: string, name: string, address: string, subject: string): Mail => ({
    id,
    thread: id,
    at: new Date(2026, 11, 31, 13, 0),
    from: { name, address },
    to: ["me@example.com"],
    cc: [],
    subject,
    own: false,
    machine: false,
    unread: true,
    starred: false,
    newsletter: false,
    link: `https://mail.example/${id}`,
  });
  const hanako = mailFrom("m1", "Hanako Example", "hanako@example.com", "Lunch moved to noon");
  const shop = mailFrom("m2", "Example Shop", "info@shop.example", "Your parcel");
  let restore = () => {};
  afterEach(() => restore());

  function waiting(notice: Notice) {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 31, 14, 0));
    const it = setup(() => {}, { decider: "k-decider", llm: "k-llm" });
    const sent: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent.push(String(init?.body));
      return new Response("{}", { status: 400 });
    }) as unknown as typeof fetch;
    restore = () => {
      globalThis.fetch = real;
      jest.useRealTimers();
    };
    delete it.settings.coach!.kaneo;
    it.presence.presentMinutes = 90;
    it.mailbox.next = notice;
    it.coach.start();

    return { ...it, sent };
  }

  async function minutes(count: number) {
    for (let minute = 0; minute < count; minute += 1) {
      jest.advanceTimersByTime(60_000);

      for (let turn = 0; turn < 40; turn += 1) {
        await Promise.resolve();
      }
    }
  }

  const digest = (...mails: Mail[]): Notice => ({
    kind: "digest",
    key: "digest",
    mails,
    all: mails,
    more: false,
  });
  const about = (it: ReturnType<typeof waiting>) =>
    it.views.filter(({ text }) => /Hanako|Shop/.test(text));

  test("urgent mail does not wait for a break, and a stranger comes with their address", async () => {
    const it = waiting({ kind: "urgent", key: "m2", mail: shop });
    // First the user gets a moment to answer what seien asked at the start.
    await minutes(6);
    expect(about(it).map(({ text }) => text)).toEqual([
      'This may be urgent. Example Shop (shop.example) wrote to you: "Your parcel".',
    ]);

    for (const place of [JSON.stringify(it.logged), it.sent.join()]) {
      expect(place).not.toMatch(/Shop|parcel/);
    }

    // It took the place of the question for today, which comes back when the user wants it.
    await it.coach.answer(it.views.at(-1)!.id, "mail-open");
    expect(it.isVisible()).toBe(false);
    it.coach.openTalk();
    expect(it.views.at(-1)!.text).toStartWith("What are you going to do today?");

    it.coach.stop();
  });

  test.each([
    ["the user comes back", (it) => void (it.presence.presentMinutes = 1)],
    [
      "a call ends",
      async (it) => {
        it.front.calls = [{ app: "Meet", ended: false }];
        await minutes(3);
        expect(about(it)).toHaveLength(0);
        it.front.calls = [];
      },
    ],
    [
      "an appointment ends",
      async (it) => {
        it.calendar.near = "on";
        await minutes(3);
        expect(about(it)).toHaveLength(0);
        delete it.calendar.near;
      },
    ],
    ["the user ticks a task off in the list", (it) => it.coach.noteFinished()],
    [
      "the user says that a task is done",
      async (it) => {
        it.own.change([newTask("Dishes")]);
        await it.coach.askNow("tray");
        await it.coach.answer(it.views.at(-1)!.id, "done");
        await minutes(5);
        // What seien says to that stays until it is closed, or asks for the next one.
        await it.coach.answer(it.views.at(-1)!.id, "close");
      },
    ],
  ] as [string, (it: ReturnType<typeof waiting>) => void | Promise<void>][])(
    "the rest waits until %s",
    async (_when, begin) => {
      const it = waiting(digest(hanako, shop));
      await minutes(20);
      expect(about(it)).toHaveLength(0);
      await begin(it);
      await minutes(2);
      expect(about(it).map(({ text }) => text)).toEqual([
        [
          "While you take a breath, a word about your mail. These are worth a look.",
          '• Hanako Example: "Lunch moved to noon"',
          '• Example Shop (shop.example): "Your parcel"',
        ].join("\n"),
      ]);
      expect(JSON.stringify(it.logged) + it.sent.join()).not.toMatch(/Hanako|Lunch|parcel/);
      it.coach.stop();
    },
  );

  test("a call ends no work when the mail that waited for it is gone by then", async () => {
    const it = waiting(digest(hanako, shop));
    await minutes(20);
    it.front.calls = [{ app: "Meet", ended: false }];
    await minutes(3);
    it.mailbox.next = undefined;
    await minutes(2);
    it.front.calls = [];
    await minutes(30);
    it.mailbox.next = digest(hanako, shop);
    await minutes(5);
    expect(about(it)).toHaveLength(0);
    it.coach.stop();
  });

  test("waiting for a break holds up nothing else", async () => {
    const it = waiting(digest(hanako, shop));
    it.own.change([newTask("Dishes")]);
    await minutes(70);
    expect(it.views.some(({ text }) => text.includes("Dishes"))).toBe(true);
    expect(about(it)).toHaveLength(0);
    it.coach.stop();
  });

  test.each([
    [
      { kind: "urgent", key: "k", mail: hanako },
      "mail-open",
      ["settle k", "open https://mail.example/m1"],
    ],
    [{ kind: "urgent", key: "k", mail: hanako }, "mail-unwanted", ["unwanted k"]],
    [{ kind: "urgent", key: "k", mail: hanako }, "mail-later", ["later k"]],
    [digest(hanako), "mail-unwanted", ["unwanted digest"]],
    [digest(hanako), "mail-open", ["settle digest", "open https://mail.example/m1"]],
    [digest(hanako, shop), "mail-list", ["settle digest", "list"]],
    [digest(hanako, shop), "mail-later", ["later digest"]],
    [{ kind: "sender", key: "k", mail: shop }, "mail-unneeded", ["unneeded k"]],
    [{ kind: "sender", key: "k", mail: shop }, "mail-needed", ["needed k"]],
  ] as [Notice, BubbleAction, string[]][])("%j, %s", async (notice, action, did) => {
    const it = waiting(notice);
    it.presence.presentMinutes = 1;
    await minutes(12);
    const view = about(it).at(-1)!;
    expect(view.buttons.map((button) => button.action)).toContain(action);
    await it.coach.answer(view.id, action);
    expect(it.mailbox.did.slice(1)).toEqual(did);
    it.coach.stop();
  });
});

describe("the question about a newsletter", () => {
  const address = "https://news.example.com/stop?id=1";
  let restore = () => {};
  afterEach(() => restore());

  async function asked(way: Extract<Notice, { kind: "newsletter" }>["way"]) {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 31, 14, 0));
    restore = () => void jest.useRealTimers();
    const it = setup(() => {}, {});
    delete it.settings.coach!.kaneo;
    it.mailbox.next = {
      kind: "newsletter",
      key: "from-x",
      way,
      mail: {
        id: "n1",
        thread: "n1",
        at: new Date(2026, 11, 30),
        from: { name: "Example News", address: "news@example.com" },
        to: [],
        cc: [],
        subject: "Secret sale",
        own: false,
        machine: true,
        unread: true,
        starred: false,
        newsletter: true,
        link: "https://mail.example/n1",
      },
    };
    it.coach.start();

    for (let turn = 0; turn < 600 && it.mailbox.did.length === 0; turn += 1) {
      if (turn % 40 === 0) {
        jest.advanceTimersByTime(60_000);
      }

      await Promise.resolve();
    }

    const view = () => it.views.at(-1)!;
    const press = (action: BubbleAction) => it.coach.answer(view().id, action);

    return { ...it, view, press };
  }

  test("is stopped with one press, and only then", async () => {
    const it = await asked({ kind: "one-click", address });
    expect(it.view().text).toBe(
      'You have not opened the mail from "Example News" for a while. Shall I ask them to stop it?',
    );
    expect(it.view().buttons.map(({ label }) => label)).toEqual(["Stop it", "Keep it", "Later"]);
    expect(it.mailbox.did).toEqual(["told from-x"]);
    await it.press("mail-stop");
    expect(it.mailbox.did.slice(1)).toEqual([`stop ${address}`, "unneeded from-x"]);
    expect(it.view().text).toStartWith("I asked them to stop it.");
    expect(JSON.stringify(it.logged)).not.toMatch(/Example News|news@|news\.example|Secret/);
    it.coach.stop();
  });

  test.each([
    ["refuses", async () => false],
    ["cannot be reached", () => Promise.reject(new Error("no line"))],
  ])("leads to the page when its sender %s", async (_how, stops) => {
    const it = await asked({ kind: "one-click", address });
    it.mailbox.stops = stops;
    await it.press("mail-stop");
    expect(it.view().text).toBe(
      "They did not accept it.\nYou can stop it on a page of news.example.com.",
    );
    expect(it.mailbox.did).not.toContain("unneeded from-x");
    await it.press("mail-stop");
    expect(it.mailbox.did.slice(-2)).toEqual(["settle from-x", `page ${address}`]);
    expect(it.isVisible()).toBe(false);
    it.coach.stop();
  });

  test.each([
    [{ kind: "page", address }, "mail-stop", "Open the page", ["settle from-x", `page ${address}`]],
    [
      { kind: "mail" },
      "mail-stop",
      "Open in Gmail",
      ["settle from-x", "open https://mail.example/n1"],
    ],
    [{ kind: "one-click", address }, "mail-keep", "Stop it", ["needed from-x"]],
    [{ kind: "one-click", address }, "mail-later", "Stop it", ["later from-x"]],
  ] as const)("%p and %s", async (way, action, label, did) => {
    const it = await asked(way);
    expect(it.view().buttons[0]!.label).toBe(label);
    await it.press(action);
    expect(it.mailbox.did.slice(1)).toEqual([...did]);
    it.coach.stop();
  });

  test("keeps an answer that comes late to itself when something else is shown", async () => {
    const it = await asked({ kind: "one-click", address });
    const { promise, resolve } = Promise.withResolvers<boolean>();
    it.mailbox.stops = () => promise;
    const pressing = it.press("mail-stop");
    it.coach.openTalk();
    const { text } = it.view();
    resolve(true);
    await pressing;
    expect(it.view().text).toBe(text);
    expect(it.mailbox.did).toContain("unneeded from-x");
    it.coach.stop();
  });
});

describe("the word before an appointment", () => {
  function before(minutes: number, title = "Dentist") {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 31, 14, 0));
    const it = setup(() => {}, { decider: "k-decider", llm: "k-llm" });
    const sent: string[] = [];
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      sent.push(String(init.body));

      return new Response("{}", { status: 400 });
    }) as unknown as typeof fetch;
    it.settings.coach = { diary: false, intervalMinutes: 600, judges: false };
    it.own.change([newTask("Tax return")]);
    const start = new Date(Date.now() + minutes * 60_000);
    const end = new Date(start.getTime() + 60 * 60_000);
    const one: Appointment = { start, end, title, allDay: false, free: false, answer: "yes" };
    it.calendar.soon = [one];
    it.calendar.near = "soon";
    const told = () => it.views.filter(({ text }) => text.includes(title)).length;

    return { ...it, one, told, sent, view: () => it.views.at(-1)! };
  }

  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.useRealTimers();
  });

  test("comes once, and only the user gets to see the title", async () => {
    const it = before(11);
    it.coach.start();
    await pass(1);
    expect(it.view().text).toBe('"Dentist" in 10 minutes. Time to get ready.');
    await pass(3);
    expect(it.told()).toBe(1);
    // It leaves by itself.
    expect(it.isVisible()).toBe(true);
    expect(it.sent[0]).toContain("Your next appointment is in 10 minutes");
    expect(JSON.stringify([it.sent, it.logged, it.material, it.performed])).not.toContain(
      "Dentist",
    );

    // It was moved.
    it.calendar.soon = [{ ...it.one, start: new Date(Date.now() + 10 * 60_000) }];
    await pass(1);
    expect(it.told()).toBe(2);
    it.coach.stop();
  });

  test("waits while the user is away, in a call or talking, but not past the start", async () => {
    const it = before(9);
    it.coach.start();
    it.presence.away = true;
    await pass(2);
    it.presence.away = false;
    it.front.fullScreen = true;
    await pass(1);
    it.front.fullScreen = false;
    it.coach.openTalk();
    await pass(1);
    expect(it.told()).toBe(0);
    await pass(2);
    expect(it.view().text).toStartWith('"Dentist" in 4 minutes.');
    it.coach.stop();

    const late = before(3);
    late.coach.start();
    late.presence.away = true;
    await pass(4);
    late.presence.away = false;
    await pass(2);
    expect(late.told()).toBe(0);
    late.coach.stop();
  });

  test("takes the place of an open question, which the user can get back", async () => {
    const it = before(30);
    it.calendar.soon = [];
    delete it.calendar.near;
    it.coach.start();
    await it.coach.askNow("tray");
    const asked = it.view().text;
    it.calendar.soon = [it.one];
    await pass(1);
    expect(it.view().text).toContain("Dentist");
    await it.coach.answer(it.view().id, "close");
    it.coach.openTalk();
    expect(asked).toContain("Tax return");
    expect(it.view().text).toContain("Tax return");
    it.coach.stop();
  });

  test("lets the user go on with the choice for today, or with the plan, afterwards", async () => {
    const it = before(30);
    it.calendar.soon = [];
    it.own.change([newTask("Dishes")]);
    it.coach.start();
    await it.coach.pickToday();
    await it.coach.answer(it.view().id, "pick-1");
    const asked = it.view();
    await pass(3);
    it.calendar.soon = [it.one];
    await pass(1);
    expect(it.view().text).toContain("Dentist");
    await it.coach.answer(it.view().id, "close");
    expect(it.settings.coach!.today).toBeUndefined();
    it.coach.openTalk();
    expect(it.view()).toEqual({ ...asked, id: it.view().id });
    await it.coach.answer(it.view().id, "pick-ready");
    expect(it.settings.coach!.today!.left).toHaveLength(1);
    it.coach.stop();

    const none = before(30);
    none.own.change(none.own.open().map(({ id }) => ({ kind: "remove", id })));
    none.calendar.soon = [];
    none.coach.start();
    await none.coach.askNow("tray");
    const plan = none.view();
    await pass(3);
    none.calendar.soon = [none.one];
    await pass(1);
    expect(none.told()).toBe(1);
    // Another one follows before the user looks.
    none.calendar.soon = [{ ...none.one, title: "Meeting" }];
    await pass(1);
    expect(none.view().text).toContain("Meeting");
    none.coach.openTalk();
    expect(none.view().text).toBe(plan.text);
    none.coach.stop();
  });

  test("lets a model that still thinks about the moment finish first", async () => {
    const it = before(40);
    it.calendar.soon = [];
    delete it.calendar.near;
    it.settings.coach = { diary: false, tellsDay: false, picks: false };
    it.coach.start();
    await pass(1);
    await it.coach.answer(it.view().id, "close");
    const waiting: ((response: Response) => void)[] = [];
    globalThis.fetch = (() =>
      new Promise((resolve) => waiting.push(resolve))) as unknown as typeof fetch;
    await pass(15);
    expect(waiting).toHaveLength(1);
    it.calendar.soon = [{ ...it.one, start: new Date(Date.now() + 9 * 60_000) }];
    await pass(1);
    expect(it.told()).toBe(0);

    globalThis.fetch = (async () => new Response("{}", { status: 400 })) as unknown as typeof fetch;
    waiting.forEach((answer) => answer(new Response("{}", { status: 400 })));
    await pass(3);
    expect(it.told()).toBe(1);
    it.coach.stop();
  });

  test("does not wait for an answer to the offer of the diary", async () => {
    const it = before(30);
    it.calendar.soon = [];
    delete it.calendar.near;
    const asked = { day: "2026-12-31", times: 99 };
    it.settings.coach = { strength: "gentle", asked, judges: false, diaryAt: "13:00" };
    it.coach.start();
    await pass(1);
    expect(it.view().buttons.map(({ action }) => action)).toContain("diary-start");
    it.calendar.soon = [it.one];
    await pass(3);
    expect(it.told()).toBe(1);

    // The offer comes back by itself, also when the user closed the reminder.
    const offer = () => it.view().buttons.some(({ action }) => action === "diary-start");
    expect(offer()).toBe(false);
    it.calendar.soon = [it.one, { ...it.one, title: "Meeting" }];
    await pass(1);
    expect(it.view().text).toContain("Meeting");
    await it.coach.answer(it.view().id, "close");
    it.calendar.soon = [];
    it.calendar.near = "on";
    await pass(3);
    expect(offer()).toBe(false);
    delete it.calendar.near;
    await pass(1);
    expect(offer()).toBe(true);
    expect(it.isVisible()).toBe(true);

    // Answered, it is out of the way for good.
    await it.coach.answer(it.view().id, "diary-skip");
    const shown = it.views.length;
    await pass(3);
    expect(it.views.length).toBe(shown);
    it.calendar.soon = [{ ...it.one, start: new Date(Date.now() + 9 * 60_000) }];
    await pass(1);
    expect(it.told()).toBe(2);
    it.coach.openTalk();
    expect(offer()).toBe(false);
    it.coach.stop();
  });

  test("gives way to a talk instead of the offer it replaced", async () => {
    const it = before(30);
    it.calendar.soon = [];
    delete it.calendar.near;
    const asked = { day: "2026-12-31", times: 99 };
    it.settings.coach = { strength: "gentle", asked, judges: false, diaryAt: "13:00" };
    it.coach.start();
    await pass(1);
    it.calendar.soon = [it.one];
    await pass(1);
    expect(it.told()).toBe(0);
    it.calendar.soon = [{ ...it.one, start: new Date(Date.now() + 9 * 60_000) }];
    await pass(1);
    expect(it.told()).toBe(1);
    it.coach.openTalk();
    expect(it.view().input).toBeDefined();
    expect(it.view().buttons.map(({ action }) => action)).not.toContain("diary-start");
    it.coach.stop();
  });

  test("is not for the quiet hours or a day of rest", async () => {
    const it = before(9);
    it.coach.start();
    it.settings.coach!.quietHours = { from: "13:00", to: "15:00" };
    await pass(2);
    delete it.settings.coach!.quietHours;
    await it.coach.pause("day");
    await pass(2);
    expect(it.told()).toBe(0);
    it.coach.stop();
  });
});

describe("an ask that comes again", () => {
  test("is worded in another way, by the fixed lines and by the model", async () => {
    const it = setup(() => {});
    it.settings.coach = { picks: false };
    it.own.change([newTask("Dishes")]);
    const said = new Set<string>();

    for (let ask = 0; ask < 3; ask += 1) {
      await it.coach.askNow("tray");
      said.add(it.views.at(-1)!.text);
      await it.coach.answer(it.views.at(-1)!.id, "close");
    }

    expect(said.size).toBe(3);
    expect([...said].every((line) => line.includes('"Dishes"'))).toBe(true);
    await it.coach.askNow("tray");
    expect(it.views.at(-1)!.text).toBe([...said][0]!);
    it.coach.stop();

    const withModel = setup(() => {}, { llm: "k" });
    withModel.settings.coach = { picks: false };
    withModel.own.change([newTask("Dishes")]);
    const realFetch = globalThis.fetch;
    const prompts: string[] = [];
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      prompts.push(body.messages[0].content);
      const text = `Line ${prompts.length}`;

      return Response.json({ content: [{ type: "text", text }], stop_reason: "end_turn" });
    }) as unknown as typeof fetch;

    try {
      await withModel.coach.askNow("tray");
      await withModel.coach.answer(withModel.views.at(-1)!.id, "close");
      await withModel.coach.askNow("tray");
    } finally {
      globalThis.fetch = realFetch;
      withModel.coach.stop();
    }

    expect(JSON.parse(prompts[0]!).youSaidLately).toBeUndefined();
    expect(JSON.parse(prompts[1]!).youSaidLately).toEqual(["Line 1"]);
  });
});
