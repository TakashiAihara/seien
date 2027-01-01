import { Quaternion, Vector3 } from "three";

import type { Facing } from "./gesture";

export const sides = ["left", "right"] as const;
export type Side = (typeof sides)[number];

/**
 * Where the hips and the feet are, as numbers that can be added and blended. All are 0 when the
 * avatar stands as it was made. Lengths are shares of the length of its legs, angles are radians,
 * and left and right are the avatar's own.
 */
const keys = [
  /** The hips to the left, up, and to the front. */
  "side",
  "up",
  "front",
  /** The left hip above the right one, and the body turned to its left. */
  "roll",
  "yaw",
  /** Each foot away from the other, up, and to the front. */
  "leftOut",
  "leftUp",
  "leftFront",
  "rightOut",
  "rightUp",
  "rightFront",
  /** The toes turned away from the other foot, and the heel lifted with the toes on the floor. */
  "leftTurn",
  "leftHeel",
  "rightTurn",
  "rightHeel",
] as const;
export type Footing = Partial<Record<(typeof keys)[number], number>>;

export function blendFooting(from: Footing, to: Footing, share: number): Footing {
  return Object.fromEntries(
    keys.map((key) => [key, (from[key] ?? 0) * (1 - share) + (to[key] ?? 0) * share]),
  );
}

/** The same for feet that take a step: a foot that has to move is lifted on its way. */
export function stepFooting(from: Footing, to: Footing, share: number): Footing {
  const between = blendFooting(from, to, share);
  const way = (key: (typeof keys)[number]) => (to[key] ?? 0) - (from[key] ?? 0);

  for (const side of sides) {
    const far = Math.hypot(way(`${side}Out`), way(`${side}Front`), way(`${side}Turn`) * 0.15);
    const lift = Math.min(far * 0.35, 0.05) * 4 * share * (1 - share);
    between[`${side}Up`]! += lift;
    between[`${side}Heel`]! += lift * 3;
  }

  return between;
}

export function addFooting(a: Footing, b: Footing): Footing {
  return Object.fromEntries(keys.map((key) => [key, (a[key] ?? 0) + (b[key] ?? 0)]));
}

export function scaleFooting(footing: Footing, by: number): Footing {
  return blendFooting({}, footing, by);
}

/** The same with left and right exchanged. */
export function mirrorFooting(footing: Footing): Footing {
  return Object.fromEntries(
    Object.entries(footing).map(([key, value]) => {
      if (key === "side" || key === "roll" || key === "yaw") {
        return [key, -value];
      }

      return [key.replace(/^left|^right/, (s) => (s === "left" ? "right" : "left")), value];
    }),
  );
}

/** A leg as the avatar was made: where each joint is from the one above it. */
export type Leg = { hip: Vector3; knee: Vector3; ankle: Vector3; toes: Vector3 };
export type Lower = { hips: Vector3; legs: Record<Side, Leg> };

/** The length of a leg, which every other length is measured by. */
export const legLength = ({ legs: { left } }: Lower) => left.knee.length() + left.ankle.length();

export type LowerPose = {
  hips: { position: Vector3; turn: Quaternion };
  legs: Record<Side, { upper: Quaternion; lower: Quaternion; foot: Quaternion }>;
};

const up = new Vector3(0, 1, 0);

/**
 * Turns the hips and bends the legs so that the feet are where they should be. The knees always
 * bend to the front of their foot.
 */
export function poseLower(lower: Lower, footing: Footing, facing: Facing): LowerPose {
  const size = legLength(lower);
  const of = (key: (typeof keys)[number]) => footing[key] ?? 0;
  // The avatar's left is along x in VRM 1.0 and against it in 0.x, whose avatars face the other way.
  const left = facing.raiseLeft;
  const front = facing.forward;
  const axis = new Vector3(0, 0, front);
  const position = new Vector3(of("side") * left, of("up"), of("front") * front)
    .multiplyScalar(size)
    .add(lower.hips);
  const turn = new Quaternion()
    .setFromAxisAngle(up, of("yaw"))
    .multiply(new Quaternion().setFromAxisAngle(axis, of("roll")));

  const legs = {} as LowerPose["legs"];

  for (const side of sides) {
    const leg = lower.legs[side];
    const outward = side === "left" ? left : -left;
    const hip = leg.hip.clone().applyQuaternion(turn).add(position);

    // Turning out is toward its own side: to the left for the left foot.
    const toe = new Quaternion().setFromAxisAngle(
      up,
      of(`${side}Turn`) * (side === "left" ? 1 : -1),
    );
    const across = new Vector3(front, 0, 0);
    const heel = new Quaternion().setFromAxisAngle(across, of(`${side}Heel`));
    const sole = toe.clone().multiply(heel);
    const ankle = leg.hip
      .clone()
      .add(lower.hips)
      .add(leg.knee)
      .add(leg.ankle)
      .add(
        new Vector3(
          of(`${side}Out`) * outward,
          of(`${side}Up`),
          of(`${side}Front`) * front,
        ).multiplyScalar(size),
      );
    // Lifting the heel turns the foot about its toes, which stay where they are.
    ankle.add(leg.toes.clone().applyQuaternion(toe)).sub(leg.toes.clone().applyQuaternion(sole));

    const thigh = leg.knee.length();
    const shin = leg.ankle.length();
    const reach = ankle.clone().sub(hip);
    const distance = Math.min(Math.max(reach.length(), thigh * 0.5), (thigh + shin) * 0.9999);
    reach.normalize();

    const ahead = new Vector3(0, 0, front).applyQuaternion(toe);
    ahead.addScaledVector(reach, -ahead.dot(reach)).normalize();
    const bend = Math.acos(
      Math.min((thigh ** 2 + distance ** 2 - shin ** 2) / (2 * thigh * distance), 1),
    );
    const toKnee = reach
      .clone()
      .multiplyScalar(Math.cos(bend))
      .addScaledVector(ahead, Math.sin(bend));
    const toAnkle = reach.clone().multiplyScalar(distance).addScaledVector(toKnee, -thigh);

    const pointing = (made: Vector3, way: Vector3) => {
      const turned = made.clone().normalize().applyQuaternion(toe);

      return new Quaternion().setFromUnitVectors(turned, way.normalize()).multiply(toe);
    };
    const upperTurn = pointing(leg.knee, toKnee);
    const lowerTurn = pointing(leg.ankle, toAnkle);

    legs[side] = {
      upper: turn.clone().invert().multiply(upperTurn),
      lower: upperTurn.clone().invert().multiply(lowerTurn),
      foot: lowerTurn.clone().invert().multiply(sole),
    };
  }

  return { hips: { position, turn }, legs };
}
