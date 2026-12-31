import type { ActivityLog } from "./activity-log";
import { type Llm, logName } from "./llm";
import type { MaterialStore } from "./material";
import type { Memory } from "./memory";
import { reviewMemory, waysToReview } from "./review";
import type { Ways } from "./ways";

const checkEveryMs = 60_000;

/** Lets the memory grow by itself: now and then the model goes over what happened. */
export type Growth = {
  /** Goes over it now; returns what came of it, for the user. */
  reviewNow(): Promise<string>;
  reviewing(): boolean;
  /** What happens by itself, for the user. */
  status(): string;
  onChange(listener: () => void): void;
  start(): void;
  stop(): void;
};

export function createGrowth(options: {
  memory: Memory;
  material: MaterialStore;
  ways: Pick<Ways, "all" | "learn">;
  /** The model that writes, or undefined when none is set up. */
  model: () => Llm | undefined;
  /** False while the user wants nothing remembered. */
  remembers: () => boolean;
  log: ActivityLog;
  now?: () => Date;
}): Growth {
  const { memory, material, ways, log } = options;
  const now = options.now ?? (() => new Date());
  const listeners: (() => void)[] = [];
  let running = false;
  let last: string | undefined;
  let timer: NodeJS.Timeout | undefined;

  function setRunning(value: boolean): void {
    running = value;

    for (const listener of listeners) {
      listener();
    }
  }

  async function review(trigger: "by itself" | "the user"): Promise<string> {
    const model = options.model();

    if (running) {
      return "seien is going over it already.";
    }

    if (!options.remembers()) {
      return "Remembering is turned off in the settings.";
    }

    if (!model) {
      return "Set up a model in the settings first.";
    }

    const seen = material.current();

    if (seen.talks.length === 0 && seen.newReactions === 0) {
      return "Nothing new has happened since the last time.";
    }

    const episode = log.episode();
    episode.record("memory-review", {
      trigger,
      talks: seen.talks.length,
      newAnswers: seen.newReactions,
    });
    setRunning(true);

    try {
      const { changes, ways: learned } = await reviewMemory({
        model: { ...model, fetch: episode.fetch(logName(model)) },
        notes: memory.texts(),
        material: seen,
        ways: waysToReview(ways),
        now: now(),
      });

      // The user may have turned the memory off in the meantime, which also threw the material away.
      if (!options.remembers()) {
        return "Remembering is turned off in the settings.";
      }

      if (changes.length > 0) {
        memory.change(changes, "review");
        episode.record("memory-changed", { by: "the review", changes });
      }

      for (const way of learned) {
        const problem = ways.learn(way);
        episode.record("way-written", { ...way, ...(problem === undefined ? {} : { problem }) });
      }

      material.reviewed(seen, true, now());
      const made = changes.length + learned.length;
      const said = `${made} ${made === 1 ? "change" : "changes"}`;
      last = `${now().toLocaleString()}: ${made === 0 ? "nothing to keep" : said}`;

      return made === 0
        ? "seien went over it and found nothing to keep."
        : `seien went over it and made ${said}.`;
    } catch (error) {
      console.warn("Failed to go over the memory", error);
      episode.record("failed", { what: "go over the memory", error });

      if (options.remembers()) {
        material.reviewed(seen, false, now());
      }

      last = `${now().toLocaleString()}: it did not work`;

      return "It did not work. The log says why. What happened is kept for the next time.";
    } finally {
      setRunning(false);
    }
  }

  return {
    reviewNow: () => review("the user"),
    reviewing: () => running,

    status() {
      const { talks, newReactions } = material.current();
      const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

      return [
        `New since the last time: ${count(talks.length, "thing")} you said, ${count(newReactions, "answer")} to asks.`,
        ...(last === undefined ? [] : [`Last time, ${last}.`]),
      ].join(" ");
    },

    onChange: (listener) => void listeners.push(listener),

    start() {
      timer = setInterval(() => {
        if (!running && options.remembers() && options.model() && material.due(now())) {
          void review("by itself");
        }
      }, checkEveryMs);
    },

    stop: () => clearInterval(timer),
  };
}
