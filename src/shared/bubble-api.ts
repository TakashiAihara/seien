export const bubbleActions = ["done", "later", "close"] as const;
export type BubbleAction = (typeof bubbleActions)[number];

/** What the speech bubble shows: the line the avatar says and the buttons under it. */
export type BubbleView = {
  /** Goes back with the answer, so that a button of an earlier view is told apart. */
  id: number;
  text: string;
  buttons: { action: BubbleAction; label: string }[];
};

export type BubbleApi = {
  /** Called with each new line to show. */
  onShow(listener: (view: BubbleView) => void): void;
  /** The user pressed one of the buttons. */
  answer(viewId: number, action: BubbleAction): void;
  /** The bubble's content needs this many CSS pixels. */
  resize(width: number, height: number): void;
};

export function isBubbleAction(value: unknown): value is BubbleAction {
  return typeof value === "string" && (bubbleActions as readonly string[]).includes(value);
}
