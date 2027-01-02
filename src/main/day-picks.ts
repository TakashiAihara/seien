import type { BubbleAction, BubbleView } from "../shared/bubble-api";
import type { Episode } from "./activity-log";
import { type Locale, pickTask, shortTitle, wordsFor } from "./coach";
import type { DayPlan } from "./day-plan";
import type { CoachTask } from "./tasks";

/** What the user chose for a day. `left` holds the ids that are not done yet, first one first. */
export type Today = { day: string; left: string[]; over?: boolean };

/** More than this would be a list again, and not a choice. */
export const mostPicks = 3;

const pickActions = ["pick-1", "pick-2", "pick-3"] as const;
const plain = (text: string) => text.normalize("NFKC").replaceAll(/\s+/g, "").toLowerCase();

/** The open tasks with these titles, in this order. A title that fits several tasks fits none. */
export function tasksNamed(open: readonly CoachTask[], titles: readonly string[]): CoachTask[] {
  const found = titles.flatMap((title) => {
    const same = open.filter((task) => plain(task.title) === plain(title));

    return same.length === 1 ? same : [];
  });

  return [...new Set(found)];
}

/** What seien would ask for first, one after the other. */
export function firstOf(
  open: readonly CoachTask[],
  snoozes: Record<string, string>,
  now: Date,
): CoachTask[] {
  const first: CoachTask[] = [];

  while (first.length < mostPicks) {
    const next = pickTask(
      open.filter((task) => !first.includes(task)),
      snoozes,
      now,
    );

    if (!next) {
      break;
    }

    first.push(next);
  }

  return first;
}

type Choice = {
  episode: Episode;
  open: readonly CoachTask[];
  chosen: CoachTask[];
  offered: CoachTask[];
  question: string;
  /** The question with what is on today in front of it, as only the user gets to see it. */
  shown: string;
};

export type DayPicks = {
  /**
   * Asks what the user wants to do today, after telling them what is on; false when there is nothing
   * to choose from.
   */
  offer(
    episode: Episode,
    open: readonly CoachTask[],
    how: { morning: boolean; plan?: DayPlan | undefined },
  ): boolean;
  active(): boolean;
  /** The ids of what the user chose so far. */
  chosen(): string[];
  /** What it just asked. */
  question(): string | undefined;
  /** True when the choice is made, and the first task can come. */
  answer(action: BubbleAction): boolean;
  /** Takes the title of an open task as an answer; "unknown" when it is none. */
  heard(text: string): "chosen" | "complete" | "unknown";
  /** Takes this task too, which was not on any list before. */
  add(task: CoachTask): "chosen" | "complete";
  /** Ends the question. What the user chose so far counts. */
  end(): void;
};

/** The question in the morning which one to three tasks the day is for. */
export function createDayPicks(host: {
  locale: Locale;
  snoozes(): Record<string, string>;
  /** Shows the question with a field to type into. Only `text` may go into the log. */
  ask(
    episode: Episode,
    { shown, text }: { shown: string; text: string },
    buttons: BubbleView["buttons"],
    field: { placeholder: string },
  ): void;
  choose(tasks: readonly CoachTask[]): void;
}): DayPicks {
  const words = wordsFor(host.locale).picks;
  const { hello } = wordsFor(host.locale).day;
  const close = { action: "close" as const, label: wordsFor(host.locale).closeButton };
  let choice: Choice | undefined;

  function show(now: Choice): void {
    const left = now.open.filter((task) => !now.chosen.includes(task));
    now.offered = firstOf(left, host.snoozes(), new Date());
    host.ask(
      now.episode,
      { shown: now.shown, text: now.question },
      [
        ...now.offered.map(({ title }, index) => ({
          action: pickActions[index]!,
          label: shortTitle(title),
        })),
        now.chosen.length > 0
          ? { action: "pick-ready" as const, label: words.ready }
          : { action: "pick-any" as const, label: words.any },
        close,
      ],
      { placeholder: words.field },
    );
  }

  function finish(): void {
    if (choice && choice.chosen.length > 0) {
      host.choose(choice.chosen);
      choice.episode.record("day-picked", { tasks: choice.chosen.map(({ title }) => title) });
    }

    choice = undefined;
  }

  function take(now: Choice, task: CoachTask): "chosen" | "complete" {
    if (!now.chosen.includes(task)) {
      now.chosen.push(task);
    }

    const more = firstOf(
      now.open.filter((one) => !now.chosen.includes(one)),
      host.snoozes(),
      new Date(),
    );

    if (now.chosen.length >= mostPicks || more.length === 0) {
      finish();

      return "complete";
    }

    now.question = words.more(now.chosen.map(({ title }) => shortTitle(title)));
    now.shown = now.question;
    show(now);

    return "chosen";
  }

  return {
    active: () => choice !== undefined,
    chosen: () => choice?.chosen.map(({ id }) => id) ?? [],
    question: () => choice?.question,
    end: finish,

    offer(episode, open, { morning, plan }) {
      const offered = firstOf(open, host.snoozes(), new Date());

      // By itself it asks only when there is a choice, or something to tell with it.
      if (offered.length < (morning && !plan?.count ? 2 : 1)) {
        return false;
      }

      const ask = offered.length === 1 ? words.askOne : words.ask;
      const text = (day: string) =>
        [...(morning ? [`${hello}${day}`] : [day]), morning ? ask : words.choose].join("\n");
      const plain = morning ? words.morning : words.choose;
      choice = {
        episode,
        open,
        chosen: [],
        offered,
        question: plan ? text(plan.kept) : plain,
        shown: plan ? text(plan.shown) : plain,
      };
      show(choice);

      return true;
    },

    answer(action) {
      const now = choice;

      if (!now) {
        return false;
      }

      now.episode.record("answered", { answer: action });

      if (action === "pick-ready" || action === "pick-any") {
        finish();

        return true;
      }

      const task = now.offered[(pickActions as readonly BubbleAction[]).indexOf(action)];

      return task !== undefined && take(now, task) === "complete";
    },

    heard(text) {
      const [task] = choice ? tasksNamed(choice.open, [text]) : [];

      return choice && task ? take(choice, task) : "unknown";
    },

    add: (task) => (choice ? take(choice, task) : "complete"),
  };
}
