import type { Point } from "../shared/api";
import type { Rect } from "./placement";

/** How often it looks where the cursor is. */
export const gazeEveryMs = 100;

/**
 * Where the cursor is, seen from the window's top left corner, when it is within half the window's
 * height of the window.
 */
export function nearby(cursor: Point, window: Rect): Point | undefined {
  const x = cursor.x - window.x;
  const y = cursor.y - window.y;
  const reach = window.height / 2;
  const away = Math.hypot(Math.max(-x, 0, x - window.width), Math.max(-y, 0, y - window.height));

  return away <= reach ? { x, y } : undefined;
}

/** Tells the avatar where the cursor is while it is near, and once when it has gone. */
export function createGaze(host: {
  /** False while the avatar should not look at the cursor. */
  allowed(): boolean;
  cursor(): Point;
  window(): Rect;
  send(point: Point | null): void;
}): { look(): void } {
  let last: Point | null = null;

  return {
    look() {
      const point = (host.allowed() ? nearby(host.cursor(), host.window()) : undefined) ?? null;

      if (point?.x === last?.x && point?.y === last?.y) {
        return;
      }

      last = point;
      host.send(point);
    },
  };
}
