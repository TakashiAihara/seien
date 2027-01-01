import type { VRMHumanBoneName } from "@pixiv/three-vrm";
import { Quaternion, Vector3 } from "three";

import type { Arms, Motion } from "../../shared/performance";
import { envelope, type Facing, type PoseBone, type PoseOffsets, type Turn } from "./gesture";

/** A direction as the avatar feels it: outward from its middle, up, and toward the viewer. */
export type Way = readonly [out: number, up: number, front: number];

/** Where an arm points: the upper arm from the shoulder, and the lower arm from the elbow. */
export type ArmPose = { upper: Way; lower: Way };

/** The arms at a moment. `beat` swings between -1 and 1, and what is absent hangs down. */
type ArmsPose = (beat: number) => { left?: ArmPose; right?: ArmPose };

const both = (pose: ArmPose) => ({ left: pose, right: pose });

/**
 * The poses of the arms. Hands and lower arms in front of the body keep clear of loose clothes, for
 * a body of usual proportions; tests hold them there.
 */
export const armPoses: Record<Exclude<Arms, "down">, ArmsPose> = {
  wave: (beat) => ({
    right: { upper: [0.7, 0.3, 0.3], lower: [0.15 + 0.35 * beat, 1, 0.2] },
  }),
  "wave-both": (beat) => ({
    left: { upper: [0.8, 0.5, 0.2], lower: [0.15 + 0.3 * beat, 1, 0.1] },
    right: { upper: [0.8, 0.5, 0.2], lower: [0.15 - 0.3 * beat, 1, 0.1] },
  }),
  fist: (beat) => ({
    right: { upper: [0.75, -0.35 + 0.3 * beat, 0.45], lower: [0.05, 1, 0.25] },
  }),
  raised: (beat) => both({ upper: [0.6, 1 + 0.1 * beat, 0.1], lower: [0.35, 1, 0.1 + 0.1 * beat] }),
  clap: (beat) =>
    both({ upper: [0.45, -0.8, 0.6], lower: [-0.6 + 0.4 * Math.max(0, beat), 0.35, 1] }),
  hips: () => both({ upper: [0.8, -0.75, -0.05], lower: [-0.38, -0.75, 0.48] }),
  heart: () => ({ right: { upper: [0.38, -0.88, 0.56], lower: [-0.85, 0.5, 0.42] } }),
  together: (beat) => both({ upper: [0.4, -0.9, 0.35], lower: [-0.62, 0.6 + 0.05 * beat, 0.8] }),
  chin: () => ({
    left: { upper: [0.35, -0.86, 0.6], lower: [-1, 0.05, 0.42] },
    right: { upper: [0.3, -0.92, 0.5], lower: [-0.4, 1, 0.45] },
  }),
  open: (beat) => both({ upper: [0.55, -0.8, 0.4], lower: [0.6, 0.25 + 0.1 * beat, 0.75] }),
};

/** How often the arms swing during a motion of usual speed. */
export const armBeats: Partial<Record<Arms, number>> = {
  wave: 3,
  "wave-both": 3,
  fist: 2,
  raised: 3,
  clap: 5,
  together: 1,
  open: 1,
};

export const sizes: Record<Motion["size"], number> = { small: 0.65, normal: 1, big: 1.3 };
const lengths: Record<Motion["speed"], number> = { slow: 1.35, normal: 1, quick: 0.75 };

/** How long a motion lasts. */
export const motionSeconds = ({ speed }: Motion): number => 3 * lengths[speed];

/** How strongly the face shows, next to what is usual. */
export const faceStrength = ({ size }: Motion): number =>
  ({ small: 0.75, normal: 1, big: 1.15 })[size];

/** The arms, as turns that replace the resting pose by `weight`. */
export type ArmTurns = { weight: number; turns: Partial<Record<PoseBone, Quaternion>> };

export const swing = (t: number, cycles: number, seconds: number) =>
  Math.sin((2 * Math.PI * cycles * t) / seconds);

/** Turns both bones of an arm so that they point where the pose says. */
export function turnsOf(
  { upper, lower }: ArmPose,
  outward: 1 | -1,
  front: 1 | -1,
): [Quaternion, Quaternion] {
  const toward = ([x, y, z]: Way) => new Vector3(x * outward, y, z * front).normalize();
  const rest = new Vector3(outward, 0, 0);
  const upperTurn = new Quaternion().setFromUnitVectors(rest, toward(upper));
  // The lower arm turns within the frame of the upper one.
  const elbow = toward(lower).applyQuaternion(upperTurn.clone().invert());

  return [upperTurn, new Quaternion().setFromUnitVectors(rest, elbow)];
}

