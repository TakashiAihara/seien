import type { BubbleAction, BubbleView } from "../shared/bubble-api";
import type { ActivityLog, Episode } from "./activity-log";
import { type CoachEvent, type Locale, pickTask, wordsFor } from "./coach";
import {
  type Deeds,
  type Diary,
  type DiaryDraft,
  type DiaryItem,
  diaryDay,
  type Fate,
  isEmpty,
  nextDayStart,
  sectionsOf,
} from "./diary";
import { changeDiary, type DiaryChange, toLine, writeDiary } from "./diary-writer";
import type { TalkEntry } from "./material";
import { type Llm, logName } from "./llm";
import type { Notes } from "./memory";
import { isOwnId, type TaskList, toTitle } from "./task-list";
import type { CoachTask } from "./tasks";

/** The questions of the evening, in this order. "fate" comes once for each unfinished thing. */
type Part = "done" | "undone" | "fate" | "first" | "review";

type Evening = {
  day: string;
  episode: Episode;
  draft: DiaryDraft;
  /** The user's open tasks when the talk began. */
  open: CoachTask[];
  part: Part;
  /** What was asked last, for the model to understand the answer. */
  question: string;
  /** Unfinished things the user was asked about, or left as they are. */
  settled: Set<string>;
  /** The unfinished thing in question. */
  about?: string;
  /** What the buttons offer to start with tomorrow. */
  choices: DiaryItem[];
  /** The user said or chose something, so that there is something to keep. */
  answered: boolean;
  /** An answer that has not found its place yet. */
  pending?: string;
  /** What the user said, for the memory once the diary is kept. */
  said: (TalkEntry & { diary: string })[];
  lastAt: number;
};

type Reaction = { event: CoachEvent; task: undefined; line: string };

export type DiaryHost = {
  locale: Locale;
  log: ActivityLog;
  diary: Diary;
  deeds: Pick<Deeds, "on">;
  tasks: TaskList;
  model(): Llm | undefined;
  notes(): Notes | undefined;
  openTasks(episode: Episode): Promise<CoachTask[]>;
  /** Shows a line that belongs to the diary, with a field to answer in if there is a placeholder. */
  ask(
    episode: Episode,
    text: string,
    buttons: BubbleView["buttons"],
    field?: { placeholder: string; value?: string },
  ): void;
  /** Shows a last line, after which the bubble is free again. */
  tell(episode: Episode, text: string, buttons: BubbleView["buttons"]): void;
  think(): void;
  hide(): void;
  exclusively(
    episode: Episode,
    work: (stale: () => boolean) => Promise<Reaction | undefined>,
  ): Promise<void>;
  /** Keeps the task out of the asks until then. */
  putOff(id: string, until: Date, how: { first: boolean; small: boolean }): void;
  /** Opens the file in the user's editor. */
  open(file: string): void;
  /** Remembers what the user said, if they want that. */
  learn(said: readonly (TalkEntry & { diary: string })[]): void;
};

export type DiaryTalk = {
  /** Offers to write the diary. */
  offer(): void;
  start(): Promise<void>;
  /** Whether the bubble belongs to the diary now. */
  active(): boolean;
  /** Whether the user took up the offer. */
  started(): boolean;
  answer(action: BubbleAction): Promise<void>;
  /** True when the user may be in danger. Then the diary has ended, and the talk has to go on. */
  heard(text: string): Promise<boolean>;
  /** Ends the talk and keeps what the user said so far. */
  end(reason: string): void;
  /** Ends it because the user may be in danger: nothing of their last words or the talk is remembered. */
  giveWay(): void;
  /** Ends a talk that the user left alone. */
  expire(now: Date): void;
};

/** How many unfinished things are asked about one by one; more would be a trial. */
const mostFates = 3;
const mostChoices = 3;
const silenceMs = 30 * 60_000;

const choiceActions = ["diary-first-1", "diary-first-2", "diary-first-3"] as const;
const fateActions: Partial<Record<BubbleAction, Fate>> = {
  "diary-tomorrow": "tomorrow",
  "diary-smaller": "smaller",
  "diary-drop": "drop",
};

