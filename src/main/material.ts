import { readJsonFile, writeJsonFile } from "./json-file";

/** What the user said in a talk, and what the avatar answered. */
export type TalkEntry = {
  at: string;
  user: string;
  /** Absent when the answer came from the user's screen or another program. */
  avatar?: string;
  /** The day of the diary it was said for. */
  diary?: string;
  /** What the avatar had asked, for the diary. */
  asked?: string;
};

export const reactionAnswers = [
  "done",
  "start",
  "step-done",
  "later",
  "smaller",
  "too-much",
] as const;
export type ReactionAnswer = (typeof reactionAnswers)[number];

/** Answers that say the way of asking worked; the others say that it did not. */
export const goodAnswers: ReadonlySet<ReactionAnswer> = new Set(["done", "start", "step-done"]);

/** How the user answered one ask. */
export type ReactionEntry = {
  at: string;
  /** What was asked: the whole task or a tiny step of it. */
  asked: "task" | "step";
  answer: ReactionAnswer;
  minutesUntilAnswer: number;
  /** Only for tasks on seien's own list. Anyone may have written the others. */
  task?: string;
  /** What the avatar said; only together with `task`. */
  line?: string;
};

type State = {
  talks: TalkEntry[];
  reactions: ReactionEntry[];
  /** How many of the reactions no review has seen. */
  newReactions: number;
  /** Notes, and names of ways, that the user took out since the last review, which must not come back from the same talk. */
  takenOut: string[];
  /** When the last review was tried, and how many in a row failed. */
  reviewedAt?: string;
  failures: number;
};

const maxTalks = 60;
const maxReactions = 100;
const maxTakenOut = 30;

const restMs = 10 * 60_000;
const reviewEveryMs = 60 * 60_000;
const enoughReactions = 10;

const empty: State = { talks: [], reactions: [], newReactions: 0, takenOut: [], failures: 0 };

function stateIn(value: unknown): State {
  const state = value as Partial<State> | null;

  if (!Array.isArray(state?.talks) || !Array.isArray(state.reactions)) {
    throw new TypeError("The file holds no material");
  }

  return {
    ...empty,
    ...state,
    talks: state.talks.filter((entry) => typeof entry?.user === "string"),
    reactions: state.reactions.filter((entry) => reactionAnswers.includes(entry?.answer)),
  };
}

export type Material = Pick<State, "talks" | "reactions" | "newReactions" | "takenOut">;

/** What happened since the last review of the memory. It survives a restart. */
export type MaterialStore = {
  current(): Material;
  heard(entry: TalkEntry): void;
  reacted(entry: ReactionEntry): void;
  /** The user removed these notes themselves. */
  tookOut(notes: readonly string[]): void;
  /** Whether it is time for a review. */
  due(now: Date): boolean;
  /** A review of `seen` ended. After a failure everything stays for the next one. */
  reviewed(seen: Material, ok: boolean, now: Date): void;
  clear(): void;
  /** Lets go of what the user said, and keeps how they answered. */
  forgetTalks(): void;
  /** Lets go of what the user said for the diary. */
  forgetDiary(): void;
};

export function createMaterial(file: string): MaterialStore {
  let state = readJsonFile(file, stateIn, empty);

  function save(next: State): void {
    state = next;

    try {
      writeJsonFile(file, state);
    } catch (error) {
      // It still counts until seien ends.
      console.warn("Failed to write what the memory grows from", error);
    }
  }

  return {
    current: () => state,

    heard: (entry) => save({ ...state, talks: [...state.talks, entry].slice(-maxTalks) }),

    reacted: (entry) =>
      save({
        ...state,
        reactions: [...state.reactions, entry].slice(-maxReactions),
        newReactions: state.newReactions + 1,
      }),

    tookOut(notes) {
      if (notes.length > 0) {
        save({ ...state, takenOut: [...state.takenOut, ...notes].slice(-maxTakenOut) });
      }
    },

    due(now) {
      const since = (at: string | undefined) =>
        at === undefined ? Infinity : now.getTime() - Date.parse(at);
      // A model that keeps failing is asked less and less often, down to once a day.
      const wait = Math.min(reviewEveryMs * 2 ** state.failures, 24 * reviewEveryMs);

      return (
        since(state.reviewedAt) >= wait &&
        ((state.talks.length > 0 && since(state.talks.at(-1)!.at) >= restMs) ||
          state.newReactions >= enoughReactions)
      );
    },

    reviewed(seen, ok, now) {
      const reviewedAt = now.toISOString();

      if (!ok) {
        save({ ...state, reviewedAt, failures: state.failures + 1 });
        return;
      }

      save({
        // The reactions stay, because a pattern shows only over many of them.
        ...state,
        talks: state.talks.filter((entry) => !seen.talks.includes(entry)),
        newReactions: Math.max(0, state.newReactions - seen.newReactions),
        takenOut: state.takenOut.filter((note) => !seen.takenOut.includes(note)),
        reviewedAt,
        failures: 0,
      });
    },

    clear: () => save(empty),
    forgetDiary: () =>
      save({ ...state, talks: state.talks.filter(({ diary }) => diary === undefined) }),
    forgetTalks: () => save({ ...state, talks: [] }),
  };
}
