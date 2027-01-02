import type { Emotion } from "./performance";

export const bubbleActions = [
  // Work on the task with the avatar at the user's side, and go on for a while after that.
  "start",
  "more",
  "done",
  "later",
  // The task is too much right now: ask for a tiny first step, or for one after that.
  "smaller",
  "step-done",
  "next-step",
  // When to ask again, after "later".
  "in-an-hour",
  "today",
  "in-the-morning",
  // Whether the avatar may use a tool: this once, from now on, or not.
  "allow",
  "always",
  "refuse",
  "update",
  // Which tasks today is for, and whether to go on when they are done.
  "pick-1",
  "pick-2",
  "pick-3",
  "pick-ready",
  "pick-any",
  "pick-more",
  "pick-enough",
  // The user heard what is on today, and wants to begin.
  "day-start",
  // A mail that seems to wait for an answer.
  "mail-open",
  "mail-later",
  "mail-none",
  // Mail like this is not needed, or the list of all that came in.
  "mail-unwanted",
  "mail-list",
  // Whether the mail of a sender is needed at all.
  "mail-needed",
  "mail-unneeded",
  // A newsletter that the user never opens.
  "mail-stop",
  "mail-keep",
  // The evening talk about the day, in which seien writes the diary.
  "diary-start",
  "diary-skip",
  "diary-next",
  "diary-tomorrow",
  "diary-not-tomorrow",
  "diary-keep",
  "diary-edit",
  "diary-discard",
  "diary-open",
  "close",
] as const;
export type BubbleAction = (typeof bubbleActions)[number];

/** What the speech bubble shows: the line the avatar says and the buttons under it. */
export type BubbleView = {
  /** Goes back with the answer, so that a button of an earlier view is told apart. */
  id: number;
  text: string;
  /** The avatar is still thinking about what to say. */
  thinking?: boolean;
  /** In small letters under the line: what the avatar looked at to say this. */
  note?: string;
  buttons: { action: BubbleAction; label: string }[];
  /** A field to talk to the avatar with, when it is listening. */
  input?: { placeholder: string; send: string; value?: string };
};

/** The most the user can say at once. */
export const maxTalkLength = 2000;

export type BubbleApi = {
  /** Called with each new line to show. */
  onShow(listener: (view: BubbleView) => void): void;
  /** Called when the bubble comes on screen. */
  onAppear(listener: () => void): void;
  /** Called with the avatar's expression, which colors the bubble. */
  onMood(listener: (mood: Emotion) => void): void;
  /** The user pressed one of the buttons. */
  answer(viewId: number, action: BubbleAction): void;
  /** The user said something in the view's field. */
  talk(viewId: number, text: string): void;
  /** The user grabbed the bubble; it follows the cursor until `dragEnd`. */
  dragStart(): void;
  dragMove(): void;
  dragEnd(): void;
  /** The bubble's content needs this many CSS pixels. */
  resize(width: number, height: number): void;
};

export function isBubbleAction(value: unknown): value is BubbleAction {
  return typeof value === "string" && (bubbleActions as readonly string[]).includes(value);
}
