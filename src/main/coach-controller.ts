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
  answer(action: BubbleAction): Promise<void>;
  /** Starts the periodic asks. */
  start(): void;
  stop(): void;
};

export function createCoachController(options: {
  avatar: BrowserWindow;
  bubble: () => Bubble;
  /** Whether the bubble is on screen, without creating it. */
  bubbleVisible: () => boolean;
  settings: Settings;
  secrets: () => Secrets;
  persist: () => void;
  locale: Locale;
}): CoachController {
  const words = wordsFor(options.locale);
  let current: CoachTask | undefined;
  let busy = false;
  let lastAskAt = 0;
  let timer: NodeJS.Timeout | undefined;
  let firstTimer: NodeJS.Timeout | undefined;

  function source(): TaskSource | undefined {
    const kaneo = options.settings.coach?.kaneo;
    const key = options.secrets().kaneo;

    if (!kaneo || !key) {
      return undefined;
    }

    return createKaneoSource({ url: kaneo.url, projectId: kaneo.projectId, apiKey: key });
  }

  function perform(performance: Performance): void {
    if (!options.avatar.isDestroyed()) {
      options.avatar.webContents.send("seien:perform", performance);
    }
  }

  async function react(
    event: CoachEvent,
    task: CoachTask | undefined,
    line: string,
  ): Promise<void> {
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

  function say(line: string, buttons: BubbleView["buttons"], hideAfterMs?: number): void {
    options
      .bubble()
      .show({ text: line, buttons }, hideAfterMs === undefined ? {} : { hideAfterMs });
  }

  const closeOnly = (): BubbleView["buttons"] => [{ action: "close", label: words.closeButton }];

  async function askNow(manual: boolean): Promise<void> {
    if (busy) {
      return;
    }

    busy = true;
    lastAskAt = Date.now();

    try {
      const tasks = source();

      if (!tasks) {
        if (manual) {
          say(words.notConfigured, closeOnly());
          perform(defaultPerformance.nothing);
        }

        return;
      }

      let open: CoachTask[];

      try {
        open = await tasks.openTasks();
      } catch (error) {
        console.warn("Failed to read tasks", error);

        if (manual) {
          say(words.error, closeOnly());
          await react("error", undefined, words.error);
        }

        return;
      }

      const now = new Date();
      const coach = (options.settings.coach ??= {});
      coach.snoozes = activeSnoozes(coach.snoozes ?? {}, now);
      const task = pickTask(open, coach.snoozes, now);

      if (!task) {
        current = undefined;

        if (manual) {
          say(words.nothing, closeOnly(), 10_000);
          await react("nothing", undefined, words.nothing);
        }

        return;
      }

      let line = words.ask(task.title);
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
      }

      current = task;
      say(line, [
        { action: "done", label: words.doneButton },
        { action: "later", label: words.laterButton },
      ]);
      await react("ask", task, line);
    } finally {
      busy = false;
    }
  }

  async function answer(action: BubbleAction): Promise<void> {
    const task = current;

    if (action === "close" || !task) {
      options.bubble().hide();
      return;
    }

    current = undefined;
    const tasks = source();

    try {
      if (!tasks) {
        throw new Error("kaneo is not connected");
      }

      if (action === "done") {
        await tasks.complete(task);
        await tasks.note(task, words.noteDone);
      } else {
        const coach = (options.settings.coach ??= {});
        coach.snoozes = {
          ...activeSnoozes(coach.snoozes ?? {}, new Date()),
          [task.id]: new Date(Date.now() + snoozeMinutes * 60_000).toISOString(),
        };
        options.persist();
        await tasks.note(task, words.noteLater(snoozeMinutes));
      }
    } catch (error) {
      console.warn("Failed to record the answer", error);
      say(words.recordFailed, closeOnly());
      await react("error", task, words.recordFailed);
      return;
    }

    const line = action === "done" ? words.done : words.later;
    say(line, [], 8_000);
    await react(action, task, line);
  }

  function tick(): void {
    const minutes = options.settings.coach?.intervalMinutes ?? defaultIntervalMinutes;

    if (options.bubbleVisible() || Date.now() - lastAskAt < minutes * 60_000) {
      return;
    }

    void askNow(false);
  }

  return {
    askNow,
    answer,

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
