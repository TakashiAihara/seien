import { type Guide, setupOf } from "./guide";
import type { BrowserWindow } from "electron";

import type { BubbleAction, BubbleView } from "../shared/bubble-api";
import type { Performance } from "../shared/performance";
import type { TaskChange } from "../shared/tasks-api";
import type { ActivityLog, Episode } from "./activity-log";
import type { Bubble } from "./bubble";
import {
  activeSnoozes,
  type CoachEvent,
  defaultPerformance,
  laterChoices,
  type Locale,
  pickTask,
  shortTitle,
  wordsFor,
} from "./coach";
import { createConversation } from "./conversation";
import { type Moment, type Verdict, decidePerformance, deciderOf, judgeMoment } from "./decider";
import { soundsUnsafe } from "./care";
import { createDayPicks, mostPicks, tasksNamed, type Today } from "./day-picks";
import { type DayPlan, planOf, spokenTitle } from "./day-plan";
import { type Deeds, defaultDiaryAt, type Diary, diaryDay, isPast, nextDayStart } from "./diary";
import { createDiaryTalk } from "./diary-talk";
import { asksPerDay, goesWell, laterMinutes, type Pace, paceOf } from "./pace";
import { inCall, inQuietHours, pausedUntil } from "./quiet";
import type { Foreground } from "./foreground";
import { type History, summarize } from "./history";
import type { Agenda, Appointment } from "./appointments";
import { createKaneoSource } from "./kaneo";
import {
  defaultLlmModel,
  failureOf,
  type GotDone,
  describeLook,
  type Llm,
  logName,
  type OtherTools,
  pickMoment,
  pickPerformance,
  type Step,
  talkContext,
  writeAsk,
  writeCheer,
  writeReply,
  writeStep,
} from "./llm";
import type { Look } from "./look";
import { type Mail, type Mailbox, mailOf, type Notice } from "./mail";
import type { MaterialStore, ReactionAnswer } from "./material";
import type { Memory, NoteChange, Notes } from "./memory";
import type { Presence } from "./presence";
import { freshest } from "./principles";
import type { Secrets } from "./secrets";
import type { CoachSettings, Settings } from "./settings";
import { isOwnId, type TaskList, toTitle } from "./task-list";
import type { ExtensionStore } from "./extension-store";
import type { McpTool, Toolbox, ToolResult } from "./mcp";
import type { Talks } from "./talks";
import { type CoachTask, combineSources, type TaskSource } from "./tasks";
import type { UsableSkill } from "./plugin-host";
import { isToolId, type Reading, type ToolTasks } from "./tool-tasks";

/** The model the user set up to write what the avatar says. */
export function writerOf(coach: CoachSettings | undefined, secrets: Secrets): Llm | undefined {
  const apiKey = secrets.llm;

  return apiKey || coach?.llmUrl
    ? {
        api: coach?.llmApi,
        url: coach?.llmUrl,
        apiKey,
        model: coach?.llmModel ?? defaultLlmModel,
        name: coach?.name,
        instructions: coach?.instructions,
      }
    : undefined;
}

export const defaultIntervalMinutes = 60;
export const defaultTogetherMinutes = 25;
/** How much longer the avatar stays when the user wants to go on. */
const moreMinutes = 15;
/** How soon after start the first ask comes. */
const firstAskDelayMs = 15_000;
/** After this long without a word, a talk can be interrupted for an appointment. */
const talkPauseMs = 2 * 60_000;
/** How long the word about an appointment stays. */
const reminderStaysMs = 2 * 60_000;
/** How long the word about a mail stays. Nobody has to answer it. */
const mailStaysMs = 5 * 60_000;
const checkEveryMs = 60_000;
/** Right after an ask, nothing else comes up by itself. */
const quietAfterAskMs = 5 * 60_000;
/** How long after a task, a call or an appointment the user is taken to be between two things. */
const breakLastsMs = 15 * 60_000;
/** Someone who touched the keyboard or the mouse within this time is in the middle of something. */
const workingWithinSeconds = 2 * 60;
/** How long the bubble offers the times to ask again. */
const choiceEndsAfterMs = 60_000;
/** Below this, the decision model is unsure enough to be told what the user is doing. */
const sureFrom = 0.6;
/** After this long without a word, a conversation no longer holds back the periodic asks. */
const talkEndsAfterMs = 10 * 60_000;

/** Such as "1月1日 9:00", in the user's time zone. */
const untilFormat: Intl.DateTimeFormatOptions = {
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

/**
 * What set an ask off: the clock, the decision model finding the moment right, a time the user chose
 * after "later", the tray menu, or kaneo having just been connected.
 */
type Approval = "allow" | "always" | "refuse";

/** How long the user has to say whether a tool may be used. */
const approvalMs = 2 * 60_000;

/** The user closed the talk while a tool was in use. */
class Abandoned extends Error {}

/** What a tool is about to get, one line for each part, for the user to look over. */
function describeInput(input: unknown): string[] {
  const parts = Object.entries((input ?? {}) as Record<string, unknown>);

  return parts.map(([name, value]) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);

    return `${name}: ${text.length > 500 ? `${text.slice(0, 500)}…` : text}`;
  });
}

export type AskTrigger = "timer" | "morning" | "judged" | "promised" | "tray" | "connected";

export type CoachController = {
  /** Asks for a task now. When the user set it off, it also says when it has nothing to ask. */
  askNow(trigger: AskTrigger): Promise<void>;
  /** Handles a button of the view with this id; buttons of an earlier view do nothing. */
  answer(viewId: number, action: BubbleAction): Promise<void>;
  /** Shows that the avatar is listening, next to the open question if there is one. */
  openTalk(): void;
  /** Whether seien is working along with the user right now. */
  isTogether(): boolean;
  /** Answers what the user said in the view with this id. */
  talk(viewId: number, text: string): Promise<void>;
  /**
   * Says something that has nothing to do with tasks, with a button if there is something to agree to.
   * False when the bubble is in use, the user is away or something fills the screen; `manual` says it
   * all the same, because the user is waiting for it.
   */
  announce(
    text: string,
    options: { button?: { label: string; press: () => void }; manual?: boolean },
  ): Promise<boolean>;
  /** The user ticked a task off in the list, so this is a moment between two things. */
  noteFinished(): void;
  /** Writes the day's diary with the user. */
  startDiary(): Promise<void>;
  /** Asks which tasks the user chooses for today. */
  pickToday(): Promise<void>;
  /** Leaves the user in peace for an hour or until the next day. */
  pause(how: "hour" | "day"): Promise<void>;
  /** Ends that, and speaks up again. */
  resume(): Promise<void>;
  /** Drops the open question and any ask under way, because tasks now come from another place. */
  reset(): void;
  /** Starts the periodic asks. */
  start(): void;
  stop(): void;
};

/** `paused` is the end of the quiet the user asked for; `asleep` also counts the quiet hours. */
export type Quiet = { paused?: Date; asleep: boolean };

