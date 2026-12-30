import type { BrowserWindow } from "electron";

import type { BubbleAction, BubbleView } from "../shared/bubble-api";
import type { Performance } from "../shared/performance";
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
import { decidePerformance, defaultDeciderModel, defaultDeciderUrl } from "./decider";
import { createKaneoSource } from "./kaneo";
import { defaultLlmModel, writeAsk } from "./llm";
import type { Secrets } from "./secrets";
import type { Settings } from "./settings";
import type { CoachTask, TaskSource } from "./tasks";

export const defaultIntervalMinutes = 60;
/** How soon after start the first ask comes. */
const firstAskDelayMs = 15_000;
const checkEveryMs = 60_000;

export type CoachController = {
  /** Asks for a task now. A manual ask also says when there is nothing to ask or something is wrong. */
  askNow(manual: boolean): Promise<void>;
  /** Handles a button of the view with this id; buttons of an earlier view do nothing. */
  answer(viewId: number, action: BubbleAction): Promise<void>;
  /** Drops the open question and any ask under way, because tasks now come from another place. */
  reset(): void;
  /** Starts the periodic asks. */
  start(): void;
  stop(): void;
};

/** The open question, with the place its task came from: the answer goes back there. */
type Question = { task: CoachTask; source: TaskSource };

/** What the avatar reacts to once the bubble shows. `line` never holds text Claude wrote. */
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
  locale: Locale;
  createSource?: typeof createKaneoSource;
}): CoachController {
  const words = wordsFor(options.locale);
  const createSource = options.createSource ?? createKaneoSource;
  let question: Question | undefined;
  let viewId = 0;
  /** An ask is being prepared or an answer recorded; neither may start during the other. */
  let busy = false;
  /** Counts resets, so that work started before one can tell that it no longer applies. */
  let generation = 0;
  let reactions = 0;
  let lastAskAt = 0;
  let timer: NodeJS.Timeout | undefined;
  let firstTimer: NodeJS.Timeout | undefined;

  function source(): TaskSource | undefined {
    const kaneo = options.settings.coach?.kaneo;
    const key = options.secrets().kaneo;

    if (!kaneo || !key) {
      return undefined;
    }

    return createSource({ url: kaneo.url, projectId: kaneo.projectId, apiKey: key });
  }

  async function react({ event, task, line }: Reaction): Promise<void> {
    const reaction = ++reactions;
    const perform = (performance: Performance) => {
      // The decision model can answer after the moment has passed.
      if (reaction === reactions && !options.avatar.isDestroyed()) {
        options.avatar.webContents.send("seien:perform", performance);
      }
    };
    const decider = options.settings.coach?.decider ?? {
      url: defaultDeciderUrl,
      model: defaultDeciderModel,
    };
    const key = options.secrets().decider;

    // TypeSafe's endpoint needs a key; a local server on another address may not.
    if (!key && decider.url === defaultDeciderUrl) {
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
        }),
      );
    } catch (error) {
      console.warn("The decision model did not answer; using the default motion", error);
      perform(defaultPerformance[event]);
    }
  }

  function say(text: string, buttons: BubbleView["buttons"], hideAfterMs?: number): void {
    viewId += 1;
    options
      .bubble()
      .show({ id: viewId, text, buttons }, hideAfterMs === undefined ? {} : { hideAfterMs });
  }

  const closeOnly = (): BubbleView["buttons"] => [{ action: "close", label: words.closeButton }];

  /** Takes the open question away, so that no answer to it can arrive any more. */
  function withdraw(): void {
    if (question) {
      question = undefined;
      options.bubble().hide();
    }
  }

  /** Runs one ask or answer at a time, and reacts to its outcome after letting the next one in. */
  async function exclusively(
    work: (stale: () => boolean) => Promise<Reaction | undefined>,
  ): Promise<void> {
    if (busy) {
      return;
    }

    busy = true;
    const started = generation;
    const stale = () => started !== generation;
    let reaction: Reaction | undefined;

    try {
      reaction = await work(stale);
    } finally {
      // A reset has already let the next one in.
      if (!stale()) {
        busy = false;
      }
    }

    if (reaction && !stale()) {
      await react(reaction);
    }
  }

  async function ask(manual: boolean, stale: () => boolean): Promise<Reaction | undefined> {
    lastAskAt = Date.now();
    withdraw();
    const tasks = source();

    if (!tasks) {
      if (!manual) {
        return undefined;
      }

      say(words.notConfigured, closeOnly());
      return { event: "nothing", task: undefined, line: words.notConfigured };
    }

    let open: CoachTask[];

    try {
      open = await tasks.openTasks();
    } catch (error) {
      console.warn("Failed to read tasks", error);

      if (!manual || stale()) {
        return undefined;
      }

      say(words.error, closeOnly());
      return { event: "error", task: undefined, line: words.error };
    }

    if (stale()) {
      return undefined;
    }

    const now = new Date();
    const coach = (options.settings.coach ??= {});
    const task = pickTask(open, coach.snoozes ?? {}, now);

    if (!task) {
      if (!manual) {
        return undefined;
      }

      say(words.nothing, closeOnly(), 10_000);
      return { event: "nothing", task: undefined, line: words.nothing };
    }

    const fixedLine = words.ask(task.title);
    let line = fixedLine;
    const llmKey = options.secrets().llm;

    if (llmKey) {
      try {
        line = await writeAsk({
          apiKey: llmKey,
          model: coach.llmModel ?? defaultLlmModel,
          task,
          locale: options.locale,
          now,
        });
      } catch (error) {
        console.warn("Claude did not write the line; using the default one", error);
      }

      if (stale()) {
        return undefined;
      }
    }

    question = { task, source: tasks };
    say(line, [
      { action: "done", label: words.doneButton },
      { action: "later", label: words.laterButton },
    ]);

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
    { task, source: tasks }: Question,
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

      if (stale()) {
        return undefined;
      }

      say(words.recordFailed, closeOnly());
      return { event: "error", task, line: words.recordFailed };
    }

    let noted = true;

    try {
      await tasks.note(task, action === "done" ? words.noteDone : words.noteLater(snoozeMinutes));
    } catch (error) {
      console.warn("Failed to leave a comment", error);
      noted = false;
    }

    if (stale()) {
      return undefined;
    }

    const line = action === "done" ? words.done : words.later;

    // The answer itself took effect, so say so, and that only the comment is missing.
    if (noted) {
      say(line, [], 8_000);
    } else {
      say(`${line}\n${words.noteFailed}`, closeOnly());
    }

    return { event: action, task, line };
  }

  function tick(): void {
    const minutes = options.settings.coach?.intervalMinutes ?? defaultIntervalMinutes;

    if (options.bubbleVisible() || Date.now() - lastAskAt < minutes * 60_000) {
      return;
    }

    void askNow(false);
  }

  function askNow(manual: boolean): Promise<void> {
    return exclusively((stale) => ask(manual, stale));
  }

  return {
    askNow,

    async answer(answeredView, action) {
      if (answeredView !== viewId) {
        return;
      }

      if (action === "close") {
        options.bubble().hide();
        return;
      }

      const answered = question;

      if (busy || !answered) {
        return;
      }

      question = undefined;
      await exclusively((stale) => record(answered, action, stale));
    },

    reset() {
      generation += 1;
      busy = false;
      reactions += 1;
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
          void askNow(false);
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
