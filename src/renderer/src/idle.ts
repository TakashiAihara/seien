import type { Quaternion } from "three";

import type { Emotion } from "../../shared/performance";
import type { Liveliness } from "../../shared/api";
import type { Gaze } from "./attention";
import {
  envelope,
  type Facing,
  type PoseBone,
  type PoseOffsets,
  smoothstep,
  type Turn,
} from "./gesture";
import { type Footing, mirrorFooting } from "./legs";
import { type ArmPose, turnsOf } from "./parts";

type Kind = {
  seconds: number;
  with: readonly Emotion[];
  /** Fits moments that need calm. */
  quiet?: true;
  /** Catches the eye, so that it comes only every few minutes. */
  rare?: true;
  /** How likely it is at a time of day, next to the others; 1 when absent. */
  morning?: number;
  night?: number;
};

/** What the avatar does by itself when nothing happens. */
export const fidgets = {
  look: { seconds: 4.5, with: ["neutral", "happy", "relaxed", "surprised", "sad"], quiet: true },
  sway: { seconds: 4.8, with: ["neutral", "happy", "relaxed"] },
  heels: { seconds: 2.6, with: ["neutral", "happy", "surprised"], morning: 2, night: 0.3 },
  tilt: { seconds: 3, with: ["neutral", "happy", "relaxed", "surprised"] },
  stretch: { seconds: 3.8, with: ["neutral", "happy", "relaxed"], rare: true, morning: 3 },
  yawn: { seconds: 4, with: ["neutral", "relaxed"], rare: true, night: 3 },
  swing: { seconds: 5, with: ["neutral", "happy", "relaxed"], rare: true, night: 0.5 },
  dance: { seconds: 6.4, with: ["neutral", "happy"], rare: true, night: 0 },
  drowse: { seconds: 5.5, with: ["neutral", "relaxed"], rare: true, morning: 0.3, night: 3 },
} as const satisfies Record<string, Kind>;
export type Fidget = keyof typeof fidgets;
const fidgetNames = Object.keys(fidgets) as Fidget[];

/** How likely a fidget is at this hour. In the afternoon nobody nods off in front of the user. */
function likelihood(name: Fidget, hour: number): number {
  const kind: Kind = fidgets[name];

  if (hour >= 5 && hour < 10) {
    return kind.morning ?? 1;
  }

  return hour >= 22 || hour < 5 ? (kind.night ?? 1) : name === "drowse" ? 0 : 1;
}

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

/** How far the head has sunk while the avatar nods off: slowly down, and up with a start. */
function sinking(t: number): number {
  const share = t / fidgets.drowse.seconds;

  return share <= 0 || share >= 0.86
    ? 0
    : share < 0.75
      ? smoothstep(share / 0.75)
      : 1 - smoothstep((share - 0.75) / 0.11);
}

/** How far the eyes close. */
export function squint(fidget: Fidget, t: number): number {
  if (fidget === "drowse") {
    return Math.min(1.3 * sinking(t), 1);
  }

  return fidget === "stretch" || fidget === "yawn" ? ease(t, fidgets[fidget].seconds) : 0;
}

/** How far the mouth opens. */
export const gape = (fidget: Fidget, t: number): number =>
  fidget === "yawn" ? 0.8 * ease(t - 0.4, fidgets.yawn.seconds - 1) : 0;

const stretched: ArmPose = { upper: [0.42, 1, 0.05], lower: [0.05, 1, -0.05] };
/** A hand in front of the mouth. */
const covering: ArmPose = { upper: [0.28, -0.85, 0.5], lower: [-0.42, 1, 0.42] };
const dancing = (beat: number): ArmPose => ({
  upper: [0.5, -0.85, 0.3],
  lower: [0.3 + 0.25 * beat, 0.45 + 0.35 * beat, 0.8],
});

export type FidgetPose = {
  offsets: PoseOffsets;
  footing: Footing;
  arms: { weight: number; turns: Partial<Record<PoseBone, Quaternion>> };
};

function armsIn(
  facing: Facing,
  left: ArmPose | undefined,
  right?: ArmPose,
): FidgetPose["arms"]["turns"] {
  const outward = facing.raiseLeft;
  const turns: FidgetPose["arms"]["turns"] = {};

  if (left) {
    [turns.leftUpperArm, turns.leftLowerArm] = turnsOf(left, outward, facing.forward);
  }

  if (right) {
    const other = outward === 1 ? -1 : 1;
    [turns.rightUpperArm, turns.rightLowerArm] = turnsOf(right, other, facing.forward);
  }

  return turns;
}

