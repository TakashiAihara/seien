import { describe, expect, test } from "bun:test";
import { Vector3 } from "three";

import { facingOf } from "../../src/renderer/src/gesture";
import { armTurns, fingerTurns, motionOffsets, motionSeconds } from "../../src/renderer/src/parts";
import { type Arms, isPerformance, type Motion, parts } from "../../src/shared/performance";

const still: Motion = {
  arms: "down",
  head: "still",
  body: "still",
  size: "normal",
  speed: "normal",
};
const versions = ["0", "1"].map((version) => ({ version, facing: facingOf(version) }));

/** The usual sizes of a person 1.5 m tall, in meters. */
const shoulder = 0.1;
const upper = 0.23;
const lower = 0.21;
const toFingers = 0.15;
const chest = { halfWidth: 0.13, depth: 0.07 };

/** Where the elbow and the fingertips are as the avatar feels it, from the middle of its shoulders. */
function reach(motion: Motion, t: number, version: string, side: "left" | "right") {
  const facing = facingOf(version);
  const { turns } = armTurns(motion, t, facing);
  const upperTurn = turns[`${side}UpperArm`];
  const lowerTurn = turns[`${side}LowerArm`];

  if (!upperTurn || !lowerTurn) {
    return undefined;
  }

  const outward = (side === "left" ? 1 : -1) * facing.raiseLeft;
  const elbow = new Vector3(outward * upper, 0, 0).applyQuaternion(upperTurn);
  const along = (length: number) =>
    new Vector3(outward * length, 0, 0)
      .applyQuaternion(lowerTurn)
      .applyQuaternion(upperTurn)
      .add(elbow);
  const felt = ({ x, y, z }: Vector3) => ({
    out: x * outward + shoulder,
    up: y,
    front: z * facing.forward,
  });

  return { elbow: felt(elbow), wrist: felt(along(lower)), tips: felt(along(lower + toFingers)) };
}

const moments = (motion: Motion) =>
  Array.from({ length: 40 }, (_, i) => 0.35 + (i / 39) * (motionSeconds(motion) - 0.7));

describe("arms", () => {
  const moving = parts.arms.filter((arms): arms is Exclude<Arms, "down"> => arms !== "down");

  test.each(moving)("%s stays out of the body and within the window", (arms) => {
    for (const size of parts.size) {
      const motion: Motion = { ...still, arms, size };

      for (const { version } of versions) {
        for (const side of ["left", "right"] as const) {
          for (const t of moments(motion)) {
            const arm = reach(motion, t, version, side);

            for (const point of arm ? [arm.wrist, arm.tips] : []) {
              const beside = Math.abs(point.out) > chest.halfWidth;
              expect(beside || point.up > 0.05 || point.front > chest.depth).toBe(true);
              // The window is about 0.73 times as wide as the avatar is tall.
              expect(point.out).toBeLessThan(0.54);
            }
          }
        }
      }
    }
  });

  test.each(moving)("%s looks the same on both versions of VRM", (arms) => {
    const motion: Motion = { ...still, arms };

    for (const side of ["left", "right"] as const) {
      const [old, current] = ["0", "1"].map((version) => reach(motion, 1.1, version, side));
      expect(old === undefined).toBe(current === undefined);

      for (const key of ["out", "up", "front"] as const) {
        expect(old?.tips[key] ?? 0).toBeCloseTo(current?.tips[key] ?? 0);
      }
    }
  });

  test("hands come together where they should", () => {
    for (const arms of ["together", "clap"] as const) {
      const closest = Math.min(
        ...moments(still).map((t) => Math.abs(reach({ ...still, arms }, t, "1", "left")!.tips.out)),
      );
      expect(closest).toBeLessThan(0.03);
    }
  });
});

test.each([...parts.speed])("a %s motion starts and ends at rest", (speed) => {
  for (const { facing } of versions) {
    const motion: Motion = { arms: "fist", head: "nod", body: "bounce", size: "big", speed };

    for (const t of [-1, 0, motionSeconds(motion), 99]) {
      expect(armTurns(motion, t, facing)).toEqual({ weight: 0, turns: {} });
      expect(motionOffsets(motion, t, facing)).toEqual({ turns: {}, lift: 0 });
      expect(fingerTurns(motion, t, facing).every(([, turn]) => turn.every((v) => v === 0))).toBe(
        true,
      );
    }
  }
});

test("the neck never bends far, whatever is combined", () => {
  for (const head of parts.head) {
    for (const body of parts.body.filter((name) => name !== "bow")) {
      const motion: Motion = { ...still, head, body, size: "big" };

      for (const t of moments(motion)) {
        const { turns } = motionOffsets(motion, t, facingOf("1"));
        const [x, , z] = turns.head ?? [0, 0, 0];
        expect(Math.hypot(x + (turns.neck?.[0] ?? 0), z + (turns.neck?.[2] ?? 0))).toBeLessThan(
          0.55,
        );
      }
    }
  }
});

test("only whole performances get to the avatar", () => {
  expect(isPerformance({ emotion: "happy", gesture: "wave" })).toBe(true);
  expect(isPerformance({ emotion: "happy", motion: still })).toBe(true);
  expect(isPerformance({ emotion: "happy", motion: { ...still, arms: "fly" } })).toBe(false);
  expect(isPerformance({ emotion: "happy", motion: { arms: "wave" } })).toBe(false);
  expect(isPerformance({ emotion: "angry", motion: still })).toBe(false);
  expect(isPerformance({ emotion: "happy" })).toBe(false);
  expect(isPerformance({ emotion: "sad", gesture: "none", stance: "hold" })).toBe(true);
  expect(isPerformance({ emotion: "sad", gesture: "none", stance: "any", quiet: true })).toBe(true);
  expect(isPerformance({ emotion: "sad", gesture: "none", stance: "fly" })).toBe(false);
  expect(isPerformance({ emotion: "sad", gesture: "none", quiet: "yes" })).toBe(false);
});
