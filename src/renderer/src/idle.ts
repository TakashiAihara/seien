import type { Quaternion } from "three";

import type { Emotion } from "../../shared/performance";
import type { Liveliness } from "../../shared/api";
import type { Gaze } from "./attention";
import { envelope, type Facing, type PoseBone, type PoseOffsets, type Turn } from "./gesture";
import type { Footing } from "./legs";
import { type ArmPose, turnsOf } from "./parts";

/** Small things the avatar does by itself when nothing happens. */
export const fidgets = {
  look: { seconds: 4.5, with: ["neutral", "happy", "relaxed", "surprised", "sad"], quiet: true },
  stretch: { seconds: 3.8, with: ["neutral", "happy", "relaxed"] },
  sway: { seconds: 4.8, with: ["neutral", "happy", "relaxed"] },
  heels: { seconds: 2.6, with: ["neutral", "happy", "surprised"] },
  tilt: { seconds: 3, with: ["neutral", "happy", "relaxed", "surprised"] },
} as const satisfies Record<string, { seconds: number; with: readonly Emotion[]; quiet?: true }>;
export type Fidget = keyof typeof fidgets;
const fidgetNames = Object.keys(fidgets) as Fidget[];

const wave = (t: number, cycles: number, seconds: number) =>
  Math.sin((2 * Math.PI * cycles * t) / seconds);

/** Eases in and out more slowly than a motion that means something. */
const ease = (t: number, seconds: number) => envelope(t / 2.5, seconds / 2.5);

/** Where the eyes wander while the avatar looks around: to one side, and then to the other. */
export function wanderingGaze(fidget: Fidget, t: number, side: 1 | -1): Gaze | undefined {
  const { seconds } = fidgets.look;

  if (fidget !== "look" || t < 0 || t > seconds) {
    return undefined;
  }

  return t < seconds * 0.45
    ? { yaw: 0.5 * side, pitch: -0.08 }
    : t < seconds * 0.85
      ? { yaw: -0.4 * side, pitch: 0.06 }
      : { yaw: 0, pitch: 0 };
}

/** How far the eyes close: a good stretch shuts them. */
export const squint = (fidget: Fidget, t: number): number =>
  fidget === "stretch" ? ease(t, fidgets.stretch.seconds) : 0;

const stretched: ArmPose = { upper: [0.42, 1, 0.05], lower: [0.05, 1, -0.05] };

export type FidgetPose = {
  offsets: PoseOffsets;
  footing: Footing;
  arms: { weight: number; turns: Partial<Record<PoseBone, Quaternion>> };
};

/** What a fidget adds to how the avatar stands `t` seconds after it began. */
export function fidgetPose(fidget: Fidget, t: number, side: 1 | -1, facing: Facing): FidgetPose {
  const { seconds } = fidgets[fidget];
  const e = ease(t, seconds);
  const turns: Partial<Record<PoseBone, Turn>> = {};
  const pose: FidgetPose = {
    offsets: { turns, lift: 0 },
    footing: {},
    arms: { weight: 0, turns: {} },
  };

  if (e === 0) {
    return pose;
  }

  const fwd = facing.forward;

  switch (fidget) {
    case "look":
      break;
    case "stretch": {
      turns.spine = [-fwd * 0.1 * e, 0, fwd * side * 0.05 * wave(t, 1, seconds) * e];
      turns.head = [-fwd * 0.14 * e, 0, 0];
      pose.footing = { leftHeel: 0.3 * e, rightHeel: 0.3 * e, up: 0.04 * e };
      const outward = facing.raiseLeft;
      const [leftUpperArm, leftLowerArm] = turnsOf(stretched, outward, fwd);
      const [rightUpperArm, rightLowerArm] = turnsOf(stretched, outward === 1 ? -1 : 1, fwd);
      pose.arms = {
        weight: e,
        turns: { leftUpperArm, leftLowerArm, rightUpperArm, rightLowerArm },
      };
      break;
    }
    case "sway": {
      const s = wave(t, 2, seconds) * e * side;
      turns.spine = [0, 0, fwd * 0.05 * s];
      turns.head = [0, 0, -fwd * 0.06 * s];
      pose.footing = {
        side: 0.05 * s,
        roll: 0.04 * s,
        up: -0.008 * e,
        leftHeel: 0.2 * Math.max(0, -s),
        rightHeel: 0.2 * Math.max(0, s),
      };
      break;
    }
    case "heels": {
      const lift = Math.max(0, wave(t, 2, seconds)) * e;
      pose.footing = { leftHeel: 0.4 * lift, rightHeel: 0.4 * lift, up: 0.055 * lift };
      break;
    }
    case "tilt":
      turns.head = [0, 0, fwd * side * 0.18 * e];
      turns.neck = [0, 0, fwd * side * 0.07 * e];
      break;
  }

  return pose;
}

export type IdleMove = { move: "stance" } | { move: Fidget; side: 1 | -1 };

/** After something happened, the avatar feels the same for so long. */
export const moodSeconds = 180;

/** Decides when the avatar moves by itself, and how, without doing the same twice in a row. */
export function createIdle(random: () => number = Math.random): {
  /** Something else happened, so the next move can wait. */
  wait(now: number): void;
  next(
    now: number,
    state: { liveliness: Liveliness; emotion: Emotion; busy: boolean },
  ): IdleMove | undefined;
} {
  let at: number | undefined;
  let last: Fidget | undefined;
  const between = (least: number, most: number) => least + random() * (most - least);

  return {
    wait(now) {
      at = now + between(15, 30);
    },

    next(now, { liveliness, emotion, busy }) {
      at ??= now + between(8, 15);

      if (liveliness === "still") {
        at = undefined;

        return undefined;
      }

      if (busy) {
        at = Math.max(at, now + 2);
      }

      if (now < at) {
        return undefined;
      }

      const quiet = liveliness === "quiet";
      at = now + (quiet ? between(40, 80) : between(20, 45));
      const fitting = fidgetNames.filter((name) => {
        const fidget: { with: readonly Emotion[]; quiet?: true } = fidgets[name];

        return name !== last && fidget.with.includes(emotion) && (!quiet || fidget.quiet);
      });

      if (fitting.length === 0 || random() < 0.5) {
        last = undefined;

        return { move: "stance" };
      }

      last = fitting[Math.floor(random() * fitting.length)]!;

      return { move: last, side: random() < 0.5 ? 1 : -1 };
    },
  };
}
