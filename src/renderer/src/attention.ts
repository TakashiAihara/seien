import type { Point } from "../../shared/api";
import type { Facing, PoseOffsets } from "./gesture";

/** How long it keeps its eyes on the cursor, and how long it then looks away. */
export const lookSeconds = 4;
export const restSeconds = 8;
/** A cursor that lies still stops being interesting. */
const stillSeconds = 1.5;

/** Angles from straight ahead, in radians: `yaw` to the viewer's right, `pitch` down. */
export type Gaze = { yaw: number; pitch: number };

const most = { yaw: 0.6, pitch: 0.35 };
const clamp = (value: number, limit: number) => Math.min(Math.max(value, -limit), limit);

/** The angles to look at `at` with, from a head at `head`, `depth` pixels behind the screen. */
export function gazeAt(at: Point, head: Point, depth: number): Gaze {
  return {
    yaw: clamp(Math.atan2(at.x - head.x, depth), most.yaw),
    pitch: clamp(Math.atan2(at.y - head.y, depth), most.pitch),
  };
}

/** Moves the gaze toward where it should be, fast at first and then slower. */
export function gazeStep(gaze: Gaze, goal: Gaze, delta: number): Gaze {
  const share = 1 - Math.exp(-6 * delta);

  return {
    yaw: gaze.yaw + (goal.yaw - gaze.yaw) * share,
    pitch: gaze.pitch + (goal.pitch - gaze.pitch) * share,
  };
}

/** The head's part of the gaze: all of it when the avatar cannot turn its eyes. */
export function headOffsets(gaze: Gaze, eyes: boolean, facing: Facing): PoseOffsets {
  const share = eyes ? 0.4 : 0.7;

  return {
    turns: { head: [facing.forward * gaze.pitch * share, gaze.yaw * share, 0] },
    lift: 0,
  };
}

/** The eyes' part of the gaze, in degrees. */
export function eyeDegrees({ yaw, pitch }: Gaze): Gaze {
  const degrees = (0.6 * 180) / Math.PI;

  return { yaw: yaw * degrees, pitch: pitch * degrees };
}

/** Decides when the cursor is worth a look: now and then, and never for long. */
export function createAttention(): {
  see(point: Point | null, now: number): void;
  /** What to look at now, if anything. */
  target(now: number): Point | undefined;
} {
  let point: Point | null = null;
  let movedAt = Number.NEGATIVE_INFINITY;
  let since: number | undefined;
  let restUntil = Number.NEGATIVE_INFINITY;

  return {
    see(next, now) {
      point = next;
      movedAt = now;
    },

    target(now) {
      const interesting = point !== null && now - movedAt < stillSeconds;

      if (since === undefined) {
        if (!interesting || now < restUntil) {
          return undefined;
        }

        since = now;
      } else if (!interesting || now - since >= lookSeconds) {
        since = undefined;
        restUntil = now + restSeconds;

        return undefined;
      }

      return point ?? undefined;
    },
  };
}

/** A stroke shorter than this is a trembling hand. */
const strokePixels = 12;
/** So many strokes, one way and then the other, within so many seconds are petting. */
const strokes = 5;
const petSeconds = 2.5;
const petAgainSeconds = 10;

/** Tells petting, back and forth over the head without a button, from passing by. */
export function createPetting(): {
  /** Takes a pointer move; true when it completes the petting. */
  move(at: { x: number; onHead: boolean; pressed: boolean }, now: number): boolean;
} {
  let turnedAt: number[] = [];
  let direction = 0;
  let extreme: number | undefined;
  let againFrom = Number.NEGATIVE_INFINITY;

  function forget(): void {
    turnedAt = [];
    direction = 0;
    extreme = undefined;
  }

  return {
    move({ x, onHead, pressed }, now) {
      if (!onHead || pressed || now < againFrom) {
        forget();

        return false;
      }

      extreme ??= x;
      const travelled = x - extreme;

      if (Math.sign(travelled) === direction) {
        extreme = x;

        return false;
      }

      if (Math.abs(travelled) < strokePixels) {
        return false;
      }

      direction = Math.sign(travelled);
      extreme = x;
      turnedAt = [...turnedAt.filter((time) => now - time < petSeconds), now];

      if (turnedAt.length < strokes) {
        return false;
      }

      forget();
      againFrom = now + petAgainSeconds;

      return true;
    },
  };
}