/** The arms `t` seconds into a motion. */
export function armTurns(motion: Motion, t: number, facing: Facing): ArmTurns {
  const seconds = motionSeconds(motion);
  const weight = envelope(t, seconds);

  if (motion.arms === "down" || weight === 0) {
    return { weight: 0, turns: {} };
  }

  // A small motion swings less but reaches as far, or hands would miss what they touch.
  const beat = swing(t, armBeats[motion.arms] ?? 0, seconds) * Math.min(sizes[motion.size], 1.15);
  const { left, right } = armPoses[motion.arms](beat);
  const front = facing.forward;
  // The left arm points along x in VRM 1.0 and against it in 0.x, whose avatars face the other way.
  const outward = facing.raiseLeft;
  const turns: ArmTurns["turns"] = {};

  if (left) {
    [turns.leftUpperArm, turns.leftLowerArm] = turnsOf(left, outward, front);
  }

  if (right) {
    [turns.rightUpperArm, turns.rightLowerArm] = turnsOf(right, outward === 1 ? -1 : 1, front);
  }

  return { weight, turns };
}

/** The turns that close the right hand of an avatar whose left arm points along x. */
const fist = Object.fromEntries([
  ...(["Index", "Middle", "Ring", "Little"] as const).flatMap((finger) =>
    (["Proximal", "Intermediate", "Distal"] as const).map((joint) => [
      `right${finger}${joint}`,
      [0, 0, 1.45],
    ]),
  ),
  ["rightThumbProximal", [0, -0.7, 0.5]],
  ["rightThumbDistal", [0, -0.9, 0]],
]) as Partial<Record<VRMHumanBoneName, Turn>>;

/** The fingers `t` seconds into a motion: straight, or closing for a fist. */
export function fingerTurns(
  motion: Motion | undefined,
  t: number,
  facing: Facing,
): [VRMHumanBoneName, Turn][] {
  const weight = motion?.arms === "fist" ? envelope(t, motionSeconds(motion)) : 0;

  return (Object.entries(fist) as [VRMHumanBoneName, Turn][]).map(([bone, [, y, z]]) => [
    bone,
    [0, y * weight, facing.raiseLeft * z * weight],
  ]);
}

/** What the head and the upper body add to the resting pose `t` seconds into a motion. */
export function motionOffsets(motion: Motion, t: number, facing: Facing): PoseOffsets {
  const seconds = motionSeconds(motion);
  const e = envelope(t, seconds) * sizes[motion.size];
  const turns: Partial<Record<PoseBone, Turn>> = {};

  if (e === 0) {
    return { turns };
  }

  const fwd = facing.forward;
  // Tilts and sways lean to the avatar's right first, whichever way its bones face.
  const side = facing.forward;

  switch (motion.head) {
    case "nod": {
      const down = Math.max(0, swing(t, 2, seconds));
      turns.head = [fwd * 0.3 * down * e, 0, 0];
      turns.neck = [fwd * 0.1 * down * e, 0, 0];
      break;
    }
    case "tilt":
      turns.head = [0, 0, side * 0.2 * e];
      turns.neck = [0, 0, side * 0.08 * e];
      break;
    case "up":
      turns.head = [-fwd * 0.18 * e, 0, 0];
      turns.neck = [-fwd * 0.06 * e, 0, 0];
      break;
    case "down":
      turns.head = [fwd * 0.22 * e, 0, 0];
      turns.neck = [fwd * 0.1 * e, 0, 0];
      break;
    case "still":
      break;
  }

  switch (motion.body) {
    case "lean-in":
      turns.spine = [fwd * 0.12 * e, 0, 0];
      break;
    case "lean-back":
      turns.spine = [-fwd * 0.1 * e, 0, 0];
      break;
    case "sway":
      turns.spine = [0, 0, side * 0.08 * swing(t, 1.5, seconds) * e];
      turns.chest = [0, 0, side * 0.03 * swing(t, 1.5, seconds) * e];
      break;
    case "march":
      turns.spine = [fwd * 0.03 * e, 0, side * 0.04 * swing(t, 2.5, seconds) * e];
      break;
    case "bow":
      turns.spine = [fwd * 0.3 * e, 0, 0];
      turns.chest = [fwd * 0.12 * e, 0, 0];
      break;
    // These are the work of the legs.
    case "bounce":
    case "still":
      break;
  }

  return { turns };
}
