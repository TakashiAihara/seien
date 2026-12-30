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
