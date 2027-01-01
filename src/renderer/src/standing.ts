import { Quaternion } from "three";

import type { Emotion } from "../../shared/performance";
import { type Stance, stanceNames, suits } from "../../shared/stance";
import { type Facing, type PoseBone, type PoseOffsets, smoothstep, type Turn } from "./gesture";
import { type Footing, mirrorFooting, stepFooting } from "./legs";
import { type ArmPose, armPoses, turnsOf } from "./parts";

/** How one stance looks. Turns are for an avatar in VRM 1.0: forward, to its left, to its right. */
type Look = {
  left?: ArmPose;
  right?: ArmPose;
  footing?: Footing;
  spine?: Turn;
  head?: Turn;
};

/** Weight on the right leg; the other knee is loose and its foot a little to the front. */
const onOneLeg: Footing = {
  side: -0.08,
  up: -0.018,
  roll: -0.09,
  yaw: 0.1,
  leftOut: 0.05,
  leftFront: 0.1,
  leftTurn: 0.35,
  rightTurn: 0.1,
};
/** What the back does about it, so that the head stays over the feet. */
const upright: Turn = [0, 0, 0.13];
const apart: Footing = {
  up: -0.008,
  leftOut: 0.06,
  rightOut: 0.06,
  leftTurn: 0.2,
  rightTurn: 0.2,
};

const handOnHip: ArmPose = armPoses.hips(0).right!;
const folded = armPoses.chin(0);

const looks: Record<Stance, Look> = {
  straight: {},
  lean: { footing: onOneLeg, spine: upright, head: [0, 0, -0.05] },
  hip: { right: handOnHip, footing: onOneLeg, spine: upright, head: [0, 0, -0.07] },
  hips: { left: handOnHip, right: handOnHip, footing: apart, spine: [-0.03, 0, 0] },
  behind: {
    left: { upper: [0.28, -0.9, -0.42], lower: [-0.72, -0.5, -0.22] },
    right: { upper: [0.28, -0.9, -0.42], lower: [-0.72, -0.5, -0.22] },
    footing: { front: 0.02, leftTurn: 0.15, rightTurn: 0.15 },
    spine: [-0.03, 0, 0],
    head: [0, 0, 0.08],
  },
  front: {
    left: { upper: [0.3, -0.86, 0.58], lower: [-0.62, -0.62, 0.34] },
    right: { upper: [0.3, -0.86, 0.54], lower: [-0.62, -0.66, 0.34] },
    head: [0.05, 0, 0.04],
  },
  hold: {
    left: { upper: [0.3, -0.86, 0.62], lower: [-1, 0.04, 0.36] },
    // The arm that is held comes forward too, to where the hand is.
    right: { upper: [0.32, -0.92, 0.24], lower: [0.12, -0.95, 0.3] },
    footing: { ...onOneLeg, leftOut: 0, leftTurn: 0.05 },
    spine: upright,
    head: [0.06, 0, -0.08],
  },
  think: { ...folded, footing: onOneLeg, spine: upright, head: [0.04, 0, -0.1] },
};

const armBones = ["leftUpperArm", "leftLowerArm", "rightUpperArm", "rightLowerArm"] as const;
type ArmBone = (typeof armBones)[number];
type Arms = Record<ArmBone, Quaternion>;

/** An arm on its way to the front or the back of the body, or from there. */
const beside: Record<"front" | "back", ArmPose> = {
  front: { upper: [0.45, -0.85, 0.25], lower: [0.25, -0.85, 0.5] },
  back: { upper: [0.45, -0.85, -0.3], lower: [0.3, -0.85, -0.45] },
};

/** How the avatar stands: `by` is where its arms pass on their way there. */
type Standing = { arms: Arms; by: Arms; offsets: PoseOffsets; footing: Footing };

/** Where the arms of an avatar hang when nothing holds them. */
const hanging: ArmPose = {
  upper: [Math.cos(1.2), -Math.sin(1.2), 0],
  lower: [Math.cos(1.2), -Math.sin(1.2), 0],
};

