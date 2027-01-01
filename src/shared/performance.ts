import { isStance, type Stance } from "./stance";

/** Facial expressions the avatar can show. Each maps to a VRM expression preset, except neutral. */
export const emotions = ["neutral", "happy", "relaxed", "surprised", "sad"] as const;
export type Emotion = (typeof emotions)[number];

/** Body motions the avatar can play once. */
export const gestures = ["none", "wave", "nod", "cheer", "celebrate", "bow"] as const;
export type Gesture = (typeof gestures)[number];

/** What the avatar can do with each part of its body. Both arms are one part, so that they fit. */
export const parts = {
  arms: [
    "down",
    "wave",
    "wave-both",
    "fist",
    "raised",
    "clap",
    "hips",
    "heart",
    "together",
    "chin",
    "open",
  ],
  head: ["still", "nod", "tilt", "up", "down"],
  body: ["still", "lean-in", "lean-back", "sway", "bounce", "march", "bow"],
  size: ["normal", "small", "big"],
  speed: ["normal", "slow", "quick"],
} as const;
export type Part = keyof typeof parts;
export const partNames = Object.keys(parts) as Part[];
/** A motion that is put together from a choice for each part. */
export type Motion = { [P in Part]: (typeof parts)[P][number] };
export type Arms = Motion["arms"];

export const isChoice = <P extends Part>(part: P, value: unknown): value is Motion[P] =>
  (parts[part] as readonly unknown[]).includes(value);

/**
 * What the avatar should do: an expression to hold for a while, and a motion to play once, which is
 * either one of the fixed ones or put together from its parts.
 */
export type Performance = { emotion: Emotion } & ({ gesture: Gesture } | { motion: Motion }) & {
    /**
     * How to stand from then on: "any" is one that goes with the expression. Without it, the avatar
     * keeps standing as it does.
     */
    stance?: Stance | "any";
    /** The moment needs calm, so the avatar stays quiet until it takes another stance. */
    quiet?: boolean;
  };

export function isEmotion(value: unknown): value is Emotion {
  return typeof value === "string" && (emotions as readonly string[]).includes(value);
}

export function isGesture(value: unknown): value is Gesture {
  return typeof value === "string" && (gestures as readonly string[]).includes(value);
}

export function isPerformance(value: unknown): value is Performance {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const { emotion, gesture, motion, stance, quiet } = value as Record<string, unknown>;

  if (
    !isEmotion(emotion) ||
    !(stance === undefined || stance === "any" || isStance(stance)) ||
    !(quiet === undefined || typeof quiet === "boolean")
  ) {
    return false;
  }

  if (typeof motion !== "object" || motion === null) {
    return isGesture(gesture);
  }

  return partNames.every((part) => isChoice(part, (motion as Record<string, unknown>)[part]));
}
