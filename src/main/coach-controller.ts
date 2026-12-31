import type { BrowserWindow } from "electron";

import type { BubbleAction, BubbleView } from "../shared/bubble-api";
import type { Performance } from "../shared/performance";
import type { ActivityLog, Episode } from "./activity-log";
import type { Bubble } from "./bubble";
import {
  activeSnoozes,
  type CoachEvent,
  defaultPerformance,
  type Locale,
  pickTask,
  snoozeMinutes,
  wordsFor,
} from "./coach";
import { createConversation } from "./conversation";
import { decidePerformance, defaultDeciderModel, defaultDeciderUrl } from "./decider";
import { createKaneoSource } from "./kaneo";
import {
  defaultLlmModel,
  failureOf,
  type Llm,
  pickPerformance,
  talkContext,
  writeAsk,
  writeReply,
} from "./llm";
import type { Memory, MemoryChange } from "./memory";
import type { Secrets } from "./secrets";
import type { Settings } from "./settings";
import type { CoachTask, TaskSource } from "./tasks";

export const defaultIntervalMinutes = 60;
/** How soon after start the first ask comes. */
const firstAskDelayMs = 15_000;
const checkEveryMs = 60_000;
/** After this long without a word, a conversation no longer holds back the periodic asks. */
const talkEndsAfterMs = 10 * 60_000;

