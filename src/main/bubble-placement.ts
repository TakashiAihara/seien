export type Rect = { x: number; y: number; width: number; height: number };
export type Tail = "bottom" | "left" | "right";

/** Where the avatar's head sits, as a fraction of the avatar window's height from its top. */
export const headTop = 0.2;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Places the bubble above the avatar's head when it fits on the screen, otherwise beside the head,
 * on the right if there is room and on the left if not. The tail points at the avatar.
 */
export function placeBubble(
  avatar: Rect,
  bubble: { width: number; height: number },
  workArea: Rect,
): { x: number; y: number; tail: Tail } {
  const head = avatar.y + Math.round(avatar.height * headTop);
  const fitX = (x: number) => clamp(x, workArea.x, workArea.x + workArea.width - bubble.width);
  const fitY = (y: number) => clamp(y, workArea.y, workArea.y + workArea.height - bubble.height);
  const aboveY = head - bubble.height;

  if (aboveY >= workArea.y) {
    return {
      x: fitX(avatar.x + Math.round((avatar.width - bubble.width) / 2)),
      y: fitY(aboveY),
      tail: "bottom",
    };
  }

  const rightX = avatar.x + Math.round(avatar.width * 0.7);

  if (rightX + bubble.width <= workArea.x + workArea.width) {
    return { x: fitX(rightX), y: fitY(head), tail: "left" };
  }

  return {
    x: fitX(avatar.x + Math.round(avatar.width * 0.3) - bubble.width),
    y: fitY(head),
    tail: "right",
  };
}

/**
 * Where the user put the bubble: the middle of one of its edges, seen from the avatar window's top
 * left corner in shares of that window's size. So the bubble keeps its place when the avatar moves or
 * changes its size, and grows away from the avatar when it has more to say.
 */
export type BubbleSpot = { x: number; y: number; edge: "top" | "bottom" };

export function isBubbleSpot(value: unknown): value is BubbleSpot {
  const spot = value as Partial<BubbleSpot> | null | undefined;

  return (
    typeof spot === "object" &&
    spot !== null &&
    Number.isFinite(spot.x) &&
    Number.isFinite(spot.y) &&
    (spot.edge === "top" || spot.edge === "bottom")
  );
}

/** The spot of a bubble that the user let go of here. */
export function spotOf(avatar: Rect, bubble: Rect): BubbleSpot {
  const aboveHead = bubble.y + bubble.height / 2 < avatar.y + avatar.height * headTop;

  return {
    x: (bubble.x + bubble.width / 2 - avatar.x) / avatar.width,
    y: (bubble.y + (aboveHead ? bubble.height : 0) - avatar.y) / avatar.height,
    edge: aboveHead ? "bottom" : "top",
  };
}

/** Places the bubble where the user put it, or as near as the screen allows. */
export function placeAtSpot(
  avatar: Rect,
  bubble: { width: number; height: number },
  workArea: Rect,
  spot: BubbleSpot,
): { x: number; y: number; tail: Tail } {
  const x = avatar.x + avatar.width * spot.x - bubble.width / 2;
  const y = avatar.y + avatar.height * spot.y - (spot.edge === "bottom" ? bubble.height : 0);
  const side = spot.x < 0.5 ? "right" : "left";

  return {
    x: clamp(Math.round(x), workArea.x, workArea.x + workArea.width - bubble.width),
    y: clamp(Math.round(y), workArea.y, workArea.y + workArea.height - bubble.height),
    tail: spot.edge === "bottom" ? "bottom" : side,
  };
}