/** What a stance is in an avatar's own turns. `mirrored` exchanges left and right. */
export function standingIn(stance: Stance, mirrored: boolean, facing: Facing): Standing {
  const look = looks[stance];
  const [left, right] = mirrored ? [look.right, look.left] : [look.left, look.right];
  const arms = {} as Arms;
  const by = {} as Arms;

  for (const [side, pose] of [
    ["left", left],
    ["right", right],
  ] as const) {
    const outward = (side === "left" ? 1 : -1) * facing.raiseLeft === 1 ? 1 : -1;
    const way = pose && (pose.lower[2] < 0 ? beside.back : beside.front);
    const turns = (one: ArmPose) => turnsOf(one, outward, facing.forward);
    [arms[`${side}UpperArm`], arms[`${side}LowerArm`]] = turns(pose ?? hanging);
    [by[`${side}UpperArm`], by[`${side}LowerArm`]] = turns(way ?? hanging);
  }

  const footing = look.footing ?? {};
  const turnOf = ([x, y, z]: Turn = [0, 0, 0]): Turn => [
    facing.forward * x,
    mirrored ? -y : y,
    facing.forward * (mirrored ? -z : z),
  ];
  const yaw = (footing.yaw ?? 0) * (mirrored ? -1 : 1);
  const head = turnOf(look.head);

  return {
    arms,
    by,
    // The face stays toward the viewer when the body turns.
    offsets: {
      turns: { spine: turnOf(look.spine), head: [head[0], head[1] - yaw, head[2]] },
    },
    footing: mirrored ? mirrorFooting(footing) : footing,
  };
}

/** Leads an arm from one pose to another on a curve past `leave` and `arrive`. */
export function alongArc(
  from: Quaternion,
  leave: Quaternion,
  arrive: Quaternion,
  to: Quaternion,
  share: number,
): Quaternion {
  if (from.angleTo(to) < 0.01) {
    return to.clone();
  }

  const between = (a: Quaternion, b: Quaternion) => a.clone().slerp(b, share);
  const first = between(from, leave);
  const middle = between(leave, arrive);
  const last = between(arrive, to);

  return between(between(first, middle), between(middle, last));
}

function blend(from: Standing, to: Standing, share: number): Standing {
  const arms = {} as Arms;
  const by = {} as Arms;

  for (const bone of armBones) {
    arms[bone] = alongArc(from.arms[bone], from.by[bone], to.by[bone], to.arms[bone], share);
    by[bone] = from.by[bone].clone().slerp(to.by[bone], share);
  }

  const turns: Partial<Record<PoseBone, Turn>> = {};

  for (const bone of ["spine", "head"] as const) {
    const a = from.offsets.turns[bone] ?? [0, 0, 0];
    const b = to.offsets.turns[bone] ?? [0, 0, 0];
    turns[bone] = [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * share) as unknown as Turn;
  }

  return {
    arms,
    by,
    offsets: { turns },
    footing: stepFooting(from.footing, to.footing, share),
  };
}

/** How long it takes to change from one stance to another. */
export const moveSeconds = 1.4;

/** Keeps how the avatar stands, and moves it smoothly from one stance to the next. */
export function createStance(random: () => number = Math.random): {
  /** Takes another stance than the present one: the wanted one if it can. */
  move(
    how: { wanted: Stance | "any"; emotion: Emotion; quiet: boolean },
    facing: Facing,
    now: number,
  ): Stance;
  at(facing: Facing, now: number): Standing;
  isMoving(now: number): boolean;
  reset(): void;
} {
  let stance: Stance = "straight";
  let to: Standing | undefined;
  let from: Standing | undefined;
  let start = Number.NEGATIVE_INFINITY;

  function at(facing: Facing, now: number): Standing {
    to ??= standingIn(stance, false, facing);
    const share = smoothstep((now - start) / moveSeconds);

    return from && share < 1 ? blend(from, to, share) : to;
  }

  return {
    move({ wanted, emotion, quiet }, facing, now) {
      from = at(facing, now);
      const fitting = stanceNames.filter((name) => name !== stance && suits(name, emotion, quiet));
      stance =
        wanted !== "any" && fitting.includes(wanted)
          ? wanted
          : fitting[Math.floor(random() * fitting.length)]!;
      to = standingIn(stance, random() < 0.5, facing);
      start = now;

      return stance;
    },

    at,

    isMoving: (now) => now - start < moveSeconds,

    reset() {
      stance = "straight";
      to = undefined;
      from = undefined;
      start = Number.NEGATIVE_INFINITY;
    },
  };
}
