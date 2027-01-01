import type { Emotion, Gesture } from "../../shared/performance";
import { breath } from "./motion";

/** The bones a motion may turn. */
export const poseBones = [
  "hips",
  "spine",
  "chest",
  "neck",
  "head",
  "leftUpperArm",
  "leftLowerArm",
  "rightUpperArm",
  "rightLowerArm",
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
] as const;
export type PoseBone = (typeof poseBones)[number];

/** Turns in radians about the bone's x, y and z axes, added on top of the resting pose. */
export type Turn = readonly [number, number, number];

export type PoseOffsets = { turns: Partial<Record<PoseBone, Turn>>; lift: number };

/**
 * Signs that let one set of numbers drive both VRM versions. VRM 0.x avatars are turned to face the
 * camera, which mirrors their bones' x and z axes relative to VRM 1.0.
 * `forward`: the sign of an x turn that tips a bone toward the viewer.
 * `raiseLeft`: the sign of a z turn that raises the left arm (the right arm takes the opposite sign).
 */
export type Facing = { forward: 1 | -1; raiseLeft: 1 | -1 };

export function facingOf(metaVersion: string): Facing {
  return metaVersion === "0" ? { forward: -1, raiseLeft: -1 } : { forward: 1, raiseLeft: 1 };
}

export const gestureSeconds: Record<Gesture, number> = {
  none: 0,
  wave: 2.4,
  nod: 1.6,
  cheer: 1.8,
  celebrate: 2.2,
  bow: 2.0,
};

/** How long an expression stays before it fades. */
export const emotionSeconds = 6;
const fadeSeconds = 0.3;

export function smoothstep(x: number): number {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
}

/** How far the avatar has dozed off, moving toward asleep (1) or awake (0) over about two seconds. */
export function dozeStep(depth: number, dozing: boolean, delta: number): number {
  return Math.min(Math.max(depth + (dozing ? delta : -delta) / 2, 0), 1);
}

/** The head sinks forward, and a little to the side. */
export function dozeOffsets(depth: number, facing: Facing): PoseOffsets {
  const d = smoothstep(depth);

  return {
    turns: {
      head: [facing.forward * 0.3 * d, 0, 0.1 * d],
      neck: [facing.forward * 0.12 * d, 0, 0],
      spine: [facing.forward * 0.04 * d, 0, 0],
    },
    lift: 0,
  };
}

/** 0 before and after the motion, 1 in its middle, easing in and out over fadeSeconds. */
export function envelope(t: number, duration: number): number {
  if (t <= 0 || t >= duration) {
    return 0;
  }

  return smoothstep(Math.min(t / fadeSeconds, (duration - t) / fadeSeconds));
}

const wave = (t: number, cycles: number, duration: number) =>
  Math.sin((2 * Math.PI * cycles * t) / duration);

/** The bone turns for a motion `t` seconds after it started. */
export function gestureOffsets(gesture: Gesture, t: number, facing: Facing): PoseOffsets {
  const duration = gestureSeconds[gesture];
  const e = envelope(t, duration);
  const turns: Partial<Record<PoseBone, Turn>> = {};
  let lift = 0;

  if (e === 0) {
    return { turns, lift };
  }

  const fwd = facing.forward;
  // z turns that raise each arm from where it hangs.
  const raiseL = facing.raiseLeft;
  const raiseR = -facing.raiseLeft;

  switch (gesture) {
    case "wave": {
      turns.rightUpperArm = [0, 0, raiseR * 2.4 * e];
      turns.rightLowerArm = [0, 0, raiseR * (0.5 + 0.5 * wave(t, 3, duration)) * e];
      turns.head = [0, 0, -raiseR * 0.1 * e];
      break;
    }
    case "nod": {
      turns.head = [fwd * 0.35 * Math.max(0, wave(t, 2, duration)) * e, 0, 0];
      turns.neck = [fwd * 0.1 * Math.max(0, wave(t, 2, duration)) * e, 0, 0];
      break;
    }
    case "cheer": {
      const pump = 0.25 * Math.max(0, wave(t, 2, duration));
      turns.rightUpperArm = [0, 0, raiseR * (1.3 + pump) * e];
      turns.rightLowerArm = [0, 0, raiseR * 1.5 * e];
      turns.spine = [fwd * 0.06 * e, 0, 0];
      turns.head = [-fwd * 0.08 * e, 0, 0];
      break;
    }
    case "celebrate": {
      const shake = 0.15 * wave(t, 4, duration);
      turns.leftUpperArm = [0, 0, raiseL * (2.6 + shake) * e];
      turns.rightUpperArm = [0, 0, raiseR * (2.6 + shake) * e];
      turns.leftLowerArm = [0, 0, raiseL * 0.2 * e];
      turns.rightLowerArm = [0, 0, raiseR * 0.2 * e];
      turns.head = [-fwd * 0.12 * e, 0, 0];
      lift = 0.04 * Math.abs(wave(t, 1.5, duration)) * e;
      break;
    }
    case "bow": {
      turns.spine = [fwd * 0.35 * e, 0, 0];
      turns.chest = [fwd * 0.15 * e, 0, 0];
      turns.head = [fwd * 0.15 * e, 0, 0];
      break;
    }
    case "none":
      break;
  }

  return { turns, lift };
}

/** Small motions while nothing else happens: breathing and a slow sway. */
export function idleOffsets(seconds: number, facing: Facing): PoseOffsets {
  return {
    turns: {
      chest: [facing.forward * 0.02 * breath(seconds), 0, 0],
      spine: [0, 0, 0.015 * Math.sin((2 * Math.PI * seconds) / 6)],
      head: [0, 0.05 * Math.sin((2 * Math.PI * seconds) / 7), 0],
    },
    lift: 0,
  };
}

export function addOffsets(a: PoseOffsets, b: PoseOffsets): PoseOffsets {
  const turns: Partial<Record<PoseBone, Turn>> = { ...a.turns };

  for (const [bone, turn] of Object.entries(b.turns) as [PoseBone, Turn][]) {
    const base = turns[bone] ?? [0, 0, 0];
    turns[bone] = [base[0] + turn[0], base[1] + turn[1], base[2] + turn[2]];
  }

  return { turns, lift: a.lift + b.lift };
}

/** The weight of the current expression `t` seconds after it was set. */
export function emotionWeight(emotion: Emotion, t: number): number {
  if (emotion === "neutral" || t < 0 || t >= emotionSeconds) {
    return 0;
  }

  return 0.85 * smoothstep(Math.min(t / fadeSeconds, (emotionSeconds - t) / fadeSeconds));
}
