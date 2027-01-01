import type { BubbleAction, BubbleView } from "../shared/bubble-api";
import type { ActivityLog, Episode } from "./activity-log";
import { type CoachEvent, type Locale, pickTask, wordsFor } from "./coach";
import {
  type Deeds,
  type Diary,
  type DiaryDraft,
  type DiaryItem,
  diaryDay,
  isEmpty,
  nextDayStart,
  sectionsOf,
} from "./diary";
import { changeDiary, changeList, type DiaryChange, toLine, writeDiary } from "./diary-writer";
import type { TalkEntry } from "./material";
import { type Llm, logName } from "./llm";
import type { Notes } from "./memory";
import { isOwnId, type TaskList, toTitle } from "./task-list";
import type { CoachTask } from "./tasks";

/** The questions of the evening, in this order. What becomes of the tasks is not among them. */
type Part = "done" | "undone" | "review";

type Evening = {
  day: string;
  episode: Episode;
  draft: DiaryDraft;
  /** The user's open tasks when the talk began. */
  open: CoachTask[];
  part: Part;
  /** What was asked last, for the model to understand the answer. */
  question: string;
  /** What the user asked to have on their list. */
  list: DiaryItem[];
  /** The user told something painful, so that no task has a place after it. */
  hard: boolean;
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
  /** Keeps the task out of the asks until then; with `first`, it comes first at that time. */
  putOff(id: string, until: Date, first: boolean): void;
  /** Opens the file in the user's editor. */
  open(file: string): void;
  /** Remembers what the user said, if they want that. */
  learn(said: readonly (TalkEntry & { diary: string })[]): void;
};

