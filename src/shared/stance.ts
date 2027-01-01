import type { Emotion } from "./performance";

/** What a way of standing goes with. */
type Fit = {
  /** What it looks like and what it is for, in words for the model. */
  meaning: string;
  with: readonly Emotion[];
  /** Fits moments that need calm. */
  quiet?: true;
};

/** The ways the avatar can stand until something makes it change. */
export const stances = {
  straight: {
    meaning: "Stand straight with both arms at its sides: attentive, or polite",
    with: ["neutral", "happy", "relaxed", "surprised", "sad"],
    quiet: true,
  },
  lean: {
    meaning: "Rest its weight on one leg with its arms hanging: at ease, a friend keeping company",
    with: ["neutral", "happy", "relaxed", "surprised"],
    quiet: true,
  },
  hip: {
    meaning: "Weight on one leg and a hand on that hip: casual and sure that it will go well",
    with: ["neutral", "happy", "surprised"],
  },
  hips: {
    meaning: "Both hands on its hips: proud, or ready to go",
    with: ["neutral", "happy"],
  },
  behind: {
    meaning: "Hands behind its back: cheerful, curious, or waiting patiently",
    with: ["neutral", "happy", "relaxed", "surprised"],
  },
  front: {
    meaning: "Hands folded low in front of it: gentle, caring, or sorry",
    with: ["neutral", "happy", "relaxed", "surprised", "sad"],
    quiet: true,
  },
  hold: {
    meaning: "One hand holds its other arm: shy, worried, or feeling with the user",
    with: ["neutral", "relaxed", "sad"],
    quiet: true,
  },
  think: {
    meaning: "A hand at its chin: thinking along, or wondering",
    with: ["neutral", "surprised"],
  },
} as const satisfies Record<string, Fit>;
export type Stance = keyof typeof stances;
export const stanceNames = Object.keys(stances) as Stance[];

export const isStance = (value: unknown): value is Stance =>
  typeof value === "string" && Object.hasOwn(stances, value);

export const fitOf = (stance: Stance): Fit => stances[stance];

export const suits = (stance: Stance, emotion: Emotion, quiet: boolean): boolean =>
  fitOf(stance).with.includes(emotion) && (!quiet || fitOf(stance).quiet === true);
