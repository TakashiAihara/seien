import { describe, expect, test } from "bun:test";

import { jump, gestureFooting, motionFooting } from "../../src/renderer/src/steps";
import { gestureSeconds } from "../../src/renderer/src/gesture";
import type { Footing } from "../../src/renderer/src/legs";
import { motionSeconds } from "../../src/renderer/src/parts";
import { gestures, type Motion, parts } from "../../src/shared/performance";

const still: Motion = {
  arms: "down",
  head: "still",
  body: "still",
  size: "normal",
  speed: "normal",
};
const motions: [string, Motion][] = [
  ...parts.arms.map((arms): [string, Motion] => [arms, { ...still, arms }]),
  ...parts.body.map((body): [string, Motion] => [body, { ...still, body }]),
  ["a big jump", { ...still, arms: "raised", body: "bounce", size: "big", speed: "quick" }],
];

const moments = (seconds: number, count = 120) =>
  Array.from({ length: count + 1 }, (_, i) => (i / count) * seconds);

describe.each(motions)("%s", (_name, motion) => {
  const seconds = motionSeconds(motion);

  test("begins and ends with the feet where they were", () => {
    for (const t of [-1, 0, seconds, 99]) {
      expect(motionFooting(motion, t)).toEqual({});
    }
  });

  test("never jerks, and never steps through the floor", () => {
    let last: Footing = {};

    for (const t of moments(seconds)) {
      const now = motionFooting(motion, t);

      for (const key of [
        "side",
        "up",
        "front",
        "leftUp",
        "rightUp",
        "leftFront",
        "rightFront",
      ] as const) {
        expect(Math.abs((now[key] ?? 0) - (last[key] ?? 0))).toBeLessThan(0.05);
      }

      expect(now.leftUp ?? 0).toBeGreaterThanOrEqual(0);
      expect(now.rightUp ?? 0).toBeGreaterThanOrEqual(0);
      last = now;
    }
  });

  test("lifts a foot to move it", () => {
    let last: Footing = {};

    for (const t of moments(seconds)) {
      const now = motionFooting(motion, t);

      for (const side of ["left", "right"] as const) {
        const moved = Math.abs((now[`${side}Front`] ?? 0) - (last[`${side}Front`] ?? 0));
        // At the very start and end of a step the foot has hardly moved.
        expect(
          moved < 0.004 || Math.max(now[`${side}Up`] ?? 0, last[`${side}Up`] ?? 0) > 0.0005,
        ).toBe(true);
      }

      last = now;
    }
  });
});

test("a jump gathers strength, leaves the floor, and lands softly", () => {
  const ups = moments(1, 50).map((share) => jump(share));
  expect(Math.min(...ups.map(({ up = 0 }) => up))).toBeLessThan(-0.1);
  expect(Math.max(...ups.map(({ leftUp = 0 }) => leftUp))).toBeGreaterThan(0.07);
  expect(jump(0.2).leftUp).toBeUndefined();
  expect(jump(0.85).up).toBeLessThan(0);
  expect([jump(0), jump(1)]).toEqual([{}, {}]);
});

test("a small motion moves the legs less than a big one", () => {
  const lowest = (size: Motion["size"]) => {
    const motion: Motion = { ...still, body: "bounce", size };

    return Math.min(...moments(motionSeconds(motion)).map((t) => motionFooting(motion, t).up ?? 0));
  };
  expect(lowest("small")).toBeGreaterThan(lowest("normal"));
  expect(lowest("normal")).toBeGreaterThan(lowest("big"));
});

test.each(gestures.filter((gesture) => gesture !== "none"))(
  "the fixed %s uses the legs too",
  (gesture) => {
    const most = moments(gestureSeconds[gesture]).flatMap((t) =>
      Object.values(gestureFooting(gesture, t)).map(Math.abs),
    );
    expect(Math.max(...most)).toBeGreaterThan(0.02);
    expect(gestureFooting(gesture, gestureSeconds[gesture])).toEqual({});
  },
);
