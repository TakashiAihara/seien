import type { Point } from "../shared/api";
import type { Rect } from "./placement";

/** How often it looks where the cursor is. */
export const gazeEveryMs = 100;

/** A cursor that is far away gets a look only now and then, after a break of this many seconds. */
export const farBreak = { from: 120, to: 300 };
/** How long such a look lasts. */
export const farSeconds = 4;

const from = (cursor: Point, window: Rect): Point => ({
  x: cursor.x - window.x,
  y: cursor.y - window.y,
});

/**
 * Where the cursor is, seen from the window's top left corner, when it is within half the window's
 * height of the window.
 */
export function nearby(cursor: Point, window: Rect): Point | undefined {
  const { x, y } = from(cursor, window);
  const reach = window.height / 2;
  const away = Math.hypot(Math.max(-x, 0, x - window.width), Math.max(-y, 0, y - window.height));

  return away <= reach ? { x, y } : undefined;
}

/**
 * Tells the avatar where the cursor is while it is near, now and then also when it moves far away,
 * and once when there is nothing to look at any more.
 */
export function createGaze(host: {
  /** False while the avatar should not look at the cursor. */
  allowed(): boolean;
  /** False while it should not look far, because nobody would see it or it would bother the user. */
  allowedFar(): boolean;
  /** The time in seconds. */
  now(): number;
  random(): number;
  cursor(): Point;
  window(): Rect;
  send(point: Point | null): void;
}): { look(): void } {
  const nextBreak = () => farBreak.from + host.random() * (farBreak.to - farBreak.from);
  let last: Point | null = null;
  let before: Point | undefined;
  let farFrom = host.now() + nextBreak();
  /** While it looks far: when that ends. */
  let farUntil: number | undefined;

  /** Whether the far cursor gets a look now. The look begins only when the cursor moves. */
  function looksFar(cursor: Point): boolean {
    const now = host.now();

    if (farUntil !== undefined && (now >= farUntil || !host.allowedFar())) {
      farUntil = undefined;
      farFrom = now + nextBreak();
    }

    const moved = before !== undefined && (before.x !== cursor.x || before.y !== cursor.y);

    if (farUntil === undefined && moved && now >= farFrom && host.allowedFar()) {
      farUntil = now + farSeconds;
    }

    return farUntil !== undefined;
  }

  return {
    look() {
      const cursor = host.cursor();
      const window = host.window();
      const near = nearby(cursor, window);
      const point =
        host.allowed() && (near !== undefined || looksFar(cursor)) ? from(cursor, window) : null;
      before = cursor;

      if (point?.x === last?.x && point?.y === last?.y) {
        return;
      }

      last = point;
      host.send(point);
    },
  };
}
