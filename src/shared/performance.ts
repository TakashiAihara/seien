/** Facial expressions the avatar can show. Each maps to a VRM expression preset, except neutral. */
export const emotions = ["neutral", "happy", "relaxed", "surprised", "sad"] as const;
export type Emotion = (typeof emotions)[number];

/** Body motions the avatar can play once. */
export const gestures = ["none", "wave", "nod", "cheer", "celebrate", "bow"] as const;
export type Gesture = (typeof gestures)[number];

/** What the avatar should do: an expression to hold for a while and a motion to play once. */
export type Performance = { emotion: Emotion; gesture: Gesture };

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

  const candidate = value as { emotion?: unknown; gesture?: unknown };

  return isEmotion(candidate.emotion) && isGesture(candidate.gesture);
}