export type DiaryTalk = {
  /** Offers to write the diary. */
  offer(): void;
  start(): Promise<void>;
  /** Whether the bubble belongs to the diary now, or to the question after it. */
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

const silenceMs = 30 * 60_000;

/** How long after the day's start the other tasks for tomorrow may come up: at 9, as after "later". */
const morningHours = 4;

/** The evening talk in which seien writes the user's diary with them. */
export function createDiaryTalk(host: DiaryHost): DiaryTalk {
  const words = wordsFor(host.locale).diary;
  const common = wordsFor(host.locale);
  let evening: Evening | undefined;
  /** The day of an offer the user has not answered. */
  let offered: string | undefined;
  /** The question after the diary: whether to come back to these tasks tomorrow. */
  let asking: { episode: Episode; tasks: CoachTask[]; at: number } | undefined;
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
    let placeholder: string = words.field;

    if (part === "done") {
      question =
        draft.done.length > 0 ? words.askMore(draft.done.map((d) => d.text)) : words.askDone;
      buttons = [button("diary-next", draft.done.length > 0 ? words.noMore : words.nothing)];
    } else if (part === "undone") {
      question = words.askUndone;
      buttons = [button("diary-next", words.nothing)];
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
    host.ask(episode, `${lead === "" ? "" : `${lead}\n`}${question}${shown}`, [...buttons, close], {
      placeholder,
      ...(value === undefined ? {} : { value }),
    });

    // The other questions can hold what the user said, which is not for the decision model.
    return reaction({ done: words.askDone, undone: words.askUndone, review: words.review }[part]);
  }

  /** The diary as the user reads it before it is kept. */
  const read = ({ draft }: Evening) =>
    sectionsOf(draft, host.locale)
      .map(({ title, lines }) => `${title}\n${lines.map((l) => `・${l}`).join("\n")}`)
      .join("\n");

  /** Stays with what the user just said. The next question waits until they want to go on. */
  function stayWith(now: Evening, line: string): Reaction {
    now.question = line;
    now.lastAt = Date.now();
    host.ask(now.episode, line, [button("diary-next", words.goOn), close], {
      placeholder: words.field,
    });

    return reaction(words.askDone);
  }

  const goOn = (now: Evening, lead = ""): Reaction =>
    askFor(now, now.part === "done" ? "undone" : "review", lead);

  /** The open task with exactly this title. */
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
    } else {
      draft.words.push({ text });
    }
  }

  const holdsNothing = (change: DiaryChange) =>
    change.done.length +
      change.undone.length +
      change.words.length +
      change.list.length +
      change.remove.length ===
    0;

  /** Writes the file. Throws when that fails, with nothing changed. */
  function write({ day, draft, episode }: Evening): string {
    const file = host.diary.keep(day, draft, new Date());
    episode.record("diary-kept", { day, draft });

    return file;
  }

  /** Brings the list in line with what the user told, and says what it did. */
  function settleTasks({ draft, list, open, episode }: Evening): string[] {
    const isOpen = (id: string) => host.tasks.open().some((task) => task.id === id);
    const told = new Set(draft.done.map(({ task }) => task));
    const finished = open.filter(({ id }) => told.has(id) && isOwnId(id) && isOpen(id));
    const elsewhere = open.filter(({ id }) => told.has(id) && !isOwnId(id));
    const titles = new Set(host.tasks.open().map(({ title }) => title));
    const added = [...new Set(list.map(({ text }) => toTitle(text)))].filter((t) => !titles.has(t));
    const changes = [
      ...finished.map(({ id }) => ({ kind: "finish" as const, id })),
      ...added.map((title) => ({
        kind: "add" as const,
        task: { title, dueDate: null, priority: "none" as const },
      })),
    ];

    if (changes.length > 0) {
      host.tasks.change(changes);
      episode.record("tasks-changed", { by: "the diary", changes });
    }

    return [
      ...(finished.length > 0 ? [words.finished(finished.map(({ title }) => title))] : []),
      ...(elsewhere.length > 0 ? [words.elsewhere(elsewhere.map(({ title }) => title))] : []),
      ...(added.length > 0 ? [words.listed(added)] : []),
    ];
  }

  /** The open tasks that the user said are not finished, the most pressing one first. */
  function unfinished({ draft, open }: Evening): CoachTask[] {
    const done = new Set(draft.done.map(({ task }) => task));
    const told = new Set(draft.undone.map(({ task }) => task));
    const ownOpen = new Set(host.tasks.open().map(({ id }) => id));
    let left = open.filter(
      ({ id }) => told.has(id) && !done.has(id) && (!isOwnId(id) || ownOpen.has(id)),
    );
    const sorted: CoachTask[] = [];

    for (let next = pickTask(left, {}, new Date()); next; next = pickTask(left, {}, new Date())) {
      sorted.push(next);
      left = left.filter((task) => task !== next);
    }

    return sorted;
  }

  /** The user said whether they want to hear of these tasks tomorrow. */
  function planTomorrow(tasks: readonly CoachTask[], wanted: boolean): string {
    const dayStart = nextDayStart(new Date());

    if (!wanted) {
      const dayAfter = nextDayStart(dayStart);

      for (const { id } of tasks) {
        host.putOff(id, dayAfter, false);
      }

      return words.willNotAsk;
    }

    const morning = new Date(dayStart.getTime() + morningHours * 60 * 60_000);
    // Only one comes by itself. The others are free again after that, like any task.
    tasks.forEach(({ id }, index) =>
      host.putOff(id, index === 0 ? dayStart : morning, index === 0),
    );

    return words.willAsk(tasks[0]!.title);
  }

  /** The user is content with the diary: keeps it, and only then turns to the tasks. */
  function keep(now: Evening, edit: boolean): Reaction {
    const { episode } = now;

    try {
      written = write(now);
    } catch (error) {
      console.warn("Failed to write the diary", error);
      episode.record("failed", { what: "write the diary", error });

      return askFor(now, "review", words.notKept);
    }

    evening = undefined;
    host.learn(now.said);
    const lines: string[] = [words.kept];
    const left = now.hard ? [] : unfinished(now);

    try {
      lines.push(...settleTasks(now));
    } catch (error) {
      console.warn("Failed to change the tasks", error);
      episode.record("failed", { what: "change the tasks after the diary", error });
      lines.push(common.listFailed);
    }

    if (left.length > 0) {
      asking = { episode, tasks: left, at: Date.now() };
      lines.push(words.askTomorrow(left.map(({ title }) => title)));
      host.ask(episode, lines.join("\n"), [
        button("diary-tomorrow", words.tomorrow),
        button("diary-not-tomorrow", words.notTomorrow),
        close,
      ]);
    } else {
      host.tell(episode, lines.join("\n"), [
        ...(edit ? [] : [button("diary-open", words.openFile)]),
        close,
      ]);
    }

    if (edit) {
      host.open(written);
    }

    return reaction(words.kept);
  }

  function end(reason: string): void {
    const now = evening;
    evening = undefined;
    offered = undefined;
    asking = undefined;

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
    asking = undefined;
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
        list: [],
        hard: false,
        said: [],
        answered: false,
        lastAt: Date.now(),
      };

      return askFor(evening, "done");
    });
  }

  return {
    active: () => evening !== undefined || offered !== undefined || asking !== undefined,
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
      } else if (asking && now.getTime() - asking.at >= silenceMs) {
        asking = undefined;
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

      if (asking && (action === "diary-tomorrow" || action === "diary-not-tomorrow")) {
        const { episode, tasks } = asking;
        asking = undefined;
        episode.record("answered", { answer: action, tasks: tasks.map(({ id }) => id) });
        let line: string;

        try {
          line = planTomorrow(tasks, action === "diary-tomorrow");
        } catch (error) {
          console.warn("Failed to plan tomorrow", error);
          episode.record("failed", { what: "plan tomorrow", error });
          line = common.listFailed;
        }

        host.tell(episode, line, [button("diary-open", words.openFile), close]);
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

      const { episode, part } = now;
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

        return action === "diary-next" ? goOn(now) : undefined;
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
              list: now.list,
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
          now.list = changeList(now.list, change);
        } else {
          putDown(now, text);
        }

        now.hard ||= change?.stay === true;
        now.lastAt = Date.now();

        return change?.stay ? stayWith(now, change.reply) : goOn(now, change?.reply);
      });

      return worried;
    },
  };
}
