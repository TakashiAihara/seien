import type { Arms, Gesture, Motion } from "../../shared/performance";
import { gestureSeconds, smoothstep } from "./gesture";
import { addFooting, type Footing, scaleFooting, stepFooting } from "./legs";
import { armBeats, motionSeconds, sizes, swing } from "./parts";

/** What the hips and the legs do in a motion. */
type Steps = {
  /** Where the avatar steps to, and stays until the motion ends. */
  place?: Footing;
  /** What goes on top at each moment: `t` seconds into a motion of `seconds`. */
  play?: (t: number, seconds: number) => Footing;
};

/** How long a step takes, which is longer than an arm needs. */
const stepSeconds = 0.5;

/** One jump: down to gather strength, up, and softly down again, as `share` goes from 0 to 1. */
export function jump(share: number): Footing {
  if (share <= 0 || share >= 1) {
    return {};
  }

  if (share < 0.38) {
    return { up: -0.12 * Math.sin((Math.PI * share) / 0.38) };
  }

  if (share < 0.7) {
    const through = (share - 0.38) / 0.32;
    const height = 4 * through * (1 - through);
    // The toes leave the floor last and touch it first.
    const heel = 0.6 * Math.sin(Math.PI * through);
    const up = 0.085 * height;

    return {
      up: up + 0.07 * heel,
      leftUp: up,
      rightUp: up,
      leftHeel: heel,
      rightHeel: heel,
    };
  }

  return { up: -0.08 * Math.sin((Math.PI * (share - 0.7)) / 0.3) };
}

const jumps = (count: number) => (t: number, seconds: number) => jump(((t / seconds) * count) % 1);

/** Bends the knees `count` times. */
const dips =
  (count: number, depth: number): NonNullable<Steps["play"]> =>
  (t, seconds) => ({
    up: -depth * Math.sin((Math.PI * count * t) / seconds) ** 2,
  });

const fistSteps: Steps = {
  // Its left foot goes forward under a raised right fist.
  place: {
    leftFront: 0.17,
    leftOut: 0.03,
    front: 0.08,
    up: -0.035,
    rightHeel: 0.25,
    rightTurn: 0.2,
  },
  // It sinks as the fist comes down and rises with it.
  play: (t, seconds) => ({ up: 0.035 * swing(t, armBeats.fist ?? 0, seconds) - 0.02 }),
};
const waveSteps: Steps = {
  place: { side: 0.09, roll: 0.08, up: -0.015, rightHeel: 0.3, rightOut: 0.03, yaw: -0.08 },
  play: (t, seconds) => ({ side: 0.015 * swing(t, 3, seconds) }),
};
const bowSteps: Steps = { place: { front: -0.12, up: -0.03 } };

/** What the legs do because of the arms, when the body does not use them. */
const withArms: Partial<Record<Arms, Steps>> = {
  wave: waveSteps,
  "wave-both": {
    place: { leftOut: 0.07, rightOut: 0.07, leftTurn: 0.2, rightTurn: 0.2, up: -0.01 },
    play: (t, seconds) => {
      const heel = 0.35 * Math.abs(swing(t, 3, seconds));

      return { leftHeel: heel, rightHeel: heel, up: 0.06 * heel };
    },
  },
  fist: fistSteps,
  raised: {
    place: { leftHeel: 0.45, rightHeel: 0.45, up: 0.05, leftOut: 0.05, rightOut: 0.05 },
    play: (t, seconds) => ({ up: 0.012 * swing(t, 3, seconds) }),
  },
  clap: { play: dips(5, 0.045) },
  hips: {
    place: { leftOut: 0.1, rightOut: 0.1, leftTurn: 0.25, rightTurn: 0.25, up: -0.02 },
  },
  open: {
    place: { leftFront: 0.16, leftTurn: 0.2, front: 0.06, up: -0.02, rightHeel: 0.15 },
  },
  chin: { place: { side: -0.06, roll: -0.06, up: -0.012, leftFront: 0.06, leftTurn: 0.25 } },
};

const withBody: Partial<Record<Motion["body"], Steps>> = {
  "lean-in": {
    place: { leftFront: 0.17, front: 0.1, up: -0.05, rightHeel: 0.35, rightTurn: 0.1 },
  },
  "lean-back": {
    place: { rightFront: -0.2, rightTurn: 0.3, front: -0.1, up: -0.035, leftHeel: 0.1 },
  },
  sway: {
    place: { leftOut: 0.05, rightOut: 0.05, leftTurn: 0.1, rightTurn: 0.1, up: -0.03 },
    play: (t, seconds) => {
      const s = swing(t, 1.5, seconds);

      return {
        side: -0.11 * s,
        roll: -0.07 * s,
        leftHeel: 0.35 * Math.max(0, s),
        rightHeel: 0.35 * Math.max(0, -s),
      };
    },
  },
  bounce: { play: jumps(3) },
  bow: bowSteps,
  march: {
    play: (t, seconds) => {
      const s = swing(t, 2.5, seconds);
      const [left, right] = [Math.max(0, s), Math.max(0, -s)];

      return {
        side: -0.05 * s,
        up: -0.015 + 0.01 * Math.abs(s),
        leftUp: 0.16 * left,
        leftFront: 0.06 * left,
        leftHeel: 0.5 * left,
        rightUp: 0.16 * right,
        rightFront: 0.06 * right,
        rightHeel: 0.5 * right,
      };
    },
  },
};

const withGesture: Partial<Record<Gesture, Steps>> = {
  wave: waveSteps,
  nod: { play: dips(2, 0.025) },
  cheer: fistSteps,
  celebrate: { play: jumps(2) },
  bow: bowSteps,
};

function footingOf({ place, play }: Steps, t: number, seconds: number, size: number): Footing {
  if (t <= 0 || t >= seconds) {
    return {};
  }

  const fade = Math.min(stepSeconds, seconds / 3);
  const weight = smoothstep(Math.min(t, seconds - t) / fade);
  const there = stepFooting({}, scaleFooting(place ?? {}, size), weight);

  return play ? addFooting(there, scaleFooting(play(t, seconds), size * weight)) : there;
}

/** Where a motion puts the hips and the feet `t` seconds after it began. */
export function motionFooting(motion: Motion, t: number): Footing {
  // Two steps at once would tear the legs apart, so the body goes first.
  const steps = withBody[motion.body] ?? withArms[motion.arms];

  return steps ? footingOf(steps, t, motionSeconds(motion), sizes[motion.size]) : {};
}

/** The same for one of the fixed motions. */
export function gestureFooting(gesture: Gesture, t: number): Footing {
  const steps = withGesture[gesture];

  return steps ? footingOf(steps, t, gestureSeconds[gesture], 1) : {};
}