/** The open question, with the place its task came from: the answer goes back there. */
type Question = {
  task: CoachTask;
  line: string;
  source: TaskSource;
  episode: Episode;
  /** The tiny steps asked for since the task was too much at once. */
  steps: Step[];
  /** When it was asked, or last asked for a step. */
  at: number;
  /** The model saw the user's screen when it wrote the line. */
  saw: boolean;
};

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
  /** What the memory grows from. */
  material: Pick<MaterialStore, "heard" | "reacted">;
  /** What was said in earlier talks. */
  talks: Pick<Talks, "add" | "search" | "summary">;
  /** The tasks seien keeps itself. */
  tasks: TaskList;
  /** The tools of other programs, and which of them need no question first. */
  toolbox: Pick<Toolbox, "tools" | "call">;
  permissions: Pick<ExtensionStore, "permissions" | "setFree" | "taskPlace">;
  /** The tasks that are read with those tools. */
  toolTasks: ToolTasks;
  /** Instructions for kinds of work, from the plugins that are on. */
  skills: () => UsableSkill[];
  /** How the avatar noted that some kinds of work get done with this user. */
  ways: () => UsableSkill[];
  history: History;
  diary: Diary;
  /** What got done today, for the diary. */
  deeds: Deeds;
  /** Opens a file in the user's editor. */
  openFile: (file: string) => void;
  presence: () => Presence;
  foreground: () => Promise<Foreground | undefined>;
  /** What the user's calendar says of the time. */
  agenda: Pick<Agenda, "near" | "minutesToNext" | "today" | "soon"> & {
    /** Whether there is a calendar, even when the user does not want to go by it. */
    connected(): boolean;
  };
  /** The mail that waits for an answer, and where the user reads it. */
  mail: Pick<
    Mailbox,
    "next" | "told" | "later" | "settle" | "unwanted" | "answerFor" | "isKnown"
  > & {
    /** Opens the list of all that came in. */
    openList(): void;
    /** Whether the user lets seien see who wrote to them. */
    connected(): boolean;
    open(mail: Mail): void;
    openPage(address: string): void;
    /** Asks the sender of a newsletter to stop it. False when they did not take it. */
    unsubscribe(address: string): Promise<boolean>;
  };
  /** Looks at the window in front, if the user allows that; it may fail. */
  look: () => Promise<Look | undefined>;
  log: ActivityLog;
  /** How seien is used, for when the user asks. */
  guide: Guide;
  /** Such as "0.1.0". */
  version: string;
  /** Told every minute, and when it changes, whether seien leaves the user in peace. */
  onQuiet?: (state: Quiet) => void;
  locale: Locale;
  createSource?: typeof createKaneoSource;
}): CoachController {
  const words = wordsFor(options.locale);
  const createSource = options.createSource ?? createKaneoSource;
  let question: Question | undefined;
  /** What the button of an announcement does, and in which view it is. */
  let announced: { viewId: number; press: () => void } | undefined;
  /** Put off, while the user may still choose until when; kaneo gets its comment after that. */
  let deferred:
    | { question: Question; times: ReturnType<typeof laterChoices>; timer: NodeJS.Timeout }
    | undefined;
  let viewId = 0;
  /** The question whether a tool may be used, while it is open. */
  let approval: { viewId: number; decide: (answer: Approval) => void } | undefined;
  /** Stops the tool that is running. */
  let running: AbortController | undefined;
  /** The view that asks what the user wants to do. */
  let planView: number | undefined;
  const conversation = createConversation();
  /** The bubble belongs to a conversation: it listens, or an answer is on its way. */
  let talking = false;
  let lastTalkAt = 0;
  /** An ask is being prepared or an answer recorded; neither may start during the other. */
  let busy = false;
  /** The decision model is being asked about the moment. The user can still do anything. */
  let judging = false;
  /** Why seien kept quiet at the last look at the screen, if it did. */
  let heldBack: string | undefined;
  /** Counts how often work was abandoned, so that work can tell that it no longer applies. */
  let generation = 0;
  let abandonedBecause = "";
  let reactions = 0;
  let lastAskAt = 0;
  let lastCheerAt = 0;
  /** When it was last quiet because the user wants that. The time to the next ask counts from here. */
  let quietAt = 0;
  /** The day a line by seien itself last came with the days from the diary. */
  let thoughtOfDaysOn: string | undefined;
  /** The user is working on the open question's task, and the avatar keeps quiet until then. */
  let togetherUntil: number | undefined;
  /** The last lines it asked with, the newest at the end. */
  let lately: string[] = [];
  /** The last ways it praised, without the task, the newest at the end. */
  let praised: string[] = [];
  /** What the bubble shows, or showed last. */
  let lastShown: Omit<BubbleView, "id"> | undefined;
  let shownAt = 0;
  /** What made way for the word about an appointment, and would otherwise be lost. */
  let setAside:
    | { by: number; view: Omit<BubbleView, "id">; asksForPlan: boolean; ofDiary: boolean }
    | undefined;
  /** The mail the bubble speaks of, or last spoke of. */
  let mailShown: { viewId: number; notice: Notice; episode: Episode } | undefined;
  let lastMailAt = 0;
  /** When the user last finished something: a task, a call or an appointment. */
  let finishedAt = 0;
  /** Whether mail was held back last time, because the user was in the middle of something. */
  let mailHeldBack = false;
  /** The appointments that the user was told of just before they start. */
  const announcedNext = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let firstTimer: NodeJS.Timeout | undefined;

  const remembers = () => options.settings.coach?.remembers !== false;

  const diary = createDiaryTalk({
    locale: options.locale,
    log: options.log,
    diary: options.diary,
    deeds: options.deeds,
    tasks: options.tasks,
    model: () => llm(),
    notes: () => notes(),
    learn(said) {
      if (!learnsFromDiary() || resting()) {
        return;
      }

      for (const entry of said.filter(({ user }) => !soundsUnsafe(user))) {
        options.talks.add(entry);
        options.material.heard(entry);
      }
    },
    exclusively: (episode, work) => exclusively(episode, work),
    think: () => think(),
    hide: () => options.bubble().hide(),
    open: options.openFile,

    async openTasks(episode) {
      try {
        return await source(episode, "never").openTasks();
      } catch (error) {
        console.warn("Failed to read tasks", error);
        episode.record("failed", { what: "read the tasks", error });

        return options.tasks.openTasks();
      }
    },

    ask(episode, text, buttons, field) {
      const input = field && { ...field, send: words.sendButton };
      show({ text, buttons, ...(input ? { input } : {}) });
      talking = true;
      lastTalkAt = Date.now();
      episode.record("said", { text, buttons: buttons.map((button) => button.label) });
    },

    tell: (episode, text, buttons) => say(episode, text, buttons, 20_000),

    putOff: (id, until, first) => snooze({ id }, until, first),
  });

  const picks = createDayPicks({
    locale: options.locale,
    snoozes: () => options.settings.coach?.snoozes ?? {},

    ask(episode, { shown, text }, buttons, field) {
      show({ text: shown, buttons, input: { ...field, send: words.sendButton } });
      talking = true;
      lastTalkAt = Date.now();
      episode.record("said", { text, buttons: buttons.map((button) => button.label) });
    },

    choose: (tasks) => chooseToday(tasks.map(({ id }) => id)),
  });

  function chooseToday(left: string[]): void {
    (options.settings.coach ??= {}).today = { day: diaryDay(new Date()), left };
    saveQuietly();
  }

  /** What the user chose for this day, if they did. */
  function today(): Today | undefined {
    const chosen = options.settings.coach?.today;

    return chosen?.day === diaryDay(new Date()) ? chosen : undefined;
  }

  const isMorning = (now: Date) => now.getHours() >= 5 && now.getHours() < 12;

  /** Whether the next ask should be the question what the day is for: once a day, before noon. */
  function picksDue(now: Date): boolean {
    const coach = options.settings.coach;

    return (
      coach?.picks !== false && coach?.pickedOn !== diaryDay(now) && isMorning(now) && !today()
    );
  }

  /** What is on today, in words; undefined when seien does not know or should not say. */
  function planNow(now: Date): DayPlan | undefined {
    const tells = options.settings.coach?.tellsDay !== false;
    const appointments = tells ? options.agenda.today(now) : undefined;

    return appointments && planOf(appointments, now, options.locale);
  }

  const wasTold = (now: Date) => options.settings.coach?.toldDayOn === diaryDay(now);

  /** What is still to be told this morning. A day without appointments is no reason to speak up. */
  function planDue(now: Date): DayPlan | undefined {
    const plan = isMorning(now) && !wasTold(now) ? planNow(now) : undefined;

    return plan?.count ? plan : undefined;
  }

  function noteTold(plan: DayPlan | undefined, now: Date): void {
    if (!plan) {
      return;
    }

    (options.settings.coach ??= {}).toldDayOn = diaryDay(now);
    saveQuietly();
  }

  /** Tells the user what is on today, when there is nothing to choose with it. */
  function tellDay(episode: Episode, plan: DayPlan, now: Date): Reaction {
    const text = (day: string) => `${words.day.hello}${day}`;
    const start = { action: "day-start" as const, label: words.day.start };
    noteTold(plan, now);
    say(episode, text(plan.shown), [start, ...closeOnly()], undefined, undefined, text(plan.kept));

    return { event: "day", task: undefined, line: words.day.told };
  }

  /** Takes a finished task off the choice for today. True when it was the last one. */
  function finishPick(id: string): boolean {
    const chosen = today();

    if (!chosen?.left.includes(id)) {
      return false;
    }

    const open = new Set(options.tasks.open().map((task) => task.id));
    const left = chosen.left.filter(
      (other) => other !== id && (!isOwnId(other) || open.has(other)),
    );
    chosen.left = left;
    saveQuietly();

    return left.length === 0;
  }

  /** Notes how the user answered an ask, for the memory to grow from. */
  function learnFrom(asked: Question, answer: ReactionAnswer): void {
    if (!remembers()) {
      return;
    }

    const step = asked.steps.at(-1);
    // The user wrote the tasks on seien's own list. Any other may hold someone else's words, and so
    // may a line that came from looking at the screen.
    const own = isOwnId(asked.task.id) && !asked.saw;
    options.material.reacted({
      at: new Date().toISOString(),
      asked: step ? "step" : "task",
      answer,
      minutesUntilAnswer: Math.max(0, Math.round((Date.now() - asked.at) / 60_000)),
      ...(own ? { task: asked.task.title, line: step?.text ?? asked.line } : {}),
    });
  }

  const learnsFromDiary = () => remembers() && options.settings.coach?.learnsFromDiary !== false;

  /** What the avatar remembers, or undefined when the user turned that off. */
  function notes(): Notes | undefined {
    return remembers() ? withoutDiary(options.memory.known()) : undefined;
  }

  /** Leaves out the days the user told of for the diary, unless they may be used. */
  const withoutDiary = (known: Notes): Notes =>
    learnsFromDiary() ? known : { ...known, days: "" };

  /**
   * The same for a line that seien says by itself. It gets those days for one line a day at most, so
   * that they do not color everything it says.
   */
  function notesForLine(): Notes | undefined {
    const known = notes();
    const today = diaryDay(new Date());

    if (!known || known.days === "") {
      return known;
    }

    if (thoughtOfDaysOn === today) {
      return { ...known, days: "" };
    }

    thoughtOfDaysOn = today;

    return known;
  }

  /** Whether seien leaves the user alone until the next day, after they told it of danger. */
  const resting = () => Date.parse(options.settings.coach?.quietUntil ?? "") > Date.now();

  const paused = () => pausedUntil(options.settings.coach, new Date());

  /** Whether the user wants no word from seien right now, unless they turn to it. */
  const hushed = () =>
    paused() !== undefined || inQuietHours(options.settings.coach?.quietHours, new Date());

  function tellQuiet(): void {
    const until = paused();
    options.onQuiet?.({
      ...(until ? { paused: until } : {}),
      // It does not sleep while they talk, or after they told it that they are not well.
      asleep: hushed() && !resting() && !options.bubbleVisible(),
    });
  }

  /** The model that writes what the avatar says, or undefined when none is set up. */
  const llm = () => writerOf(options.settings.coach, options.secrets());

  /** Everywhere the tasks come from: seien's own list, and the programs the user connected. */
  function source(episode: Episode, reading: Reading): TaskSource {
    const sources: TaskSource[] = [options.tasks];
    const kaneo = options.settings.coach?.kaneo;
    const key = options.secrets().kaneo;

    if (kaneo && key) {
      sources.push(
        createSource({
          url: kaneo.url,
          projectId: kaneo.projectId,
          apiKey: key,
          // The board holds every task of the project; the ones that matter are recorded with the pick.
          fetch: episode.fetch("kaneo", { omitReads: true }),
        }),
      );
    }

    const model = llm();

    if (model && options.permissions.taskPlace() !== "") {
      sources.push(
        options.toolTasks.source({
          reading,
          model: { ...model, fetch: episode.fetch(logName(model)) },
          readers: async () => quietHandsFor(episode, await options.toolbox.tools()),
          async writers() {
            const started = generation;
            const tools = await options.toolbox.tools();

            return handsFor(episode, tools, () => started !== generation);
          },
        }),
      );
    }

    return combineSources(sources, (error) => {
      console.warn("Failed to read some of the tasks", error);
      episode.record("failed", { what: "read some of the tasks", error });
    });
  }

  /** The decision model, or undefined when it cannot be used. */
  const decider = () => deciderOf(options.settings.coach, options.secrets());

  /** The task to ask for, recorded with what there was to pick from. */
  function pick(episode: Episode, open: CoachTask[], now: Date): CoachTask | undefined {
    const snoozes = activeSnoozes(options.settings.coach?.snoozes ?? {}, now);
    const task = pickTask(open, snoozes, now, options.settings.coach?.promises, today()?.left);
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

    return task;
  }

  /** Looks at the window in front, and notes in the log that it did. Nothing depends on it. */
  async function look(episode: Episode, why: string): Promise<Look | undefined> {
    if (!options.settings.coach?.looks) {
      return undefined;
    }

    try {
      const seen = await options.look();

      if (seen) {
        episode.record("looked", { at: seen.app, why });
      }

      return seen;
    } catch (error) {
      console.warn("Could not look at the window in front", error);
      episode.record("failed", { what: "look at the window in front", error });

      return undefined;
    }
  }

  async function react(episode: Episode, { event, task, line }: Reaction): Promise<void> {
    const reaction = ++reactions;
    const perform = (chosen: Performance) => {
      const performance: Performance = {
        ...chosen,
        stance: chosen.stance ?? "any",
        quiet: event === "care" || event === "diary",
      };

      // The decision model can answer after the moment has passed.
      if (reaction === reactions && !options.avatar.isDestroyed()) {
        options.avatar.webContents.send("seien:perform", performance);
        options.bubble().setMood(performance.emotion);
        episode.record("performed", performance);
      }
    };

    // No model should have a chance to celebrate here, and none needs to know.
    if (event === "care") {
      perform(defaultPerformance.care);
      return;
    }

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

    const model = decider();

    if (!model) {
      episode.record("default-motion", { reason: "no key for the decision model" });
      perform(defaultPerformance[event]);
      return;
    }

    try {
      perform(
        await decidePerformance({
          ...model,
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
    setAside = undefined;
    lastShown = view;
    shownAt = Date.now();
    options.bubble().show({ id: viewId, ...view }, how);
  }

  function say(
    episode: Episode,
    text: string,
    buttons: BubbleView["buttons"],
    hideAfterMs?: number,
    saw?: string,
    /** What the log gets, when the text is for the user's eyes alone. */
    kept = text,
  ): void {
    show({ text, buttons, ...noteOf(saw) }, hideAfterMs === undefined ? {} : { hideAfterMs });
    episode.record("said", { text: kept, buttons: buttons.map((button) => button.label) });
  }

  /** Tells the user that the avatar looked at this app. */
  const noteOf = (saw: string | undefined) => (saw === undefined ? {} : { note: words.saw(saw) });
  const closeOnly = (): BubbleView["buttons"] => [{ action: "close", label: words.closeButton }];
  /** The answers to the open question: to the task, or to the step it was cut down to. */
  const answerButtons = (): BubbleView["buttons"] => {
    const later = { action: "later" as const, label: words.laterButton };
    const step = question?.steps.at(-1);

    if (step && step.outcome === undefined) {
      return [
        { action: "step-done", label: words.stepDoneButton },
        { action: "smaller", label: words.evenSmallerButton },
        later,
      ];
    }

    const start = {
      action: "start" as const,
      label: step?.outcome === "done" ? words.goOnButton : words.startButton,
    };

    return [
      // While they work on it already, there is nothing to start.
      ...(togetherUntil === undefined ? [start] : []),
      { action: "done", label: words.doneButton },
      step?.outcome === "done"
        ? { action: "next-step", label: words.nextStepButton }
        : { action: "smaller", label: words.smallerButton },
      later,
    ];
  };

  /** Says something and listens. The open question can still be answered with its buttons. */
  function sayAndListen(
    episode: Episode,
    text: string,
    how: {
      focus?: boolean;
      value?: string;
      saw?: string | undefined;
      placeholder?: string;
      /** What the log gets, when the text is for the user's eyes alone. */
      kept?: string;
    } = {},
  ): void {
    const buttons = [...(question ? answerButtons() : []), ...closeOnly()];
    const input = {
      placeholder: how.placeholder ?? words.talkField,
      send: words.sendButton,
      ...(how.value === undefined ? {} : { value: how.value }),
    };
    show({ text, buttons, input, ...noteOf(how.saw) }, { focus: how.focus === true });
    talking = true;
    lastTalkAt = Date.now();
    const said = how.kept ?? text;
    episode.record("said", { text: said, buttons: buttons.map((button) => button.label) });
  }

  /** Takes the open question away, so that no answer to it can arrive any more. */
  function withdraw(): void {
    void settle();
    togetherUntil = undefined;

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
    approval?.decide("refuse");
    running?.abort();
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
    picks.end();
    withdraw();
    const reading = manual ? "for the user" : "when old";
    const tasks = source(episode, reading);

    if (manual && llm() && options.permissions.taskPlace() !== "") {
      if (options.toolTasks.mustRead(reading)) {
        think(words.readingTasks);
      }
    }

    let open: CoachTask[];

    try {
      open = await tasks.openTasks();
    } catch (error) {
      console.warn("Failed to read tasks", error);
      episode.record("failed", { what: "read the tasks", error });

      if (stale()) {
        return undefined;
      }

      if (!manual) {
        const now = new Date();
        const plan = planDue(now);

        // The day is the same, whether its tasks could be read or not.
        return plan && tellDay(episode, plan, now);
      }

      say(episode, words.error, closeOnly());
      return { event: "error", task: undefined, line: words.error };
    }

    if (stale()) {
      return undefined;
    }

    const now = new Date();
    const plan = manual ? undefined : planDue(now);

    if (!manual && picksDue(now) && open.length > 0) {
      (options.settings.coach ??= {}).pickedOn = diaryDay(now);
      saveQuietly();

      // The evening before, the user already said what comes first.
      const day = wasTold(now) ? undefined : planNow(now);

      if (!promiseDue(now.getTime()) && picks.offer(episode, open, { morning: true, plan: day })) {
        noteTold(day, now);

        return { event: "pick", task: undefined, line: words.picks.morning };
      }
    }

    // What was promised for the morning comes after it.
    if (plan && open.length > 0) {
      return tellDay(episode, plan, now);
    }

    const task = pick(episode, open, now);

    keepPromises(open, task, now);

    if (open.length === 0) {
      return askForPlan(episode, manual, now, plan);
    }

    if (!task) {
      if (!manual) {
        return undefined;
      }

      say(episode, words.nothing, closeOnly(), 10_000);
      return { event: "nothing", task: undefined, line: words.nothing };
    }

    const fixedLine = askLine(task.title);
    let line = fixedLine;
    const model = llm();
    let seen: Look | undefined;

    if (model) {
      seen = await look(episode, "to ask for the task");

      if (stale()) {
        return undefined;
      }

      try {
        line = await writeAsk({
          ...model,
          task,
          notes: notesForLine(),
          locale: options.locale,
          now,
          lately,
          gotDone: gotDoneToday(),
          look: seen,
          fetch: episode.fetch(logName(model)),
        });
      } catch (error) {
        console.warn("The model did not write the line; using the default one", error);
        seen = undefined;
        episode.record("default-line", { reason: "the model failed", error });
      }

      if (stale()) {
        return undefined;
      }
    } else {
      episode.record("default-line", { reason: "no model is set up" });
    }

    question = {
      task,
      line,
      source: tasks,
      episode,
      steps: [],
      at: Date.now(),
      saw: seen !== undefined,
    };
    say(episode, line, answerButtons(), undefined, seen?.app);
    lately = [...lately, line].slice(-5);
    options.history.add("asked");

    // Claude saw the task's description and may repeat it, so its line stays out of the request to
    // the decision model.
    return { event: "ask", task, line: fixedLine };
  }

  /** What the user got done today, for the model to praise what is true. */
  function gotDoneToday(): GotDone[] {
    const day = diaryDay(new Date());
    const how = { done: "finished", step: "did the first step", start: "began" } as const;
    const deeds = options.deeds.on(day).map(({ kind, title }) => ({ what: title, how: how[kind] }));
    const finished = new Set(deeds.filter((d) => d.how === "finished").map(({ what }) => what));
    const ticked = options.tasks
      .all()
      .filter(({ doneAt }) => doneAt !== undefined && diaryDay(new Date(doneAt)) === day)
      .filter(({ title }) => !finished.has(title))
      .map(({ title }) => ({ what: title, how: how.done }));
    const all = new Set([...finished, ...ticked.map(({ what }) => what)]);

    return [...ticked, ...deeds.filter((d) => d.how === "finished" || !all.has(d.what))];
  }

  const askLine = (title: string) => freshest(words.asks(title), lately);

  /** Saves what seien did by itself; when that fails, it may do it once more after a restart. */
  function saveQuietly(): void {
    try {
      options.persist();
    } catch (error) {
      console.warn("Failed to save the settings", error);
    }
  }

  /** Asks what the user wants to do, because there is no task at all. By itself only once a day. */
  function askForPlan(
    episode: Episode,
    manual: boolean,
    now: Date,
    plan?: DayPlan,
  ): Reaction | undefined {
    const today = now.toLocaleDateString("sv");

    if (!manual && options.settings.coach?.plannedOn === today) {
      return plan && tellDay(episode, plan, now);
    }

    (options.settings.coach ??= {}).plannedOn = today;
    saveQuietly();

    const text = (day: string) => `${manual ? "" : words.day.hello}${day}\n${words.plan}`;
    sayAndListen(episode, plan ? text(plan.shown) : words.plan, {
      placeholder: words.planField,
      ...(plan ? { kept: text(plan.kept) } : {}),
    });
    planView = viewId;

    noteTold(plan, now);

    return { event: "plan", task: undefined, line: words.plan };
  }

  /** Puts what the user typed on the list as it stands, because there is no model to understand it. */
  function writeDown(episode: Episode, text: string): Reaction | undefined {
    const title = toTitle(text);

    if (title === "") {
      return undefined;
    }

    const change = {
      kind: "add" as const,
      task: { title, dueDate: null, priority: "none" as const },
    };

    try {
      options.tasks.change([change]);
    } catch (error) {
      console.warn("Failed to write the task list", error);
      episode.record("failed", { what: "write the task list", error });
      say(episode, words.recordFailed, closeOnly());

      return { event: "error", task: undefined, line: words.recordFailed };
    }

    episode.record("tasks-changed", { by: "the user", changes: [change] });
    const added = options.tasks.open().at(-1)!;
    const task: CoachTask = { ...added, description: null, order: 0 };
    const line = words.planned(title);
    question = {
      task,
      line,
      source: options.tasks,
      episode,
      steps: [],
      at: Date.now(),
      saw: false,
    };
    say(episode, line, answerButtons());
    options.history.add("asked");

    return { event: "ask", task, line };
  }

  /** Changes when tasks may come up again; when that cannot be saved, nothing changes. */
  function schedule(next: Pick<CoachSettings, "snoozes" | "promises">): void {
    const coach = (options.settings.coach ??= {});
    const { snoozes, promises } = coach;
    Object.assign(coach, next);

    try {
      options.persist();
    } catch (error) {
      for (const [name, before] of Object.entries({ snoozes, promises })) {
        if (before === undefined) {
          delete coach[name as "snoozes" | "promises"];
        } else {
          coach[name as "snoozes" | "promises"] = before;
        }
      }

      throw error;
    }
  }

  /** Leaves the task alone until then. With `promised`, it comes first at that time. */
  function snooze(task: Pick<CoachTask, "id">, until: Date, promised = false): void {
    const coach = options.settings.coach;
    const { [task.id]: _earlier, ...promises } = coach?.promises ?? {};
    const at = until.toISOString();
    schedule({
      snoozes: { ...activeSnoozes(coach?.snoozes ?? {}, new Date()), [task.id]: at },
      promises: promised ? { ...promises, [task.id]: at } : promises,
    });
  }

  const promiseDue = (now: number) =>
    Object.values(options.settings.coach?.promises ?? {}).some((at) => Date.parse(at) <= now);

  /** Drops the promises that this ask fulfills, and those whose task is no longer open. */
  function keepPromises(open: CoachTask[], asked: CoachTask | undefined, now: Date): void {
    const promises = options.settings.coach?.promises ?? {};
    const left = Object.fromEntries(
      Object.entries(promises).filter(
        ([id, at]) =>
          id !== asked?.id && (Date.parse(at) > now.getTime() || open.some((t) => t.id === id)),
      ),
    );

    if (Object.keys(left).length === Object.keys(promises).length) {
      return;
    }

    try {
      schedule({ promises: left });
    } catch (error) {
      // Kept in memory all the same, or the same task would come up every minute.
      options.settings.coach!.promises = left;
      console.warn("Failed to save the promises", error);
    }
  }

  const clock = (at: Date) =>
    at.toLocaleTimeString(options.locale, { hour: "numeric", minute: "2-digit" });

  /** Puts the task off for the usual time, and offers other times. */
  function offerTimes(asked: Question): Reaction {
    const { task, episode } = asked;
    const times = laterChoices(new Date());
    const timer = setTimeout(() => {
      if (deferred?.question === asked) {
        void settle();
        options.bubble().hide();
      }
    }, choiceEndsAfterMs);
    deferred = { question: asked, times, timer };
    const line = words.later(laterMinutes(options.settings.coach?.strength) / 60);
    say(episode, line, [
      ...times.map(({ action, at }) => ({ action, label: words.laterChoice[action](clock(at)) })),
      ...closeOnly(),
    ]);

    return { event: "later", task, line };
  }

  /** Ends the choice of a time, and tells kaneo until when the task is put off. */
  async function settle(): Promise<boolean> {
    if (!deferred) {
      return true;
    }

    const { question: asked, timer } = deferred;
    const { task, source: tasks, episode } = asked;
    deferred = undefined;
    clearTimeout(timer);
    const until = options.settings.coach?.snoozes?.[task.id];

    try {
      const at = new Date(until ?? Date.now());
      await tasks.note(task, words.noteLater(at.toLocaleString(options.locale, untilFormat)));

      return true;
    } catch (error) {
      console.warn("Failed to leave a comment", error);
      episode.record("failed", { what: "leave a comment", error });

      return false;
    }
  }

  /** The user chose when to be asked again. */
  async function promise(
    asked: Question,
    at: Date,
    stale: () => boolean,
  ): Promise<Reaction | undefined> {
    const { task, episode } = asked;

    try {
      snooze(task, at, true);
    } catch (error) {
      console.warn("Failed to save the promise", error);
      episode.record("failed", { what: "save the promise", error });
      say(episode, words.recordFailed, closeOnly());

      return { event: "error", task, line: words.recordFailed };
    }

    const line = words.promised(at.toLocaleString(options.locale, untilFormat));
    const noted = await settle();

    if (stale()) {
      return undefined;
    }

    if (noted) {
      say(episode, line, [], 8_000);
    } else {
      say(episode, `${line}\n${words.noteFailed}`, closeOnly());
    }

    return { event: "later", task, line };
  }

  async function record(
    asked: Question,
    action: "done" | "later",
    stale: () => boolean,
  ): Promise<Reaction | undefined> {
    const { task, source: tasks, episode } = asked;

    try {
      if (action === "done") {
        if (isToolId(task.id)) {
          think(words.finishingTask);
        }

        await tasks.complete(task);
      } else {
        snooze(
          task,
          new Date(Date.now() + laterMinutes(options.settings.coach?.strength) * 60_000),
        );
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

    options.history.add(action);

    if (action === "done") {
      options.deeds.add("done", task.title);
      finishedAt = Date.now();
    }

    if (action === "later") {
      return offerTimes(asked);
    }

    let noted = true;

    try {
      await tasks.note(task, words.noteDone);
    } catch (error) {
      console.warn("Failed to leave a comment", error);
      episode.record("failed", { what: "leave a comment", error });
      noted = false;
    }

    if (stale()) {
      return undefined;
    }

    const ways = words.dones("");
    const way = freshest(ways, praised);
    praised = [...praised, way].slice(-ways.length);
    const line = words.dones(shortTitle(task.title, 40))[ways.indexOf(way)]!;

    const lastPick = finishPick(task.id);

    if (noted && lastPick) {
      say(episode, words.picks.allDone, [
        { action: "pick-more", label: words.picks.goOn },
        { action: "pick-enough", label: words.picks.enough },
        ...closeOnly(),
      ]);

      return { event: "done", task, line: words.picks.allDone };
    }

    // The answer itself took effect, so say so, and that only the comment is missing.
    if (noted) {
      say(episode, line, [], 8_000);
    } else {
      say(episode, `${line}\n${words.noteFailed}`, closeOnly());
    }

    return { event: "done", task, line };
  }

  /** Asks for a tiny step instead of the whole task. The task stays open until the user says so. */
  async function shrink(asked: Question, stale: () => boolean): Promise<Reaction | undefined> {
    const { task, episode, steps } = asked;
    const last = steps.at(-1);

    if (last) {
      last.outcome ??= "too much";
    }

    const fixed = words.steps(task.title);
    let line = fixed[Math.min(steps.length, fixed.length - 1)]!;
    const model = llm();

    if (model) {
      show({ text: words.thinking, thinking: true, buttons: closeOnly() });
      // Closing the bubble now lets go of the answer that is on its way.
      talking = true;
      lastTalkAt = Date.now();

      try {
        line = await writeStep({
          ...model,
          task,
          steps,
          ways: waysFor(episode),
          locale: options.locale,
          now: new Date(),
          notes: notes(),
          fetch: episode.fetch(logName(model)),
        });
      } catch (error) {
        console.warn("The model did not write a step; using a fixed one", error);
        episode.record("default-line", { reason: "the model failed", error });
      }

      if (stale()) {
        return undefined;
      }
    }

    steps.push({ text: line });
    asked.line = line;
    asked.at = Date.now();
    say(episode, line, answerButtons());

    // The step can repeat what the task's description says.
    return { event: "step", task, line: fixed[0]! };
  }

  /** Changes the memory; false when that could not be written down. */
  function keep(episode: Episode, changes: readonly NoteChange[]): boolean {
    if (changes.length === 0) {
      return true;
    }

    // The user may have turned the memory off while Claude was writing.
    if (!remembers()) {
      return true;
    }

    try {
      options.memory.change(changes, "talk");
      episode.record("memory-changed", { by: "the avatar", changes });
      return true;
    } catch (error) {
      console.warn("Failed to write the memory", error);
      episode.record("failed", { what: "write the memory", error });
      return false;
    }
  }

  /** Makes the changes to the task list that came out of a talk; false when that failed. */
  function keepTasks(episode: Episode, changes: TaskChange[]): boolean {
    if (changes.length === 0) {
      return true;
    }

    try {
      options.tasks.change(changes);
      episode.record("tasks-changed", { by: "the avatar", changes });

      if (changes.some(({ kind }) => kind === "finish")) {
        options.history.add("done");
        finishedAt = Date.now();
      }

      return true;
    } catch (error) {
      console.warn("Failed to write the task list", error);
      episode.record("failed", { what: "write the task list", error });

      return false;
    }
  }

  /** Shows that the avatar is busy. Closing the bubble then stops it. */
  function think(note?: string): void {
    show({
      text: words.thinking,
      thinking: true,
      buttons: closeOnly(),
      ...(note === undefined ? {} : { note }),
    });
    talking = true;
  }

  const isFree = ({ server, name, readOnly }: McpTool) =>
    options.permissions.permissions()[server]?.[name] ?? readOnly;

  /** Uses a tool, and records how that went. A tool that fails is news for the model. */
  async function useTool(
    episode: Episode,
    tool: McpTool,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    const started = Date.now();
    const about = { server: tool.server, tool: tool.name, input };

    try {
      const result = await options.toolbox.call(tool, input, signal);
      episode.record("tool-used", { ...about, ms: Date.now() - started, ...result });

      return result;
    } catch (error) {
      episode.record("tool-used", { ...about, ms: Date.now() - started, error });
      const why = error instanceof Error ? error.message : String(error);

      return { text: `The tool failed: ${why}`, failed: true };
    }
  }

  /**
   * Tools for work the user does not watch: only those that may run without asking, and none that
   * says it changes something, even if the user freed it for talks.
   */
  function quietHandsFor(episode: Episode, all: McpTool[]): OtherTools {
    const tools = all.filter((tool) => isFree(tool) && !tool.writes);

    return {
      tools,

      async use(id, input) {
        const tool = tools.find((candidate) => candidate.id === id);

        return tool
          ? useTool(episode, tool, input)
          : { text: "There is no such tool.", failed: true };
      },
    };
  }

  /** Whether the avatar may use the tool now. Asks the user in the bubble; no answer means no. */
  async function permit(episode: Episode, tool: McpTool, input: unknown): Promise<boolean> {
    const { server, name } = tool;

    if (isFree(tool)) {
      return true;
    }

    const text = [words.mayUse(server, name), ...describeInput(input)].join("\n");
    const buttons = [
      { action: "allow" as const, label: words.allowButton },
      { action: "refuse" as const, label: words.refuseButton },
      { action: "always" as const, label: words.alwaysButton },
      ...closeOnly(),
    ];
    show({ text, buttons });
    talking = true;
    episode.record("said", { text, buttons: buttons.map((button) => button.label) });
    const { promise: answered, resolve } = Promise.withResolvers<Approval>();
    const timer = setTimeout(() => resolve("refuse"), approvalMs);
    approval = { viewId, decide: resolve };
    const answer = await answered;
    clearTimeout(timer);
    approval = undefined;
    lastTalkAt = Date.now();
    episode.record("permission", { server, tool: name, answer });

    if (answer === "always") {
      try {
        options.permissions.setFree(server, name, true);
      } catch (error) {
        // Then it asks again next time.
        console.warn("Failed to save the permission", error);
        episode.record("failed", { what: "save the permission", error });
      }
    }

    return answer !== "refuse";
  }

  /** The skills of the plugins, recording each that is read. */
  function skillsFor(episode: Episode): UsableSkill[] | undefined {
    const noted = remembers() ? options.ways() : [];
    const skills = [
      ...options.skills(),
      ...noted.map((way) => ({ ...way, name: `yours: ${way.name}`, yours: true })),
    ].map((skill) => ({
      ...skill,
      read(file?: string) {
        const text = skill.read(file);
        episode.record("skill-read", { skill: skill.name, ...(file ? { file } : {}) });

        return text;
      },
    }));

    return skills.length > 0 ? skills : undefined;
  }

  /** The ways the model may read before it asks for a step. */
  function waysFor(episode: Episode): UsableSkill[] {
    return (remembers() ? options.ways() : []).map((way) => ({
      ...way,
      read() {
        episode.record("way-read", { way: way.name });

        return way.read();
      },
    }));
  }

  /** What the model may do with the tools of other programs in this talk. */
  function handsFor(
    episode: Episode,
    tools: McpTool[],
    stale: () => boolean,
    used: () => void = () => {},
  ): OtherTools {
    const stopWhenStale = () => {
      if (stale()) {
        throw new Abandoned();
      }
    };

    return {
      tools,

      async use(id, input) {
        stopWhenStale();
        const tool = tools.find((candidate) => candidate.id === id);

        if (!tool) {
          return { text: "There is no such tool.", failed: true };
        }

        const allowed = await permit(episode, tool, input);
        stopWhenStale();
        think(words.using(tool.server));

        if (!allowed) {
          return { text: "The user said no. The tool was not used.", failed: true };
        }

        used();
        const aborter = new AbortController();
        running = aborter;
        const result = await useTool(episode, tool, input, aborter.signal);
        running = undefined;
        stopWhenStale();

        return result;
      },
    };
  }

  async function reply(
    episode: Episode,
    model: Llm,
    text: string,
    said: string | undefined,
    worried: boolean,
    stale: () => boolean,
  ): Promise<Reaction | undefined> {
    const pressed = picks.active() ? picks.chosen() : [];
    picks.end();
    think();
    lastTalkAt = Date.now();
    let tasks: Parameters<typeof talkContext>[0]["tasks"];

    try {
      tasks = await source(episode, "never").openTasks();
    } catch (error) {
      console.warn("Failed to read tasks", error);
      episode.record("failed", { what: "read the tasks", error });
      tasks = "could not be read";
    }

    if (stale()) {
      return undefined;
    }

    const others = await options.toolbox.tools();

    if (stale()) {
      return undefined;
    }

    let usedTools = false;
    let answered: Awaited<ReturnType<typeof writeReply>>;

    try {
      answered = await writeReply({
        ...model,
        history: conversation.history(),
        text,
        context: talkContext({
          tasks,
          asking: question?.task,
          said,
          gotDone: gotDoneToday(),
          now: new Date(),
          notes: notes(),
          appointments: options.agenda.today(),
        }),
        notes: remembers() ? withoutDiary(options.memory.texts()) : undefined,
        worried,
        ownTasks: options.tasks.open().map(({ id }) => id),
        skills: skillsFor(episode),
        talks:
          remembers() && options.talks.summary().count > 0
            ? (query) => {
                const found = options.talks.search(query);
                episode.record("talks-searched", { ...query, found: found.length });

                return found;
              }
            : undefined,
        toolbox:
          others.length > 0
            ? handsFor(episode, others, stale, () => (usedTools = true))
            : undefined,
        guide: { topics: options.guide, setup: () => setup(model, others.length) },
        look: options.settings.coach?.looks
          ? () => look(episode, "because the user asked about it")
          : undefined,
        fetch: episode.fetch(logName(model)),
      });
    } catch (error) {
      if (error instanceof Abandoned) {
        return undefined;
      }

      console.warn("The model did not answer", error);
      episode.record("failed", { what: "answer the user", error });

      if (stale()) {
        return undefined;
      }

      if (worried) {
        return careFor(episode, words.care.alone);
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

    const { memory, saw } = answered;
    // A model that missed what this is about could say anything here, even something cheerful.
    const line = worried && !answered.worried ? words.care.alone : answered.line;
    conversation.add(text, line);

    if (worried || answered.worried) {
      return careFor(episode, line);
    }

    // On a day like that, nothing of the talks is kept.
    if (remembers() && !resting()) {
      const at = new Date().toISOString();
      const own = saw === undefined && !usedTools;
      options.material.heard({ at, user: text, ...(own ? { avatar: line } : {}) });
      // What was on the screen is not kept.
      options.talks.add({ at, user: text, ...(saw === undefined ? { avatar: line } : {}) });
    }

    const kept = [
      line,
      ...(keep(episode, memory) ? [] : [words.memoryFailed]),
      ...(keepTasks(episode, answered.tasks) ? [] : [words.listFailed]),
    ];

    if (answered.today) {
      // What was just added is only on seien's own list yet.
      const known = Array.isArray(tasks) ? tasks : [];
      const own = await options.tasks.openTasks();
      const chosen = tasksNamed(
        [...own, ...known.filter(({ id }) => !isOwnId(id))],
        answered.today,
      ).map(({ id }) => id);

      if (chosen.length > 0) {
        // Answering the question by word adds to what they already pressed.
        chooseToday([...new Set([...pressed, ...chosen])].slice(0, mostPicks));
        episode.record("day-picked", { tasks: answered.today });
      }
    }

    sayAndListen(episode, kept.join("\n"), { saw });

    // What was on the user's screen stays between them and the model that saw it.
    // So does what came out of the user's other programs.
    const about = saw === undefined ? (usedTools ? words.told : line) : words.saw(saw);

    return { event: "talk", task: undefined, line: about };
  }

  /**
   * Shows the user whom they can reach right now, and leaves them alone with tasks until the next
   * day. Nothing they said is remembered.
   */
  function careFor(episode: Episode, line: string): Reaction {
    question?.episode.record("withdrawn", { reason: "the user may be in danger" });
    question = undefined;
    togetherUntil = undefined;
    (options.settings.coach ??= {}).quietUntil = nextDayStart(new Date()).toISOString();
    saveQuietly();
    const text = `${line}\n\n${words.care.help}`;

    if (llm()) {
      sayAndListen(episode, text);
    } else {
      say(episode, text, closeOnly());
    }

    return { event: "care", task: undefined, line: "" };
  }

  /** How seien is set up, for a user who asks how it works or why it says nothing. */
  function setup(model: Llm, tools: number): Record<string, unknown> {
    const now = new Date();
    const { settings } = options;
    const until = paused();
    const quietBecause = [
      ...(until ? [`it was told to be quiet until ${until.toLocaleString()}`] : []),
      ...(!until && hushed() ? ["these are the quiet hours"] : []),
      ...(togetherUntil === undefined ? [] : ["it works along with the user"]),
      ...(heldBack === undefined ? [] : [`when it last looked, ${heldBack}`]),
      ...(today()?.over ? ["the user is done for today"] : []),
      ...(!today()?.over && askedEnough(now) ? ["it asked as often as it may today"] : []),
    ];

    return {
      ...setupOf({
        settings,
        model: { model: model.model, own: model.url !== undefined },
        decides: settings.coach?.decidesItself
          ? "the model that writes"
          : settings.coach?.decider
            ? "a decision model"
            : "nobody, so it uses fixed ones",
        tools,
        system: process.platform === "win32" ? "Windows" : process.platform,
        version: options.version,
        calendar: options.agenda.connected() ? "connected" : "not connected",
        mail: options.mail.connected() ? "connected" : "not connected",
        quietBecause,
      }),
      now: now.toString(),
      lastAskedAt: lastAskAt > 0 ? new Date(lastAskAt).toString() : "not since it started",
    };
  }

  /** Whether seien may speak up at all: the user is there, and the bubble is not in use. */
  function free(present: Presence): boolean {
    // The evening talk ends by itself, after a longer silence.
    if (diary.active()) {
      return false;
    }

    const inUse =
      options.bubbleVisible() && !(talking && Date.now() - lastTalkAt >= talkEndsAfterMs);

    return !inUse && !busy && !present.away;
  }

  /** The same, but what was left open the day before does not hold up the morning. */
  const freeForDay = (present: Presence): boolean =>
    free(present) ||
    (diaryDay(new Date(shownAt)) !== diaryDay(new Date()) &&
      !(busy || present.away || diary.active()));

  /** Why the screen is not free for any word from seien, if it is not. */
  const engagedIn = (front: Foreground | undefined): string | undefined =>
    front?.fullScreen
      ? "something fills the screen"
      : inCall(options.settings.coach, front?.calls)
        ? "the user is in a call"
        : undefined;

  /** Whether something fills the screen, or the user is in a call or has an appointment. */
  function covered(front: Foreground | undefined): boolean {
    const appointment = options.agenda.near();
    const reason =
      engagedIn(front) ??
      (appointment === "on"
        ? "the calendar has an appointment now"
        : appointment === "soon"
          ? "the calendar has an appointment in a few minutes"
          : undefined);

    // Once is enough for the log; this is looked at every minute.
    if (reason && reason !== heldBack) {
      options.log.record("held-back", { reason });
    }

    heldBack = reason;

    return reason !== undefined;
  }

  function pace(now: Date): Pace {
    const coach = options.settings.coach;
    const finished = options.tasks.all().flatMap(({ doneAt }) => (doneAt ? [doneAt] : []));

    return paceOf({
      strength: coach?.strength,
      minutes: coach?.intervalMinutes ?? defaultIntervalMinutes,
      goesWell: goesWell(options.history.entries(), finished, now),
    });
  }

  /** Whether seien asked by itself as often as it may today. */
  function askedEnough(now: Date): boolean {
    const { asked, strength } = options.settings.coach ?? {};

    if (today()?.over) {
      return true;
    }

    return asked?.day === diaryDay(now) && asked.times >= asksPerDay(strength);
  }

  function countAsk(now: Date): void {
    const coach = (options.settings.coach ??= {});
    const day = diaryDay(now);
    coach.asked = { day, times: coach.asked?.day === day ? coach.asked.times + 1 : 1 };
    saveQuietly();
  }

  /** Whether it is time to offer to write the diary: once a day, after the time the user set. */
  function diaryDue(now: Date): boolean {
    const coach = options.settings.coach;

    return (
      coach?.diary !== false &&
      coach?.diaryOn !== diaryDay(now) &&
      isPast(coach?.diaryAt ?? defaultDiaryAt, now) &&
      now.getTime() - lastAskAt >= quietAfterAskMs
    );
  }

  /** The day's diary was offered or started, so seien does not offer it again. */
  function noteDiary(): void {
    (options.settings.coach ??= {}).diaryOn = diaryDay(new Date());
    saveQuietly();
  }

  const nameOf = ({ start, title }: Appointment) => `${start.getTime()} ${title ?? ""}`;

  /** The appointments that are about to start and that the user was not told of. */
  const unannounced = (): Appointment[] =>
    options.agenda.soon().filter((one) => !announcedNext.has(nameOf(one)));

  /**
   * Whether a word that cannot wait long fits in now, such as one about the next appointment. It may
   * take the place of an open question, which comes back when the user clicks the avatar. While a model still
   * thinks about what to say, it waits for the next minute, or those words would take its place.
   */
  const mayRemind = (present: Presence): boolean =>
    // An offer to write the diary may stay unanswered all evening, and only the talk itself counts.
    !(hushed() || present.away || busy || judging || diary.started()) &&
    !(talking && options.bubbleVisible() && Date.now() - lastTalkAt < talkPauseMs);

  /** Says something that cannot wait, and keeps what was in the bubble for afterwards. */
  function interrupt(speak: () => void): void {
    // A question about a task is kept anyway. One with a field to type into would be gone.
    // The diary's offer, or its question for tomorrow, would leave seien waiting for an answer.
    const ofDiary = diary.active();
    const lost = options.bubbleVisible() && !question && (ofDiary || lastShown?.input);
    const view = lost ? lastShown : undefined;
    const asksForPlan = planView === viewId;
    // Of two words in a row, the second finds the first in the bubble, and keeps what that one kept.
    const before = setAside;
    speak();
    setAside = before
      ? { ...before, by: viewId }
      : view && { by: viewId, view, asksForPlan, ofDiary };
  }

  /** Tells the user once that an appointment is about to start. True when it did. */
  async function remind(present: Presence): Promise<boolean> {
    if (unannounced().length === 0 || !mayRemind(present)) {
      return false;
    }

    // Windows was asked meanwhile, so everything is looked at again.
    if (engagedIn(await options.foreground()) || !mayRemind(options.presence())) {
      return false;
    }

    // Two that start at different times are two reminders.
    const [next, ...others] = unannounced();

    if (!next) {
      return false;
    }

    const together = [
      next,
      ...others.filter(({ start }) => start.getTime() === next.start.getTime()),
    ];
    const minutes = Math.ceil((next.start.getTime() - Date.now()) / 60_000);
    const titles = together.map(({ title }) => spokenTitle(title, options.locale));
    const plain = words.day.soonPlain(minutes);
    const episode = options.log.episode();

    for (const one of together) {
      announcedNext.add(nameOf(one));
    }

    interrupt(() =>
      say(episode, words.day.soon(minutes, titles), closeOnly(), reminderStaysMs, undefined, plain),
    );
    await react(episode, { event: "soon", task: undefined, line: plain });

    return true;
  }

  /** What the avatar says of a mail, and the same without who wrote it and what it is about. */
  function wordsOf(notice: Notice): {
    shown: string;
    plain: string;
    buttons: BubbleView["buttons"];
  } {
    const open = { action: "mail-open" as const, label: words.mail.open };
    const later = { action: "mail-later" as const, label: words.mail.later };
    const unwanted = { action: "mail-unwanted" as const, label: words.mail.unwanted };
    const nameIn = ({ from }: Mail) =>
      spokenTitle(from.name || from.address, options.locale, from.address);
    const subjectOf = ({ subject }: Mail) =>
      spokenTitle(subject, options.locale, words.mail.untitled);
    // Anyone can call themselves anything, so a stranger comes with the address they write from.
    const whoWrote = (mail: Mail) => {
      const host = mail.from.address.split("@").at(-1)!;

      return options.mail.isKnown(mail) || nameIn(mail).includes("@")
        ? nameIn(mail)
        : words.mail.stranger(nameIn(mail), host.length > 40 ? `…${host.slice(-40)}` : host);
    };
    const mail = mailOf(notice);

    if (!mail || notice.kind === "digest") {
      const { mails, more } = notice as Extract<Notice, { kind: "digest" }>;

      return mail
        ? {
            shown: words.mail.one(whoWrote(mail), subjectOf(mail)),
            plain: words.mail.gatheredPlain,
            buttons: [open, later, unwanted],
          }
        : {
            shown: [
              words.mail.several,
              ...mails.map((one) => words.mail.line(whoWrote(one), subjectOf(one))),
              ...(more ? [words.mail.others] : []),
            ].join("\n"),
            plain: words.mail.gatheredPlain,
            buttons: [{ action: "mail-list", label: words.mail.list }, later],
          };
    }

    if (notice.kind === "urgent") {
      return {
        shown: words.mail.urgent(whoWrote(mail), subjectOf(mail)),
        plain: words.mail.urgentPlain,
        buttons: [open, later, unwanted],
      };
    }

    if (notice.kind === "sender") {
      return {
        shown: words.mail.sender(whoWrote(mail)),
        plain: words.mail.senderPlain,
        buttons: [
          { action: "mail-needed", label: words.mail.needed },
          { action: "mail-unneeded", label: words.mail.unneeded },
          later,
        ],
      };
    }

    const name = nameIn(mail);

    if (notice.kind === "answer") {
      return {
        shown: words.mail.waits(name, subjectOf(mail)),
        plain: words.mail.waitsPlain,
        buttons: [open, later, { action: "mail-none", label: words.mail.none }],
      };
    }

    const { way } = notice;
    const [how, label] =
      way.kind === "one-click"
        ? [words.mail.stopAsk, words.mail.stop]
        : way.kind === "page"
          ? [words.mail.stopPage(new URL(way.address).hostname), words.mail.openPage]
          : [words.mail.stopByMail, words.mail.openMail];

    return {
      shown: `${words.mail.unopened(name)}${options.locale === "ja" ? "" : " "}${how}`,
      plain: words.mail.unopenedPlain,
      buttons: [
        { action: "mail-stop", label },
        { action: "mail-keep", label: words.mail.keep },
        later,
      ],
    };
  }

  /** Tells the user of mail that is worth their time, or asks about mail that may not be. */
  async function tellOfMail(notice: Notice): Promise<void> {
    const episode = options.log.episode();
    const { shown, plain, buttons } = wordsOf(notice);
    interrupt(() => say(episode, shown, buttons, mailStaysMs, undefined, plain));
    mailShown = { viewId, notice, episode };
    lastMailAt = Date.now();
    options.mail.told(notice);
    await react(episode, { event: "mail", task: undefined, line: plain });
  }

  /** Does what the user chose for a newsletter: asks its sender, or leads the user to where they can. */
  async function stopNewsletter(
    notice: Extract<Notice, { kind: "newsletter" }>,
    episode: Episode,
  ): Promise<void> {
    const { way, mail } = notice;

    if (way.kind !== "one-click") {
      options.bubble().hide();
      options.mail.settle(notice);

      if (way.kind === "page") {
        options.mail.openPage(way.address);
      } else {
        options.mail.open(mail);
      }

      return;
    }

    say(episode, words.mail.stopping, []);
    const asking = viewId;
    let stopped = false;

    try {
      stopped = await options.mail.unsubscribe(way.address);
    } catch (error) {
      console.warn("Could not unsubscribe", error);
    }

    episode.record("unsubscribed", { stopped });

    if (stopped) {
      options.mail.answerFor(notice, false);
    }

    // Something else may have come up meanwhile.
    if (viewId !== asking) {
      return;
    }

    if (stopped) {
      say(episode, words.mail.stopped, [], 15_000);
      await react(episode, { event: "mail", task: undefined, line: words.mail.stopped });
      return;
    }

    // The same address shows a page when it is opened.
    const byPage: Notice = { ...notice, way: { kind: "page", address: way.address } };
    const { buttons } = wordsOf(byPage);
    const host = words.mail.stopPage(new URL(way.address).hostname);
    const plain = words.mail.notStopped;
    say(episode, `${plain}\n${host}`, buttons, mailStaysMs, undefined, plain);
    mailShown = { viewId, notice: byPage, episode };
    await react(episode, { event: "error", task: undefined, line: plain });
  }

  /** Whether the user is between two things: just back, or done with something. */
  const atBreak = ({ presentMinutes }: Presence): boolean =>
    presentMinutes * 60_000 < breakLastsMs || Date.now() - finishedAt < breakLastsMs;

  /** The mail to speak of now. Unless it is urgent, it keeps its distance from everything else. */
  function mailDue(present: Presence, isBreak: boolean): Notice | undefined {
    const notice = options.mail.next(new Date(), { atBreak: isBreak });

    if (notice?.kind === "urgent") {
      return mayRemind(present) ? notice : undefined;
    }

    const talkedLately = Date.now() - Math.max(lastAskAt, lastTalkAt) < quietAfterAskMs;

    return judging || talkedLately || !free(present) ? undefined : notice;
  }

  async function tick(): Promise<void> {
    diary.expire(new Date());
    // Read every time, because it also learns from it when the user came back.
    const present = options.presence();
    tellQuiet();

    if (paused()) {
      quietAt = Date.now();
      return;
    }

    if (await remind(present)) {
      return;
    }

    const model = judgeOf();
    const { minutes, soonest, insists } = pace(new Date());
    const sinceLastAsk = Date.now() - Math.max(lastAskAt, quietAt);
    const due = sinceLastAsk >= minutes * 60_000;

    const promised = promiseDue(Date.now());
    const mayAsk =
      promised ||
      (!askedEnough(new Date()) &&
        (model ? sinceLastAsk >= Math.min(soonest, minutes) * 60_000 : due));
    const mayCheer = cheerDue(present, minutes);

    if (togetherUntil !== undefined && question) {
      const until = togetherUntil;

      // Nothing else may have happened while Windows was asked what is in front.
      if (
        Date.now() >= until &&
        free(present) &&
        !covered(await options.foreground()) &&
        togetherUntil === until &&
        free(options.presence())
      ) {
        await checkIn(question);
      }

      return;
    }

    // Work that the user started within the quiet hours still gets its one question above.
    if (hushed()) {
      quietAt = Date.now();
      return;
    }

    // What the diary asked comes back by itself, because nothing else is said until it is answered.
    const waits = () =>
      setAside?.ofDiary &&
      diary.active() &&
      !(busy || options.bubbleVisible() || options.presence().away)
        ? setAside.view
        : undefined;

    if (waits()) {
      const front = await options.foreground();
      const view = waits();

      if (view && !covered(front)) {
        show(view);
      }

      return;
    }

    if (!judging && free(present) && diaryDue(new Date())) {
      if (
        !covered(await options.foreground()) &&
        free(options.presence()) &&
        diaryDue(new Date())
      ) {
        withdraw();
        noteDiary();
        diary.offer();
      }

      return;
    }

    // What is on today does not wait for the next ask.
    if (!judging && freeForDay(present) && planDue(new Date())) {
      if (
        !covered(await options.foreground()) &&
        freeForDay(options.presence()) &&
        planDue(new Date())
      ) {
        await askNow("morning");
      }

      return;
    }

    // Looked at as if this were a break, because whether one has begun shows only now.
    if (mailDue(present, true)) {
      const isCovered = covered(await options.foreground());

      if (mailHeldBack && !isCovered) {
        finishedAt = Date.now();
      }

      mailHeldBack = isCovered;
      const notice = mailDue(options.presence(), atBreak(options.presence()));

      if (notice) {
        if (!isCovered) {
          await tellOfMail(notice);
        }

        return;
      }
    } else if (!options.mail.next(new Date(), { atBreak: true })) {
      mailHeldBack = false;
    }

    if (
      judging ||
      !free(present) ||
      !(mayAsk || mayCheer) ||
      Date.now() - lastMailAt < quietAfterAskMs
    ) {
      return;
    }

    const started = generation;
    const openBefore = question;
    const askedAt = lastAskAt;
    judging = true;

    try {
      const front = await options.foreground();

      if (covered(front)) {
        return;
      }

      // However the model judges, a user who is there hears from seien after a while.
      const overdue = sinceLastAsk >= insists * 60_000 && present.presentMinutes >= 10;
      const verdict = !mayAsk
        ? "wait"
        : promised
          ? "ask"
          : model && !overdue
            ? await judge(model, present, front, minutes)
            : "unknown";

      // Meanwhile the user may have started something or left.
      if (generation !== started || lastAskAt !== askedAt || !free(options.presence())) {
        return;
      }

      if (verdict === "ask" || (verdict === "unknown" && due)) {
        await askNow(promised ? "promised" : verdict === "ask" ? "judged" : "timer");

        // A time the user chose themselves is not seien's own doing.
        if (!promised && question && question !== openBefore) {
          countAsk(new Date());
        }
      }

      // Also after an ask that found no task.
      if (mayCheer && !busy && !options.bubbleVisible()) {
        await cheer();
      }
    } finally {
      judging = false;
    }
  }

  /** Leaves the user to the task, with the avatar at their side. */
  async function workTogether({ task, episode }: Question, minutes: number): Promise<void> {
    togetherUntil = Date.now() + minutes * 60_000;
    episode.record("together", { task: task.title, minutes });
    const line = words.together(minutes);
    say(episode, line, [], 8_000);
    await react(episode, { event: "together", task, line });
  }

  /** The time together is up: asks once how it is going. */
  async function checkIn({ task, episode }: Question): Promise<void> {
    togetherUntil = undefined;
    // The next task can wait its usual time from here.
    lastAskAt = Date.now();
    const line = words.checkIn(task.title);
    say(episode, line, [
      { action: "done", label: words.doneButton },
      { action: "more", label: words.moreButton },
      { action: "later", label: words.laterButton },
    ]);
    await react(episode, { event: "check-in", task, line });
  }

  /** Whether it is time for a word of encouragement: halfway between two asks, while they work. */
  function cheerDue(present: Presence, intervalMinutes: number): boolean {
    const coach = options.settings.coach;
    const since = Date.now() - Math.max(lastAskAt, lastCheerAt, quietAt);

    return (
      coach?.looks === true &&
      coach.cheers !== false &&
      llm() !== undefined &&
      present.idleSeconds < workingWithinSeconds &&
      present.presentMinutes >= 5 &&
      since >= Math.max(20, intervalMinutes / 2) * 60_000
    );
  }

  /** Looks at what the user is doing and cheers them on, or stays quiet when nothing fits. */
  async function cheer(): Promise<void> {
    const model = llm();
    // Whatever comes of it, the next one waits its turn.
    lastCheerAt = Date.now();

    if (!model) {
      return;
    }

    const episode = options.log.episode();
    const seen = await look(episode, "to cheer the user on");

    if (!seen || busy || options.bubbleVisible()) {
      return;
    }

    await exclusively(episode, async (stale) => {
      try {
        const { locale } = options;
        const fetch = episode.fetch(logName(model));
        const line = await writeCheer({
          ...model,
          look: seen,
          locale,
          notes: notesForLine(),
          fetch,
        });

        if (line === undefined || stale()) {
          return undefined;
        }

        say(episode, line, closeOnly(), 12_000, seen.app);
      } catch (error) {
        console.warn("The model wrote no encouragement", error);
        episode.record("failed", { what: "cheer the user on", error });
        return undefined;
      }

      // The model saw the user's screen, so its line stays out of the request to the decision model.
      return { event: "cheer", task: undefined, line: words.saw(seen.app) };
    });
  }

  /** Whoever judges the moment, or undefined when only the clock should. */
  function judgeOf(): ((episode: Episode, moment: Moment) => Promise<Verdict>) | undefined {
    const coach = options.settings.coach;

    if (coach?.judges === false) {
      return undefined;
    }

    if (coach?.decidesItself) {
      const model = llm();

      // Once a minute would be a lot to ask of Claude, whose answers are paid for one by one.
      return model?.url === undefined
        ? undefined
        : (episode, moment) =>
            pickMoment({ ...model, moment, fetch: episode.fetch(logName(model)) });
    }

    const model = decider();

    if (!model) {
      return undefined;
    }

    return async (episode, moment) => {
      const asked = { ...model, fetch: episode.fetch("decision model") };
      const verdict = await judgeMoment(asked, moment);
      const writer = llm();

      if (verdict.confidence === null || verdict.confidence >= sureFrom || !writer) {
        return verdict;
      }

      const seen = await look(episode, "because the decision model was unsure");

      if (!seen) {
        return verdict;
      }

      try {
        const doing = await describeLook({
          ...writer,
          look: seen,
          fetch: episode.fetch(logName(writer)),
        });

        return await judgeMoment(asked, { ...moment, user: { ...moment.user, doing } });
      } catch (error) {
        console.warn("Could not tell what the user is doing", error);
        episode.record("failed", { what: "tell what the user is doing", error });

        return verdict;
      }
    };
  }

  /** Whether now is the moment to ask; "unknown" when that could not be found out. */
  async function judge(
    model: (episode: Episode, moment: Moment) => Promise<Verdict>,
    present: Presence,
    front: Foreground | undefined,
    intervalMinutes: number,
  ): Promise<"ask" | "wait" | "unknown"> {
    const episode = options.log.episode();
    const tasks = source(episode, "when old");
    const now = new Date();

    try {
      const open = await tasks.openTasks();
      const task = pickTask(open, options.settings.coach?.snoozes ?? {}, now, {}, today()?.left);

      if (!task) {
        return "wait";
      }

      const minutesToNext = options.agenda.minutesToNext(now);
      const verdict = await model(episode, {
        localTime: now.toString(),
        task: { title: task.title, priority: task.priority, dueDate: task.dueDate },
        openTasks: open.length,
        usualMinutesBetweenAsks: intervalMinutes,
        ...(minutesToNext === undefined ? {} : { minutesUntilNextAppointment: minutesToNext }),
        user: {
          secondsSinceLastInput: Math.round(present.idleSeconds),
          minutesAtTheComputer: present.presentMinutes,
          ...(options.settings.coach?.sharesApp && front?.app ? { appInFront: front.app } : {}),
        },
        history: summarize(options.history.entries(), now),
      });
      episode.record("judged", verdict);

      return verdict.ask ? "ask" : "wait";
    } catch (error) {
      console.warn("Could not judge the moment; the clock decides", error);
      episode.record("failed", { what: "judge the moment", error });

      return "unknown";
    }
  }

  /** The choice for today is made, so the first task comes right away. */
  async function askAfterPicks(): Promise<void> {
    const episode = options.log.episode();
    episode.record("ask", { trigger: "picked" });
    await exclusively(episode, (stale) => ask(episode, false, stale));
  }

  /** Puts what the user typed on the list and into the choice, because no model can understand it. */
  async function pickNew(text: string): Promise<void> {
    const title = toTitle(text);

    if (title === "") {
      return;
    }

    const change = {
      kind: "add" as const,
      task: { title, dueDate: null, priority: "none" as const },
    };

    if (!keepTasks(options.log.episode(), [change])) {
      return;
    }

    const added = (await options.tasks.openTasks()).at(-1)!;

    if (picks.add(added) === "complete") {
      await askAfterPicks();
    }
  }

  async function askNow(trigger: AskTrigger): Promise<void> {
    if (busy) {
      return;
    }

    diary.end("an ask started");
    const episode = options.log.episode();
    episode.record("ask", { trigger });
    await exclusively(episode, (stale) =>
      ask(episode, trigger === "tray" || trigger === "connected", stale),
    );
  }

  options.tasks.onChange(() => {
    // The user finished or deleted the task somewhere else while seien was asking for it.
    if (
      question &&
      isOwnId(question.task.id) &&
      !options.tasks.open().some(({ id }) => id === question?.task.id)
    ) {
      question.episode.record("withdrawn", { reason: "the task is no longer open" });
      question = undefined;
      togetherUntil = undefined;

      if (!busy) {
        options.bubble().hide();
      }
    }
  });

  return {
    askNow,

    async announce(text, { button, manual = false }) {
      if (!manual) {
        const quiet =
          hushed() || togetherUntil !== undefined || judging || !free(options.presence());

        if (quiet || covered(await options.foreground()) || !free(options.presence())) {
          return false;
        }
      } else if (busy || diary.active()) {
        return false;
      }

      const buttons = button ? [{ action: "update" as const, label: button.label }] : [];
      say(options.log.episode(), text, [...buttons, ...closeOnly()], button ? undefined : 15_000);
      announced = button && { viewId, press: button.press };

      return true;
    },

    async answer(answeredView, action) {
      if (answeredView !== viewId) {
        return;
      }

      if (action === "allow" || action === "always" || action === "refuse") {
        if (approval?.viewId === answeredView) {
          approval.decide(action);
        }

        return;
      }

      if (action === "update") {
        const press = announced?.viewId === answeredView ? announced.press : undefined;
        announced = undefined;
        press?.();
        return;
      }

      if (action === "pick-enough") {
        const chosen = today();
        const episode = options.log.episode();

        if (chosen && !busy) {
          chosen.over = true;
          saveQuietly();
          say(episode, words.picks.over, [], 8_000);
          await react(episode, { event: "rest", task: undefined, line: words.picks.over });
        }

        return;
      }

      if (action === "day-start") {
        await askNow(promiseDue(Date.now()) ? "promised" : "tray");
        return;
      }

      if (action === "pick-more") {
        await askNow("tray");
        return;
      }

      if (action.startsWith("pick-")) {
        if (!busy && picks.answer(action)) {
          await askAfterPicks();
        }

        return;
      }

      if (action.startsWith("mail-")) {
        if (mailShown?.viewId === answeredView) {
          const { notice, episode } = mailShown;
          mailShown = undefined;
          episode.record("answered", { answer: action });

          if (action === "mail-stop" && notice.kind === "newsletter") {
            await stopNewsletter(notice, episode);
            return;
          }

          options.bubble().hide();

          if (action === "mail-later") {
            options.mail.later(notice);
          } else if (action === "mail-unwanted") {
            options.mail.unwanted(notice);
          } else if (action === "mail-unneeded") {
            options.mail.answerFor(notice, false);
          } else if (action === "mail-needed" || action === "mail-keep") {
            options.mail.answerFor(notice, true);
          } else {
            options.mail.settle(notice);
          }

          const mail = mailOf(notice);

          if (action === "mail-open" && mail) {
            options.mail.open(mail);
          } else if (action === "mail-list") {
            options.mail.openList();
          } else if (action !== "mail-later" && action !== "mail-none" && action !== "mail-keep") {
            const line = action === "mail-needed" ? words.mail.willTell : words.mail.willSkip;
            say(episode, line, [], 8_000);
            await react(episode, { event: "mail", task: undefined, line });
          }
        }

        return;
      }

      if (action.startsWith("diary-")) {
        if (!busy) {
          await diary.answer(action);
        }

        return;
      }

      if (action === "close" && setAside?.by === answeredView) {
        options.bubble().hide();
        return;
      }

      if (action === "close") {
        picks.end();
        diary.end("the user closed the bubble");

        if (talking && busy) {
          abandon("the user closed the bubble");
        }

        talking = false;
        void settle();
        options.bubble().hide();
        return;
      }

      const time = deferred?.times.find((choice) => choice.action === action);

      if (deferred && time) {
        if (!busy) {
          const { question: asked, timer } = deferred;
          // The minute is up for choosing, not for writing it down.
          clearTimeout(timer);
          asked.episode.record("answered", { answer: action, until: time.at.toISOString() });
          await exclusively(asked.episode, (stale) => promise(asked, time.at, stale));
        }

        return;
      }

      const answered = question;

      if (busy || !answered) {
        return;
      }

      if (action === "start" || action === "more") {
        const minutes = options.settings.coach?.togetherMinutes ?? defaultTogetherMinutes;

        if (action === "start") {
          learnFrom(answered, "start");
          options.history.add("start");
          options.deeds.add("start", answered.task.title);
        }

        answered.episode.record("answered", { answer: action, task: answered.task.title });
        await workTogether(answered, action === "more" ? moreMinutes : minutes);
        return;
      }

      togetherUntil = undefined;

      if (action === "smaller" || action === "next-step") {
        if (action === "smaller") {
          learnFrom(answered, answered.steps.length > 0 ? "too-much" : "smaller");
        }

        answered.episode.record("answered", { answer: action, task: answered.task.title });
        await exclusively(answered.episode, (stale) => shrink(answered, stale));
        return;
      }

      if (action === "step-done") {
        const step = answered.steps.at(-1);

        if (step) {
          step.outcome = "done";
          learnFrom(answered, "step-done");
          options.deeds.add("step", answered.task.title);
        }

        answered.episode.record("answered", { answer: action, task: answered.task.title });
        answered.line = words.stepDone;
        say(answered.episode, words.stepDone, answerButtons());
        await react(answered.episode, {
          event: "step-done",
          task: answered.task,
          line: words.stepDone,
        });
        return;
      }

      if (action !== "done" && action !== "later") {
        return;
      }

      question = undefined;
      learnFrom(answered, action);
      answered.episode.record("answered", { answer: action, task: answered.task.title });
      await exclusively(answered.episode, (stale) => record(answered, action, stale));
    },

    async startDiary() {
      if (busy) {
        return;
      }

      diary.end("it started anew");
      withdraw();
      noteDiary();
      await diary.start();
    },

    openTalk() {
      if (diary.active() && !busy && !diary.started()) {
        diary.end("the user wanted to talk about something else");
        talking = false;
      }

      if (talking && options.bubbleVisible()) {
        options.bubble().focus();
        return;
      }

      if (busy) {
        return;
      }

      if (setAside && !setAside.ofDiary) {
        const { view, asksForPlan } = setAside;
        options.log.record("talk-opened", { again: true });
        show(view, { focus: true });
        planView = asksForPlan ? viewId : planView;
        talking = true;
        lastTalkAt = Date.now();
        return;
      }

      void settle();
      const episode = question?.episode ?? options.log.episode();
      episode.record("talk-opened");

      if (!llm()) {
        say(episode, words.talkNeedsKey, [...(question ? answerButtons() : []), ...closeOnly()]);
        return;
      }

      sayAndListen(episode, question?.line ?? words.greeting, { focus: true });
    },

    async talk(answeredView, text) {
      if (answeredView !== viewId || busy) {
        return;
      }

      const planned = answeredView === planView;
      let worried = soundsUnsafe(text);

      if (diary.started()) {
        worried ||= await diary.heard(text);

        if (!worried) {
          return;
        }

        diary.giveWay();
      }

      const model = llm();

      if (picks.active() && !worried) {
        const taken = picks.heard(text);

        if (taken === "complete") {
          await askAfterPicks();
        }

        if (taken !== "unknown") {
          return;
        }

        if (!model) {
          await pickNew(text);
          return;
        }
      }

      if (!(model || planned || worried)) {
        return;
      }

      const episode = options.log.episode();
      episode.record("heard", { text });
      const said = planned ? words.plan : picks.question();
      await exclusively(episode, async (stale) =>
        model
          ? reply(episode, model, text, said, worried, stale)
          : worried
            ? careFor(episode, words.care.alone)
            : writeDown(episode, text),
      );
    },

    async pickToday() {
      if (busy) {
        return;
      }

      diary.end("the user wanted to choose for today");
      picks.end();
      withdraw();
      const episode = options.log.episode();
      episode.record("pick-opened");
      await exclusively(episode, async (stale) => {
        const { openTasks } = source(episode, "for the user");
        let open: CoachTask[];

        try {
          open = await openTasks();
        } catch (error) {
          console.warn("Failed to read tasks", error);
          episode.record("failed", { what: "read the tasks", error });
          open = await options.tasks.openTasks();
        }

        if (stale()) {
          return undefined;
        }

        (options.settings.coach ??= {}).pickedOn = diaryDay(new Date());

        const now = new Date();
        const plan = planNow(now);

        if (picks.offer(episode, open, { morning: false, plan })) {
          noteTold(plan, now);
          saveQuietly();

          return { event: "pick", task: undefined, line: words.picks.choose };
        }

        return askForPlan(episode, true, now, plan);
      });
    },

    async pause(how) {
      const episode = options.log.episode();
      const now = new Date();
      const until = how === "hour" ? new Date(now.getTime() + 60 * 60_000) : nextDayStart(now);
      episode.record("paused", { how, until: until.toISOString() });

      if (busy) {
        abandon("the user wanted quiet");
      }

      diary.end("the user wanted quiet");
      withdraw();
      (options.settings.coach ??= {}).pausedUntil = until.toISOString();
      saveQuietly();
      const line = how === "hour" ? words.rest.hour(clock(until)) : words.rest.day;
      say(episode, line, [], 8_000);
      tellQuiet();
      await react(episode, { event: "rest", task: undefined, line });
    },

    async resume() {
      const episode = options.log.episode();
      episode.record("resumed");
      delete options.settings.coach?.pausedUntil;
      delete options.settings.coach?.quietUntil;
      quietAt = 0;
      saveQuietly();
      tellQuiet();

      if (!busy && !diary.active() && !question) {
        say(episode, words.rest.over, [], 8_000);
        await react(episode, { event: "rest", task: undefined, line: words.rest.over });
      }
    },

    reset() {
      diary.end("the kaneo connection changed");
      abandon("the kaneo connection changed");
      talking = false;
      togetherUntil = undefined;
      void settle();
      question?.episode.record("withdrawn", { reason: "the kaneo connection changed" });
      question = undefined;

      // Also hides a question whose answer is still being recorded.
      if (viewId > 0) {
        options.bubble().hide();
      }
    },

    start() {
      tellQuiet();
      firstTimer = setTimeout(async () => {
        // The user may have asked from the tray or connected kaneo in the meantime.
        const mayAsk = () =>
          lastAskAt === 0 &&
          !hushed() &&
          !askedEnough(new Date()) &&
          !options.bubbleVisible() &&
          !options.presence().away;

        if (mayAsk() && !covered(await options.foreground()) && mayAsk()) {
          await askNow("timer");

          if (question) {
            countAsk(new Date());
          }
        }
      }, firstAskDelayMs);
      timer = setInterval(() => void tick(), checkEveryMs);
    },

    noteFinished() {
      finishedAt = Date.now();
    },

    isTogether: () => togetherUntil !== undefined,

    stop() {
      diary.end("seien closed");
      clearTimeout(firstTimer);
      clearInterval(timer);
    },
  };
}