/** How long after the day's start the other tasks for tomorrow may come up: at 9, as after "later". */
const morningHours = 4;

const short = (text: string, most = 14) => {
  const letters = [...text];

  return letters.length > most ? `${letters.slice(0, most).join("")}…` : text;
};

/** The evening talk in which seien writes the user's diary with them. */
export function createDiaryTalk(host: DiaryHost): DiaryTalk {
  const words = wordsFor(host.locale).diary;
  const common = wordsFor(host.locale);
  let evening: Evening | undefined;
  /** The day of an offer the user has not answered. */
  let offered: string | undefined;
  /** The file that the last line is about. */
  let written: string | undefined;

  const close = { action: "close" as const, label: common.closeButton };
  const button = (action: BubbleAction, label: string) => ({ action, label });
  const reaction = (line: string): Reaction => ({ event: "diary", task: undefined, line });

  /** What seien knows got done, apart from what stands in the day's file already. */
  function known(day: string): DiaryItem[] {
    const already = host.diary.text(day);
    const own = host.tasks
      .all()
      .filter(({ doneAt }) => doneAt !== undefined && diaryDay(new Date(doneAt)) === day)
      .map(({ title }) => ({ kind: "done" as const, title }));
    const deeds = host.deeds.on(day);
    const finished = new Set(
      [...own, ...deeds.filter(({ kind }) => kind === "done")].map((d) => d.title),
    );
    const begun = deeds.filter(({ kind, title }) => kind !== "done" && !finished.has(title));

    return [
      ...[...finished].map((title) => ({ text: toLine(title) })),
      ...begun.map(({ kind, title }) => ({
        text: toLine(words.deed[kind as "step" | "start"](title)),
      })),
    ].filter(({ text }) => !already.includes(text));
  }

  /** Asks the question of this part, after what the avatar says to the last answer. */
  function askFor(now: Evening, part: Part, lead = "", value?: string): Reaction {
    const { episode, draft } = now;
    now.part = part;
    now.lastAt = Date.now();
    let question: string;
    let buttons: BubbleView["buttons"];
    let placeholder: string | undefined = words.field;

    if (part === "done") {
      question =
        draft.done.length > 0 ? words.askMore(draft.done.map((d) => d.text)) : words.askDone;
      buttons = [button("diary-next", draft.done.length > 0 ? words.noMore : words.nothing)];
    } else if (part === "undone") {
      question = words.askUndone;
      buttons = [button("diary-next", words.nothing)];
    } else if (part === "fate") {
      question = words.askFate(now.about!);
      buttons = [
        button("diary-tomorrow", words.fateButtons.tomorrow),
        button("diary-smaller", words.fateButtons.smaller),
        button("diary-drop", words.fateButtons.drop),
        button("diary-next", words.leave),
      ];
      // Without a model, nobody could tell what a typed answer means here.
      placeholder = host.model() ? words.field : undefined;
    } else if (part === "first") {
      now.choices = choicesOf(now);
      question = words.askFirst;
      buttons = [
        ...now.choices.map(({ text }, index) => button(choiceActions[index]!, short(text))),
        button("diary-next", words.undecided),
      ];
    } else {
      const empty = isEmpty(draft);
      question = empty ? words.reviewEmpty : words.review;
      placeholder = host.model() && !empty ? words.reviewField : words.wordField;
      buttons = empty
        ? [button("diary-discard", words.end)]
        : [
            button("diary-keep", words.keep),
            button("diary-edit", words.edit),
            button("diary-discard", words.discard),
          ];
    }

    now.question = question;
    const shown = part === "review" && !isEmpty(draft) ? `\n\n${read(now)}` : "";
    host.ask(
      episode,
      `${lead === "" ? "" : `${lead}\n`}${question}${shown}`,
      [...buttons, close],
      placeholder === undefined
        ? undefined
        : { placeholder, ...(value === undefined ? {} : { value }) },
    );

    // The other questions can hold what the user said, which is not for the decision model.
    const plain = { done: words.askDone, undone: words.askUndone, fate: words.askUndone };

    return reaction({ ...plain, first: words.askFirst, review: words.review }[part]);
  }

  /** The diary as the user reads it before it is kept, with what keeping it does to the tasks. */
  function read({ draft }: Evening): string {
    const effect = (task: string | undefined, fate: Fate | "done") =>
      task === undefined || (fate !== "done" && fate !== "drop")
        ? ""
        : isOwnId(task)
          ? fate === "done"
            ? words.willFinish
            : words.willRemove
          : words.willStay;
    const marked: DiaryDraft = {
      ...draft,
      done: draft.done.map((d) => ({ text: d.text + (d.task ? effect(d.task, "done") : "") })),
      undone: draft.undone.map(({ text, fate }) => ({ text, ...(fate ? { fate } : {}) })),
    };

    return sectionsOf(marked, host.locale)
      .map(({ title, lines }) => {
        const all =
          title === words.undoneTitle
            ? lines.map((l, index) => {
                const { task, fate } = draft.undone[index]!;
                return l + (fate ? effect(task, fate) : "");
              })
            : lines;

        return `${title}\n${all.map((l) => `・${l}`).join("\n")}`;
      })
      .join("\n");
  }

  /** Up to three things to start with tomorrow: what was moved there, then what seien would ask for. */
  function choicesOf({ draft, open }: Evening): DiaryItem[] {
    const moved = draft.undone.filter(({ fate }) => fate === "tomorrow" || fate === "smaller");
    const gone = new Set([
      ...draft.done.map(({ task }) => task),
      ...draft.undone.filter(({ fate }) => fate === "drop").map(({ task }) => task),
      ...moved.map(({ task }) => task),
    ]);
    let left = open.filter(({ id }) => !gone.has(id));
    const choices: DiaryItem[] = moved.map(({ text, task }) => ({
      text,
      ...(task ? { task } : {}),
    }));

    while (choices.length < mostChoices) {
      const next = pickTask(left, {}, new Date());

      if (!next) {
        break;
      }

      choices.push({ text: toLine(next.title), task: next.id });
      left = left.filter((task) => task !== next);
    }

    return choices.slice(0, mostChoices);
  }

  /** Stays with what the user just said. The next question waits until they want to go on. */
  function stayWith(now: Evening, line: string): Reaction {
    now.question = line;
    now.lastAt = Date.now();
    host.ask(now.episode, line, [button("diary-next", words.goOn), close], {
      placeholder: words.field,
    });

    return reaction(words.askDone);
  }

  /** Goes on to the next question that is still open. */
  function goOn(now: Evening, lead = ""): Reaction {
    const { part, draft, settled } = now;

    if (part === "done") {
      return askFor(now, "undone", lead);
    }

    if (part === "undone" || part === "fate") {
      const next =
        settled.size < mostFates
          ? draft.undone.find(({ text, fate }) => fate === undefined && !settled.has(text))
          : undefined;

      if (next) {
        settled.add(next.text);
        now.about = next.text;

        return askFor(now, "fate", lead);
      }

      return askFor(now, draft.first ? "review" : "first", lead);
    }

    return askFor(now, "review", lead);
  }

  /** The open task with this title, or a word of it that fits no other. */
  function taskNamed(open: readonly CoachTask[], text: string): CoachTask | undefined {
    const plain = (value: string) => value.normalize("NFKC").replaceAll(/\s+/g, "").toLowerCase();
    const found = open.filter(({ title }) => plain(title) === plain(text));

    return found.length === 1 ? found[0] : undefined;
  }

  /** Puts the answer into the diary as it stands, where the question was heading. */
  function putDown(now: Evening, answer: string): void {
    const { draft, part, open } = now;
    const text = toLine(answer);

    if (text === "") {
      return;
    }

    const task = taskNamed(open, text)?.id;
    const item = { text, ...(task === undefined ? {} : { task }) };

    if (part === "done") {
      draft.done.push(item);
    } else if (part === "undone") {
      draft.undone.push(item);
    } else if (part === "first") {
      draft.first = item;
    } else {
      draft.words.push({ text });
    }
  }

  const holdsNothing = (change: DiaryChange) =>
    change.done.length +
      change.undone.length +
      change.words.length +
      change.decide.length +
      change.remove.length ===
      0 && change.first === undefined;

  /** Writes the file. Throws when that fails, with nothing changed. */
  function write({ day, draft, episode }: Evening): string {
    const file = host.diary.keep(day, draft, new Date());
    episode.record("diary-kept", { day, draft });

    return file;
  }

  /** Does to the tasks what the diary says about them. */
  function settleTasks({ draft, episode }: Evening): void {
    const now = new Date();
    const dayStart = nextDayStart(now);
    const morning = new Date(dayStart.getTime() + morningHours * 60 * 60_000);
    const isOpen = (id: string) => host.tasks.open().some((task) => task.id === id);

    /** The task of an item, put on seien's own list when it has none. */
    function idOf(item: DiaryItem): string {
      if (item.task !== undefined) {
        return item.task;
      }

      const task = { title: toTitle(item.text), dueDate: null, priority: "none" as const };
      host.tasks.change([{ kind: "add", task }]);
      const { id } = host.tasks.open().at(-1)!;
      episode.record("tasks-changed", { by: "the diary", changes: [{ kind: "add", id, task }] });

      return id;
    }

    function change(kind: "finish" | "remove", id: string): void {
      if (isOwnId(id) && isOpen(id)) {
        host.tasks.change([{ kind, id }]);
        episode.record("tasks-changed", { by: "the diary", changes: [{ kind, id }] });
      }
    }

    for (const { task } of draft.done) {
      if (task !== undefined) {
        change("finish", task);
      }
    }

    const ids = new Map<string, string>();

    for (const item of draft.undone) {
      if (item.fate === "drop") {
        if (item.task !== undefined) {
          change("remove", item.task);
        }
      } else if (item.fate !== undefined) {
        const id = idOf(item);
        ids.set(item.text, id);
        host.putOff(id, morning, { first: false, small: item.fate === "smaller" });
      }
    }

    if (draft.first) {
      const { text, task } = draft.first;
      const same = draft.undone.find((u) => u.text === text || (task && u.task === task));
      const id = (same && ids.get(same.text)) ?? idOf(draft.first);
      host.putOff(id, dayStart, { first: true, small: same?.fate === "smaller" });
    }
  }

  /** The user is content with the diary: keeps it, and sets the tasks up for tomorrow. */
  function keep(now: Evening, edit: boolean): Reaction {
    const { episode, draft } = now;

    try {
      written = write(now);
    } catch (error) {
      console.warn("Failed to write the diary", error);
      episode.record("failed", { what: "write the diary", error });

      return askFor(now, "review", words.notKept);
    }

    evening = undefined;
    host.learn(now.said);
    let line = draft.first ? words.kept(draft.first.text) : words.keptOnly;

    try {
      settleTasks(now);
    } catch (error) {
      console.warn("Failed to set up tomorrow's tasks", error);
      episode.record("failed", { what: "set up tomorrow's tasks", error });
      line = `${words.keptOnly}\n${common.listFailed}`;
    }

    host.tell(episode, line, [...(edit ? [] : [button("diary-open", words.openFile)]), close]);

    if (edit) {
      host.open(written);
    }

    return reaction(words.keptOnly);
  }

  function end(reason: string): void {
    const now = evening;
    evening = undefined;
    offered = undefined;

    if (!now) {
      return;
    }

    if (now.pending !== undefined) {
      putDown(now, now.pending);
      const { day, question, pending } = now;
      now.said.push({ at: new Date().toISOString(), diary: day, asked: question, user: pending });
    }

    if (!now.answered || isEmpty(now.draft)) {
      now.episode.record("diary-left", { reason });
      return;
    }

    // The tasks stay as they are: the user has not looked over what the diary says about them.
    try {
      write(now);
      host.learn(now.said);
      now.episode.record("diary-left", { reason, kept: true });
    } catch (error) {
      console.warn("Failed to write the diary", error);
      now.episode.record("failed", { what: "write the diary", error });
    }
  }

  async function start(day: string): Promise<void> {
    offered = undefined;
    const episode = host.log.episode();
    episode.record("diary-started", { day });

    await host.exclusively(episode, async (stale) => {
      host.think();
      const open = await host.openTasks(episode);

      if (stale()) {
        return undefined;
      }

      evening = {
        day,
        episode,
        draft: { done: known(day), undone: [], words: [] },
        open,
        part: "done",
        question: "",
        settled: new Set(),
        said: [],
        choices: [],
        answered: false,
        lastAt: Date.now(),
      };

      return askFor(evening, "done");
    });
  }

  return {
    active: () => evening !== undefined || offered !== undefined,
    started: () => evening !== undefined,
    end,

    giveWay() {
      if (evening) {
        delete evening.pending;
        evening.said = [];
        end("the user may be in danger");
      }
    },

    start: () => start(diaryDay(new Date())),

    offer() {
      const episode = host.log.episode();
      offered = diaryDay(new Date());
      episode.record("diary-offered", { day: offered });
      const buttons = [button("diary-start", words.begin), button("diary-skip", words.skip), close];
      void host.exclusively(episode, async () => {
        host.ask(episode, words.offer, buttons);

        return reaction(words.offer);
      });
    },

    expire(now) {
      if (offered !== undefined && offered !== diaryDay(now)) {
        offered = undefined;
        host.hide();
      } else if (evening && now.getTime() - evening.lastAt >= silenceMs) {
        end("the user was silent for a while");
        host.hide();
      }
    },

    async answer(action) {
      if (action === "diary-start" && offered !== undefined) {
        await start(offered);
        return;
      }

      if (action === "diary-skip" && offered !== undefined) {
        offered = undefined;
        host.hide();
        return;
      }

      if (action === "diary-open" && written !== undefined) {
        host.open(written);
        host.hide();
        return;
      }

      const now = evening;

      if (!now) {
        return;
      }

      const { episode, part, draft } = now;
      episode.record("answered", { answer: action, part });

      if (part === "review" && action === "diary-discard") {
        evening = undefined;
        episode.record("diary-left", { reason: "the user did not want to keep it" });
        host.tell(episode, words.goodNight, [close]);
        return;
      }

      now.answered = true;
      await host.exclusively(episode, async () => {
        if (part === "review") {
          if (action === "diary-next") {
            return askFor(now, "review");
          }

          return action === "diary-keep" || action === "diary-edit"
            ? keep(now, action === "diary-edit")
            : undefined;
        }

        const fate = fateActions[action];
        const choice = now.choices[(choiceActions as readonly string[]).indexOf(action)];

        if (part === "fate" && fate) {
          const about = draft.undone.find(({ text }) => text === now.about);

          if (about) {
            about.fate = fate;
          }
        } else if (part === "first" && choice) {
          draft.first = choice;
        } else if (action !== "diary-next") {
          return undefined;
        }

        return goOn(now);
      });
    },

    async heard(text) {
      const now = evening;

      if (!now) {
        return false;
      }

      const { episode, part, question: asked } = now;
      let worried = false;
      const model = host.model();
      episode.record("heard", { text, part });
      now.answered = true;
      now.pending = text;
      now.lastAt = Date.now();

      await host.exclusively(episode, async (stale) => {
        let change: DiaryChange | undefined;

        if (model) {
          host.think();

          try {
            change = await writeDiary({
              ...model,
              question: now.question,
              answer: text,
              draft: now.draft,
              open: now.open,
              locale: host.locale,
              now: new Date(),
              notes: host.notes(),
              fetch: episode.fetch(logName(model)),
            });
          } catch (error) {
            console.warn("The model did not write the diary; keeping the user's words", error);
            episode.record("default-line", { reason: "the model failed", error });
          }

          // The end of the talk has already put the answer down.
          if (stale() || evening !== now) {
            return undefined;
          }
        }

        if (change?.worried) {
          worried = true;

          return undefined;
        }

        delete now.pending;
        now.said.push({
          at: new Date().toISOString(),
          diary: now.day,
          asked,
          user: text,
          ...(change ? { avatar: change.reply } : {}),
        });

        // What the model made up is not in the diary, but what the user said has to be.
        if (change && !(change.invented && holdsNothing(change))) {
          now.draft = changeDiary(now.draft, change);
        } else {
          putDown(now, text);
        }

        now.lastAt = Date.now();

        return change?.stay ? stayWith(now, change.reply) : goOn(now, change?.reply);
      });

      return worried;
    },
  };
}
