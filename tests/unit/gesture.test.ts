import { describe, expect, test } from "bun:test";
import {
  addOffsets,
  dozeOffsets,
  dozeStep,
  emotionSeconds,
  emotionWeight,
  envelope,
  facingOf,
  gestureOffsets,
  gestureSeconds,
  idleOffsets,
} from "../../src/renderer/src/gesture";
import { gestures } from "../../src/shared/performance";

const vrm1 = facingOf("1");
const vrm0 = facingOf("0");

describe("gestureOffsets", () => {
  for (const gesture of gestures) {
    test(`${gesture} starts and ends at rest`, () => {
      const duration = gestureSeconds[gesture];

      for (const t of [-1, 0, duration, duration + 1]) {
        const offsets = gestureOffsets(gesture, t, vrm1);
        expect(offsets.lift).toBe(0);

        for (const turn of Object.values(offsets.turns)) {
          expect(turn.every((v) => v === 0)).toBe(true);
        }
      }
    });
  }

  test("every motion but none moves something in its middle", () => {
    for (const gesture of gestures.filter((g) => g !== "none")) {
      const duration = gestureSeconds[gesture];
      const moved = [0.25, 0.4, 0.5, 0.6].some((share) => {
        const offsets = gestureOffsets(gesture, duration * share, vrm1);
        return Object.values(offsets.turns).some((turn) => turn.some((v) => Math.abs(v) > 0.05));
      });
      expect(moved).toBe(true);
    }
  });

  test("raises the right arm in opposite z directions for VRM 0.x and 1.0", () => {
    const one = gestureOffsets("wave", 1.2, vrm1).turns.rightUpperArm!;
    const zero = gestureOffsets("wave", 1.2, vrm0).turns.rightUpperArm!;

    expect(one[2]).toBeCloseTo(-zero[2]);
    expect(Math.abs(one[2])).toBeGreaterThan(2);
  });

  test("celebrate raises both arms the same amount, mirrored", () => {
    const turns = gestureOffsets("celebrate", 1.1, vrm1).turns;
    expect(turns.leftUpperArm![2]).toBeCloseTo(-turns.rightUpperArm![2]);
  });

  test("turns stay within a quarter turn past straight up", () => {
    for (const gesture of gestures) {
      for (let t = 0; t < gestureSeconds[gesture]; t += 0.05) {
        for (const turn of Object.values(gestureOffsets(gesture, t, vrm1).turns)) {
          expect(turn.every((v) => Math.abs(v) <= 3)).toBe(true);
        }
      }
    }
  });
});

test("envelope eases in and out and holds at 1 in the middle", () => {
  expect(envelope(0, 2)).toBe(0);
  expect(envelope(1, 2)).toBe(1);
  expect(envelope(0.1, 2)).toBeGreaterThan(0);
  expect(envelope(0.1, 2)).toBeLessThan(1);
  expect(envelope(2, 2)).toBe(0);
});

test("idle motion and a gesture add up", () => {
  const sum = addOffsets(idleOffsets(1, vrm1), gestureOffsets("bow", 1, vrm1));
  const idle = idleOffsets(1, vrm1).turns.chest!;
  const bow = gestureOffsets("bow", 1, vrm1).turns.chest!;
  expect(sum.turns.chest![0]).toBeCloseTo(idle[0] + bow[0]);
});

test("dozes off and wakes over two seconds, with the head sinking forward", () => {
  expect(dozeStep(0, true, 1)).toBe(0.5);
  expect(dozeStep(0.9, true, 1)).toBe(1);
  expect(dozeStep(0.2, false, 1)).toBe(0);
  expect(dozeOffsets(0, vrm1).turns.head![0]).toBe(0);
  expect(dozeOffsets(1, vrm1).turns.head![0]).toBeGreaterThan(0.2);
});

test("an expression shows, holds and fades", () => {
  expect(emotionWeight("happy", 0)).toBe(0);
  expect(emotionWeight("happy", 2)).toBeCloseTo(0.85);
  expect(emotionWeight("happy", emotionSeconds)).toBe(0);
  expect(emotionWeight("neutral", 2)).toBe(0);
});