/** Such as "1月1日 9:00", in the user's time zone. */
const untilFormat: Intl.DateTimeFormatOptions = {
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

/** What set an ask off: the clock, the tray menu, or kaneo having just been connected. */
export type AskTrigger = "timer" | "tray" | "connected";

export type CoachController = {
  /** Asks for a task now. Unless the clock set it off, it also says when it has nothing to ask. */
  askNow(trigger: AskTrigger): Promise<void>;
  /** Handles a button of the view with this id; buttons of an earlier view do nothing. */
  answer(viewId: number, action: BubbleAction): Promise<void>;
  /** Shows that the avatar is listening, next to the open question if there is one. */
  openTalk(): void;
  /** Answers what the user said in the view with this id. */
  talk(viewId: number, text: string): Promise<void>;
  /** Drops the open question and any ask under way, because tasks now come from another place. */
  reset(): void;
  /** Starts the periodic asks. */
  start(): void;
  stop(): void;
};

/** The open question, with the place its task came from: the answer goes back there. */
type Question = { task: CoachTask; line: string; source: TaskSource; episode: Episode };

/**
 * What the avatar reacts to once the bubble shows. `line` goes to the decision model, so it never
 * holds text Claude wrote after seeing a task's description.
 */
type Reaction = { event: CoachEvent; task: CoachTask | undefined; line: string };

export function createCoachController(options: {
  avatar: BrowserWindow;
  bubble: () => Bubble;
  /** Whether the bubble is on screen, without creating it. */
  bubbleVisible: () => boolean;
  settings: Settings;
  secrets: () => Secrets;
  /** Writes the settings to disk; throws when that fails. */
  persist: () => void;
  memory: Memory;
  log: ActivityLog;
  locale: Locale;
  createSource?: typeof createKaneoSource;
}): CoachController {
  const words = wordsFor(options.locale);
  const createSource = options.createSource ?? createKaneoSource;
  let question: Question | undefined;
  let viewId = 0;
  const conversation = createConversation();
  /** The bubble belongs to a conversation: it listens, or an answer is on its way. */
  let talking = false;
  let lastTalkAt = 0;
  /** An ask is being prepared or an answer recorded; neither may start during the other. */
  let busy = false;
  /** Counts how often work was abandoned, so that work can tell that it no longer applies. */
  let generation = 0;
  let abandonedBecause = "";
  let reactions = 0;
  let lastAskAt = 0;
  let timer: NodeJS.Timeout | undefined;
  let firstTimer: NodeJS.Timeout | undefined;

  /** What the avatar remembers, or undefined when the user turned that off. */
  function facts(): readonly string[] | undefined {
    return options.settings.coach?.remembers === false ? undefined : options.memory.facts();
  }

  /** The model that writes what the avatar says, or undefined when none is set up. */
  function llm(): Llm | undefined {
    const coach = options.settings.coach;
    const apiKey = options.secrets().llm;

    return apiKey || coach?.llmUrl
      ? {
          url: coach?.llmUrl,
          apiKey,
          model: coach?.llmModel ?? defaultLlmModel,
          instructions: coach?.instructions,
        }
      : undefined;
  }

  /** The name the log gives to the exchanges with that model. */
  const logName = (model: Llm) => (model.url === undefined ? "claude" : "own model");

  function source(episode: Episode): TaskSource | undefined {
    const kaneo = options.settings.coach?.kaneo;
    const key = options.secrets().kaneo;

    if (!kaneo || !key) {
      return undefined;
    }

    return createSource({
      url: kaneo.url,
      projectId: kaneo.projectId,
      apiKey: key,
      // The board holds every task of the project; the ones that matter are recorded with the pick.
      fetch: episode.fetch("kaneo", { omitReads: true }),
    });
  }

  async function react(episode: Episode, { event, task, line }: Reaction): Promise<void> {
    const reaction = ++reactions;
    const perform = (performance: Performance) => {
      // The decision model can answer after the moment has passed.
      if (reaction === reactions && !options.avatar.isDestroyed()) {
        options.avatar.webContents.send("seien:perform", performance);
        options.bubble().setMood(performance.emotion);
        episode.record("performed", performance);
      }
    };
    const decider = options.settings.coach?.decider ?? {
      url: defaultDeciderUrl,
      model: defaultDeciderModel,
    };
    const key = options.secrets().decider;

    if (options.settings.coach?.decidesItself) {
      const model = llm();

      if (!model) {
        episode.record("default-motion", { reason: "no model is set up" });
        perform(defaultPerformance[event]);
        return;
      }

      try {
        const { locale } = options;
        const fetch = episode.fetch(logName(model));
        perform(await pickPerformance({ ...model, event, task, line, locale, fetch }));
      } catch (error) {
        console.warn("The model did not pick a motion; using the default one", error);
        episode.record("default-motion", { reason: "the model failed", error });
        perform(defaultPerformance[event]);
      }

      return;
    }

    // TypeSafe's endpoint needs a key; a local server on another address may not.
    if (!key && decider.url === defaultDeciderUrl) {
      episode.record("default-motion", { reason: "no key for the decision model" });
      perform(defaultPerformance[event]);
      return;
    }

    try {
      perform(
        await decidePerformance({
          url: decider.url,
          model: decider.model,
          apiKey: key,
          event,
          task,
          line,
          locale: options.locale,
          fetch: episode.fetch("decision model"),
        }),
      );
    } catch (error) {
      console.warn("The decision model did not answer; using the default motion", error);
      episode.record("default-motion", { reason: "the decision model failed", error });
      perform(defaultPerformance[event]);
    }
  }

  function show(
    view: Omit<BubbleView, "id">,
    how: { hideAfterMs?: number; focus?: boolean } = {},
  ): void {
    viewId += 1;
    talking = false;
    options.bubble().show({ id: viewId, ...view }, how);
  }

  function say(
    episode: Episode,
    text: string,
    buttons: BubbleView["buttons"],
    hideAfterMs?: number,
  ): void {
    show({ text, buttons }, hideAfterMs === undefined ? {} : { hideAfterMs });
    episode.record("said", { text, buttons: buttons.map((button) => button.label) });
  }

  const closeOnly = (): BubbleView["buttons"] => [{ action: "close", label: words.closeButton }];
  const answerButtons = (): BubbleView["buttons"] => [
    { action: "done", label: words.doneButton },
    { action: "later", label: words.laterButton },
  ];

  /** Says something and listens. The open question can still be answered with its buttons. */
  function sayAndListen(
    episode: Episode,
    text: string,
    how: { focus?: boolean; value?: string } = {},
  ): void {
    const buttons = [...(question ? answerButtons() : []), ...closeOnly()];
    const input = {
      placeholder: words.talkField,
      send: words.sendButton,
      ...(how.value === undefined ? {} : { value: how.value }),
    };
    show({ text, buttons, input }, { focus: how.focus === true });
    talking = true;
    lastTalkAt = Date.now();
    episode.record("said", { text, buttons: buttons.map((button) => button.label) });
  }

  /** Takes the open question away, so that no answer to it can arrive any more. */
  function withdraw(): void {
    if (question) {
      question.episode.record("withdrawn", { reason: "another ask started" });
      question = undefined;
      options.bubble().hide();
    } else if (talking) {
      options.bubble().hide();
    }

    talking = false;
  }

  /** Lets go of the work under way: whatever it still brings no longer applies. */
  function abandon(reason: string): void {
    generation += 1;
    busy = false;
    reactions += 1;
    abandonedBecause = reason;
  }

  /**
   * Holds off other asks and answers during the work, and reacts to its outcome after letting the
   * next one in. The caller checks `busy` first.
   */
  async function exclusively(
    episode: Episode,
    work: (stale: () => boolean) => Promise<Reaction | undefined>,
  ): Promise<void> {
    busy = true;
    const started = generation;
    const stale = () => started !== generation;
    let reaction: Reaction | undefined;

    try {
      reaction = await work(stale);
    } catch (error) {
      episode.record("failed", { what: "handle the question", error });
      throw error;
    } finally {
      if (stale()) {
        // A reset has already let the next one in.
        episode.record("interrupted", { reason: abandonedBecause });
      } else {
        busy = false;
      }
    }

    if (reaction && !stale()) {
      await react(episode, reaction);
    }
  }

  async function ask(
    episode: Episode,
    manual: boolean,
    stale: () => boolean,
  ): Promise<Reaction | undefined> {
    lastAskAt = Date.now();
    withdraw();
    const tasks = source(episode);

    if (!tasks) {
      episode.record("nothing-to-ask", { reason: "kaneo is not connected" });

      if (!manual) {
        return undefined;
      }

      say(episode, words.notConfigured, closeOnly());
      return { event: "nothing", task: undefined, line: words.notConfigured };
    }

    let open: CoachTask[];

    try {
      open = await tasks.openTasks();
    } catch (error) {
      console.warn("Failed to read tasks", error);
      episode.record("failed", { what: "read the tasks", error });

      if (!manual || stale()) {
        return undefined;
      }

      say(episode, words.error, closeOnly());
      return { event: "error", task: undefined, line: words.error };
    }

    if (stale()) {
      return undefined;
    }

    const now = new Date();
    const coach = (options.settings.coach ??= {});
    const snoozes = activeSnoozes(coach.snoozes ?? {}, now);
    const task = pickTask(open, snoozes, now);
    episode.record("picked", {
      task: task ?? null,
      from: open.map(({ id, title, priority, dueDate }) => ({
        id,
        title,
        priority,
        dueDate,
        ...(snoozes[id] === undefined ? {} : { putOffUntil: snoozes[id] }),
      })),
    });

    if (!task) {
      if (!manual) {
        return undefined;
      }

      say(episode, words.nothing, closeOnly(), 10_000);
      return { event: "nothing", task: undefined, line: words.nothing };
    }

    const fixedLine = words.ask(task.title);
    let line = fixedLine;
    const model = llm();

    if (model) {
      try {
        line = await writeAsk({
          ...model,
          task,
          facts: facts() ?? [],
          locale: options.locale,
          now,
          fetch: episode.fetch(logName(model)),
        });
      } catch (error) {
        console.warn("The model did not write the line; using the default one", error);
        episode.record("default-line", { reason: "the model failed", error });
      }

      if (stale()) {
        return undefined;
      }
    } else {
      episode.record("default-line", { reason: "no model is set up" });
    }

    question = { task, line, source: tasks, episode };
    say(episode, line, answerButtons());

    // Claude saw the task's description and may repeat it, so its line stays out of the request to
    // the decision model.
    return { event: "ask", task, line: fixedLine };
  }

  function snooze(task: CoachTask): void {
    const coach = (options.settings.coach ??= {});
    const before = coach.snoozes;
    coach.snoozes = {
      ...activeSnoozes(before ?? {}, new Date()),
      [task.id]: new Date(Date.now() + snoozeMinutes * 60_000).toISOString(),
    };

    try {
      options.persist();
    } catch (error) {
      if (before === undefined) {
        delete coach.snoozes;
      } else {
        coach.snoozes = before;
      }

      throw error;
    }
  }

  async function record(
    { task, source: tasks, episode }: Question,
    action: "done" | "later",
    stale: () => boolean,
  ): Promise<Reaction | undefined> {
    try {
      if (action === "done") {
        await tasks.complete(task);
      } else {
        snooze(task);
      }
    } catch (error) {
      console.warn("Failed to record the answer", error);
      episode.record("failed", { what: "record the answer", error });

      if (stale()) {
        return undefined;
      }

      say(episode, words.recordFailed, closeOnly());
      return { event: "error", task, line: words.recordFailed };
    }

    let noted = true;

    try {
      await tasks.note(task, action === "done" ? words.noteDone : words.noteLater(snoozeMinutes));
    } catch (error) {
      console.warn("Failed to leave a comment", error);
      episode.record("failed", { what: "leave a comment", error });
      noted = false;
    }

    if (stale()) {
      return undefined;
    }

    const line = action === "done" ? words.done : words.later;

    // The answer itself took effect, so say so, and that only the comment is missing.
    if (noted) {
      say(episode, line, [], 8_000);
    } else {
      say(episode, `${line}\n${words.noteFailed}`, closeOnly());
    }

    return { event: action, task, line };
  }

  /** Changes the memory; false when that could not be written down. */
  function keep(episode: Episode, change: MemoryChange): boolean {
    if (change.add.length === 0 && change.remove.length === 0) {
      return true;
    }

    // The user may have turned the memory off while Claude was writing.
    if (facts() === undefined) {
      return true;
    }

    try {
      options.memory.change(change);
      episode.record("memory-changed", { by: "the avatar", ...change });
      return true;
    } catch (error) {
      console.warn("Failed to write the memory", error);
      episode.record("failed", { what: "write the memory", error });
      return false;
    }
  }

  async function reply(
    episode: Episode,
    model: Llm,
    text: string,
    stale: () => boolean,
  ): Promise<Reaction | undefined> {
    show({ text: words.thinking, thinking: true, buttons: closeOnly() });
    talking = true;
    lastTalkAt = Date.now();
    const kaneo = source(episode);
    let tasks: Parameters<typeof talkContext>[0]["tasks"] = "not connected";

    if (kaneo) {
      try {
        tasks = await kaneo.openTasks();
      } catch (error) {
        console.warn("Failed to read tasks", error);
        episode.record("failed", { what: "read the tasks", error });
        tasks = "could not be read";
      }

      if (stale()) {
        return undefined;
      }
    }

    const known = facts();
    let answered: Awaited<ReturnType<typeof writeReply>>;

    try {
      answered = await writeReply({
        ...model,
        history: conversation.history(),
        text,
        context: talkContext({ tasks, asking: question?.task, now: new Date(), facts: known }),
        facts: known,
        fetch: episode.fetch(logName(model)),
      });
    } catch (error) {
      console.warn("The model did not answer", error);
      episode.record("failed", { what: "answer the user", error });

      if (stale()) {
        return undefined;
      }

      const failure = failureOf(error);
      const why =
        failure.reason === "limit"
          ? words.talkFailed.limit(failure.until?.toLocaleString(options.locale, untilFormat))
          : words.talkFailed[failure.reason];

      // What the user typed stays in the field, ready to be sent again.
      sayAndListen(episode, why, { value: text });
      return { event: "error", task: undefined, line: why };
    }

    if (stale()) {
      return undefined;
    }

    const { line, memory } = answered;
    conversation.add(text, line);
    sayAndListen(episode, keep(episode, memory) ? line : `${line}\n${words.memoryFailed}`);

    return { event: "talk", task: undefined, line };
  }

  function tick(): void {
    const minutes = options.settings.coach?.intervalMinutes ?? defaultIntervalMinutes;
    const inUse =
      options.bubbleVisible() && !(talking && Date.now() - lastTalkAt >= talkEndsAfterMs);

    if (inUse || Date.now() - lastAskAt < minutes * 60_000) {
      return;
    }

    void askNow("timer");
  }

  async function askNow(trigger: AskTrigger): Promise<void> {
    if (busy) {
      return;
    }

    const episode = options.log.episode();
    episode.record("ask", { trigger });
    await exclusively(episode, (stale) => ask(episode, trigger !== "timer", stale));
  }

  return {
    askNow,

    async answer(answeredView, action) {
      if (answeredView !== viewId) {
        return;
      }

      if (action === "close") {
        if (talking && busy) {
          abandon("the user closed the bubble");
        }

        talking = false;
        options.bubble().hide();
        return;
      }

      const answered = question;

      if (busy || !answered) {
        return;
      }

      question = undefined;
      answered.episode.record("answered", { answer: action, task: answered.task.title });
      await exclusively(answered.episode, (stale) => record(answered, action, stale));
    },

    openTalk() {
      if (talking && options.bubbleVisible()) {
        options.bubble().focus();
        return;
      }

      if (busy) {
        return;
      }

      const episode = question?.episode ?? options.log.episode();
      episode.record("talk-opened");

      if (!llm()) {
        say(episode, words.talkNeedsKey, [...(question ? answerButtons() : []), ...closeOnly()]);
        return;
      }

      sayAndListen(episode, question?.line ?? words.greeting, { focus: true });
    },

    async talk(answeredView, text) {
      const model = llm();

      if (answeredView !== viewId || busy || !model) {
        return;
      }

      const episode = options.log.episode();
      episode.record("heard", { text });
      await exclusively(episode, (stale) => reply(episode, model, text, stale));
    },

    reset() {
      abandon("the kaneo connection changed");
      talking = false;
      question?.episode.record("withdrawn", { reason: "the kaneo connection changed" });
      question = undefined;

      // Also hides a question whose answer is still being recorded.
      if (viewId > 0) {
        options.bubble().hide();
      }
    },

    start() {
      firstTimer = setTimeout(() => {
        // The user may have asked from the tray or connected kaneo in the meantime.
        if (lastAskAt === 0 && !options.bubbleVisible()) {
          void askNow("timer");
        }
      }, firstAskDelayMs);
      timer = setInterval(tick, checkEveryMs);
    },

    stop() {
      clearTimeout(firstTimer);
      clearInterval(timer);
    },
  };
}