/** What a fidget adds to how the avatar stands `t` seconds after it began. */
export function fidgetPose(fidget: Fidget, t: number, side: 1 | -1, facing: Facing): FidgetPose {
  const { seconds } = fidgets[fidget];
  const e = ease(t, seconds);
  const turns: Partial<Record<PoseBone, Turn>> = {};
  const pose: FidgetPose = {
    offsets: { turns },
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
      pose.arms = { weight: e, turns: armsIn(facing, stretched, stretched) };
      break;
    }
    case "yawn": {
      turns.spine = [-fwd * 0.05 * e, 0, 0];
      turns.head = [-fwd * 0.12 * e, 0, 0];
      pose.arms = {
        weight: e,
        turns: side === 1 ? armsIn(facing, covering) : armsIn(facing, undefined, covering),
      };
      break;
    }
    case "drowse": {
      const sunk = sinking(t);
      turns.head = [fwd * 0.36 * sunk, 0, fwd * side * 0.1 * sunk];
      turns.neck = [fwd * 0.12 * sunk, 0, 0];
      turns.spine = [fwd * 0.05 * sunk, 0, 0];
      pose.footing = { up: -0.012 * sunk };
      break;
    }
    case "swing": {
      // It stands on one leg and lets the other dangle.
      const s = wave(t, 3, seconds);
      const dangling: Footing = {
        side: -0.09 * e,
        roll: -0.05 * e,
        leftUp: (0.07 + 0.02 * s * s) * e,
        leftFront: 0.16 * s * e,
        leftHeel: 0.25 * e,
      };
      turns.spine = [0, 0, fwd * side * 0.1 * e];
      pose.footing = side === 1 ? dangling : mirrorFooting(dangling);
      break;
    }
    case "dance": {
      const s = wave(t, 3, seconds);
      const beat = wave(t, 6, seconds);
      turns.spine = [0, fwd * 0.08 * s * e, fwd * 0.07 * s * e];
      turns.head = [fwd * 0.05 * beat * e, 0, -fwd * 0.12 * s * e];
      pose.footing = {
        side: 0.08 * s * e,
        roll: 0.06 * s * e,
        up: (-0.035 - 0.02 * beat) * e,
        leftOut: 0.05 * e,
        rightOut: 0.05 * e,
        leftTurn: 0.15 * e,
        rightTurn: 0.15 * e,
        leftUp: 0.05 * Math.max(0, -s) * e,
        leftHeel: 0.45 * Math.max(0, -s) * e,
        rightUp: 0.05 * Math.max(0, s) * e,
        rightHeel: 0.45 * Math.max(0, s) * e,
      };
      pose.arms = { weight: e, turns: armsIn(facing, dancing(s), dancing(-s)) };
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

/** How much longer the avatar waits between its moves, next to what is usual. */
const waits: Record<Exclude<Liveliness, "still">, number> = {
  quiet: 2,
  few: 2,
  normal: 1,
  many: 0.5,
};

/** Seconds between small moves, and between those that catch the eye. */
const smallEvery = [20, 45] as const;
const rareEvery = [150, 330] as const;

/** Decides when the avatar moves by itself, and how, without doing the same twice in a row. */
export function createIdle(random: () => number = Math.random): {
  /** Something else happened, so the next move can wait. */
  wait(now: number): void;
  next(
    now: number,
    state: {
      liveliness: Liveliness;
      emotion: Emotion;
      busy: boolean;
      /** The hour of the day. */
      hour: number;
    },
  ): IdleMove | undefined;
} {
  let smallAt: number | undefined;
  let rareAt: number | undefined;
  let last: Fidget | undefined;
  const between = ([least, most]: readonly [number, number]) => least + random() * (most - least);

  function pick(
    rare: boolean,
    { liveliness, emotion, hour }: { liveliness: Liveliness; emotion: Emotion; hour: number },
  ): Fidget | undefined {
    const fitting = fidgetNames.flatMap((name) => {
      const kind: Kind = fidgets[name];
      const fits =
        name !== last &&
        (kind.rare === true) === rare &&
        kind.with.includes(emotion) &&
        (liveliness !== "quiet" || kind.quiet === true);

      return fits ? [{ name, share: likelihood(name, hour) }] : [];
    });
    let left = random() * fitting.reduce((sum, { share }) => sum + share, 0);

    return fitting.find(({ share }) => share > 0 && (left -= share) < 0)?.name;
  }

  return {
    wait(now) {
      smallAt = now + between([15, 30]);
      rareAt = Math.max(rareAt ?? 0, now + 60);
    },

    next(now, state) {
      const { liveliness, busy } = state;

      if (liveliness === "still") {
        smallAt = undefined;
        rareAt = undefined;

        return undefined;
      }

      smallAt ??= now + between([8, 15]);
      rareAt ??= now + between([60, 120]);

      if (busy) {
        smallAt = Math.max(smallAt, now + 2);
        rareAt = Math.max(rareAt, now + 2);
      }

      const rare = now >= rareAt;

      if (!rare && now < smallAt) {
        return undefined;
      }

      const wait = waits[liveliness];
      smallAt = now + wait * between(smallEvery);

      if (rare) {
        rareAt = now + wait * between(rareEvery);
      }

      // Half of the small moves are another stance.
      const next = rare || random() >= 0.5 ? pick(rare, state) : undefined;
      last = next;

      return next ? { move: next, side: random() < 0.5 ? 1 : -1 } : { move: "stance" };
    },
  };
}
