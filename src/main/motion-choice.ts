import {
  type Emotion,
  emotions,
  isChoice,
  isEmotion,
  type Motion,
  type Part,
  partNames,
  parts,
  type Performance,
} from "../shared/performance";
import { fitOf, isStance, type Stance, stanceNames, suits as standsWith } from "../shared/stance";
import type { CoachEvent } from "./coach";

type Choice = {
  /** What it looks like and what it is for, in words for the model. */
  meaning: string;
  /** The expressions it goes with; all when absent. */
  with?: readonly Emotion[];
  /** Too much for moments that need calm. */
  loud?: true;
};

const bright = ["happy", "surprised"] as const;
const warm = ["happy", "relaxed", "neutral"] as const;

export const choices: { [P in Part]: Record<Motion[P], Choice> } = {
  arms: {
    down: { meaning: "Both arms hang at its sides: calm, listening, or nothing to add" },
    wave: { meaning: "Wave one hand: hello, goodbye, or here I am", with: [...warm, "surprised"] },
    "wave-both": {
      meaning: "Wave both hands high: a very glad welcome",
      with: bright,
      loud: true,
    },
    fist: {
      meaning: "Pump a fist: you can do it, let us go",
      with: ["happy", "neutral"],
      loud: true,
    },
    raised: { meaning: "Throw both arms up: hooray, it is done", with: bright, loud: true },
    clap: { meaning: "Clap its hands: well done", with: bright, loud: true },
    hips: {
      meaning: "Both hands on its hips: confident, ready to go, proud",
      with: ["happy", "neutral"],
    },
    heart: { meaning: "One hand on its chest: sincere, touched, relieved, or sorry" },
    together: {
      meaning: "Both hands together in front of its chest: asking kindly, hoping, or apologizing",
    },
    chin: {
      meaning: "A hand at its chin: thinking, wondering, or curious",
      with: ["neutral", "surprised", "relaxed"],
    },
    open: {
      meaning: "Arms open to both sides: welcome, all yours, or what a surprise",
      with: [...warm, "surprised"],
    },
  },
  head: {
    still: { meaning: "Keep it straight" },
    nod: { meaning: "Nod: yes, I understand" },
    tilt: { meaning: "Tilt it to one side: curious, asking, or tender" },
    up: {
      meaning: "Look up a little: pride, joy, or imagining",
      with: ["happy", "surprised", "neutral"],
    },
    down: {
      meaning: "Lower it a little: sorry, thoughtful, or shy",
      with: ["sad", "relaxed", "neutral"],
    },
  },
  body: {
    still: { meaning: "Stand quietly" },
    "lean-in": {
      meaning: "Step closer and lean toward the user: interest, or a word just for them",
    },
    "lean-back": {
      meaning: "Step back and lean away: taken by surprise, or proud",
      with: ["surprised", "happy"],
    },
    sway: {
      meaning: "Sway from side to side: at ease and in a good mood",
      with: ["happy", "relaxed"],
    },
    bounce: { meaning: "Jump on the spot: full of joy", with: bright, loud: true },
    march: {
      meaning: "Step on the spot: eager to start, let us go",
      with: ["happy", "neutral"],
      loud: true,
    },
    bow: { meaning: "Bow politely: thanks, please, or an apology", with: [...warm, "sad"] },
  },
  size: {
    normal: { meaning: "As usual" },
    small: { meaning: "Small and held back: a quiet or tender moment" },
    big: { meaning: "Big and wide: a moment to celebrate", with: bright, loud: true },
  },
  speed: {
    normal: { meaning: "As usual" },
    slow: { meaning: "Slowly: calm, gentle, or late in the day" },
    quick: { meaning: "Quickly: lively and full of energy", with: bright, loud: true },
  },
};

/** Moments in which the avatar does nothing loud, whatever a model thinks of them. */
const calmEvents: ReadonlySet<CoachEvent> = new Set([
  "later",
  "error",
  "step",
  "rest",
  "care",
  "diary",
] satisfies CoachEvent[]);

/** What a model may choose for a part in this moment. */
export function offered<P extends Part>(part: P, event: CoachEvent): Motion[P][] {
  const calm = calmEvents.has(event);

  const names: readonly string[] = parts[part];

  return names.filter(
    (name): name is Motion[P] => isChoice(part, name) && !(calm && choices[part][name].loud),
  );
}

/** The ways of standing that a model may choose from in this moment. */
export const offeredStances = (event: CoachEvent): Stance[] =>
  stanceNames.filter((name) => !calmEvents.has(event) || fitOf(name).quiet);

/** What the arms leave room for. The first of a part is always possible. */
const bodyFor: Partial<Record<Motion["arms"], readonly Motion["body"][]>> = {
  "wave-both": ["sway", "bounce", "march", "lean-back"],
  raised: ["sway", "bounce", "march", "lean-back"],
  hips: ["lean-in", "lean-back", "sway", "march"],
  chin: ["lean-in", "lean-back", "sway"],
  clap: ["sway", "bounce", "march", "lean-in"],
  open: ["lean-in", "lean-back", "sway", "bounce"],
  wave: ["lean-in", "sway", "bounce", "march"],
  fist: ["lean-in", "sway", "bounce", "march"],
};

/** What a model answered for a part: its choice, and how likely it finds each. */
export type Answer = { choice?: unknown; probabilities?: unknown };

/** The likeliest choice that `fits`, or the first of the part, which is always calm. */
function best<P extends Part>(
  part: P,
  answer: Answer,
  fits: (name: Motion[P]) => boolean,
): Motion[P] {
  if (isChoice(part, answer.choice) && fits(answer.choice)) {
    return answer.choice;
  }

  const first = parts[part][0] as Motion[P];
  const likely = Object.entries((answer.probabilities ?? {}) as Record<string, unknown>)
    .filter(
      (entry): entry is [Motion[P], number] =>
        isChoice(part, entry[0]) &&
        typeof entry[1] === "number" &&
        entry[1] >= 0.05 &&
        fits(entry[0]),
    )
    .sort(([, a], [, b]) => b - a);

  return likely[0]?.[0] ?? first;
}

/**
 * Puts a performance together from one answer per part. The model answers each question by itself,
 * so what does not go with the expression, the moment, or the arms gives way here.
 */
export function assemble(
  answerTo: (question: "emotion" | "stance" | Part) => Answer,
  event: CoachEvent,
): Performance | undefined {
  const emotion = answerTo("emotion").choice;

  if (!isEmotion(emotion) || !partNames.some((part) => isChoice(part, answerTo(part).choice))) {
    return undefined;
  }

  const suits =
    <P extends Part>(part: P) =>
    (name: Motion[P]) =>
      offered(part, event).includes(name) &&
      (choices[part][name].with ?? emotions).includes(emotion);
  const arms = best("arms", answerTo("arms"), suits("arms"));
  const room = bodyFor[arms];
  const body = best(
    "body",
    answerTo("body"),
    (name) => suits("body")(name) && (room === undefined || room.includes(name)),
  );
  // A bow and a nod at once would bend the neck too far, and looking up would undo the bow.
  const head = best(
    "head",
    answerTo("head"),
    (name) => suits("head")(name) && (body !== "bow" || name === "tilt"),
  );

  const stance = answerTo("stance").choice;

  return {
    emotion,
    motion: {
      arms,
      head,
      body,
      size: best("size", answerTo("size"), suits("size")),
      speed: best("speed", answerTo("speed"), suits("speed")),
    },
    // Without a fitting answer the avatar picks one itself, which beats always falling back to one.
    ...(isStance(stance) && standsWith(stance, emotion, calmEvents.has(event)) && { stance }),
  };
}
