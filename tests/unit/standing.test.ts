import { describe, expect, test } from "bun:test";
import { Quaternion, Vector3 } from "three";

import { facingOf } from "../../src/renderer/src/gesture";
import {
  addFooting,
  type Footing,
  type Leg,
  legLength,
  type Lower,
  mirrorFooting,
  poseLower,
  sides,
} from "../../src/renderer/src/legs";
import { createStance, moveSeconds, standingIn } from "../../src/renderer/src/standing";
import { emotions } from "../../src/shared/performance";
import { stanceNames, suits } from "../../src/shared/stance";
import { alongLowerArm, clothedDepth } from "./loose-clothes";

const versions = ["0", "1"] as const;

/** The legs of a person 1.5 m tall, as an avatar of either version has them. */
function body(version: string): Lower {
  const { raiseLeft, forward } = facingOf(version);
  const leg = (outward: number): Leg => ({
    hip: new Vector3(0.08 * outward, -0.04, 0),
    knee: new Vector3(0.005 * outward, -0.36, 0),
    ankle: new Vector3(0, -0.37, -0.02 * forward),
    toes: new Vector3(0, -0.06, 0.12 * forward),
  });

  return {
    hips: new Vector3(0, 0.84, 0),
    legs: { left: leg(raiseLeft), right: leg(-raiseLeft) },
  };
}

/** Where the joints of a leg end up, as the avatar feels it: to its left, up, and to the front. */
function jointsOf(version: string, footing: Footing) {
  const facing = facingOf(version);
  const lower = body(version);
  const { hips, legs } = poseLower(lower, footing, facing);
  const felt = ({ x, y, z }: Vector3) => ({
    left: x * facing.raiseLeft,
    up: y,
    front: z * facing.forward,
  });

  return Object.fromEntries(
    sides.map((side) => {
      const leg = lower.legs[side];
      const turns = legs[side];
      const upper = hips.turn.clone().multiply(turns.upper);
      const shin = upper.clone().multiply(turns.lower);
      const foot = shin.clone().multiply(turns.foot);
      const hip = leg.hip.clone().applyQuaternion(hips.turn).add(hips.position);
      const knee = leg.knee.clone().applyQuaternion(upper).add(hip);
      const ankle = leg.ankle.clone().applyQuaternion(shin).add(knee);
      const toes = leg.toes.clone().applyQuaternion(foot).add(ankle);

      return [
        side,
        { hip: felt(hip), knee: felt(knee), ankle: felt(ankle), toes: felt(toes), foot },
      ];
    }),
  ) as Record<
    (typeof sides)[number],
    { [J in "hip" | "knee" | "ankle" | "toes"]: Felt } & { foot: Quaternion }
  >;
}
type Felt = { left: number; up: number; front: number };

const near = (a: Felt, b: Felt, within = 0.004) => {
  for (const key of ["left", "up", "front"] as const) {
    expect(Math.abs(a[key] - b[key])).toBeLessThan(within);
  }
};

describe("legs", () => {
  test.each(versions)("stand as they were made when nothing moves (VRM %s)", (version) => {
    const { legs, hips } = poseLower(body(version), {}, facingOf(version));
    expect(hips.position.y).toBeCloseTo(0.84);

    for (const side of sides) {
      for (const turn of Object.values(legs[side])) {
        expect(turn.angleTo(new Quaternion())).toBeLessThan(0.08);
      }
    }
  });

  test.each(versions)("keep the soles where they are while the hips move (VRM %s)", (version) => {
    const made = jointsOf(version, {});

    for (const footing of [
      { up: -0.15 },
      { side: 0.06, up: -0.02, roll: 0.06 },
      { front: -0.08, up: -0.03, yaw: 0.2 },
    ]) {
      const moved = jointsOf(version, footing);

      for (const side of sides) {
        near(moved[side].ankle, made[side].ankle);
        near(moved[side].toes, made[side].toes);
        // The knee bends to the front, and never backward.
        const straight = (moved[side].hip.front + moved[side].ankle.front) / 2;
        expect(moved[side].knee.front).toBeGreaterThan(straight - 0.012);
      }
    }

    expect(jointsOf(version, { up: -0.15 }).left.knee.front).toBeGreaterThan(0.1);
  });

  test.each(versions)("lift the heel over toes that stay (VRM %s)", (version) => {
    const made = jointsOf(version, {});
    const lifted = jointsOf(version, { leftHeel: 0.5, rightHeel: 0.5, up: 0.06 });

    for (const side of sides) {
      near(lifted[side].toes, made[side].toes);
      expect(lifted[side].ankle.up - made[side].ankle.up).toBeGreaterThan(0.03);
    }
  });

  test("do the same on both versions, and step to the side that they say", () => {
    const footing = {
      side: 0.03,
      up: -0.03,
      leftOut: 0.1,
      leftFront: 0.15,
      rightTurn: 0.4,
      yaw: 0.1,
    };
    const [old, current] = versions.map((version) => jointsOf(version, footing));

    for (const side of sides) {
      for (const joint of ["hip", "knee", "ankle", "toes"] as const) {
        near(old![side][joint], current![side][joint], 1e-6);
      }
    }

    const made = jointsOf("1", {});
    expect(current!.left.ankle.left).toBeGreaterThan(made.left.ankle.left + 0.05);
    expect(current!.left.ankle.front).toBeGreaterThan(0.08);
    // Toes turned out point away from the other foot.
    expect(current!.right.toes.left).toBeLessThan(current!.right.ankle.left - 0.03);
    const mirrored = jointsOf("1", mirrorFooting(footing));
    expect(mirrored.right.ankle.left).toBeCloseTo(-current!.left.ankle.left);
    expect(mirrored.right.knee.front).toBeCloseTo(current!.left.knee.front);
    expect(addFooting({ up: 0.1 }, { up: -0.1, side: 0.2 })).toMatchObject({ up: 0, side: 0.2 });
  });

  test("a leg that cannot reach stretches toward the foot without breaking", () => {
    const { legs } = poseLower(body("1"), { up: 0.5 }, facingOf("1"));
    expect(Object.values(legs.left).every((turn) => Number.isFinite(turn.x + turn.w))).toBe(true);
  });
});

/** The usual sizes of a person 1.5 m tall, in meters. */
const shoulder = 0.1;
const upperArm = 0.23;
const lowerArm = 0.21;
const toFingers = 0.15;

/** Where the wrist and the fingertips are, or other parts, from the middle of the shoulders. */
function handOf(
  arms: ReturnType<typeof standingIn>["arms"],
  version: string,
  side: "left" | "right",
  lengths = [lowerArm, lowerArm + toFingers],
) {
  const facing = facingOf(version);
  const outward = (side === "left" ? 1 : -1) * facing.raiseLeft;
  const elbow = new Vector3(outward * upperArm, 0, 0).applyQuaternion(arms[`${side}UpperArm`]);
  const along = (length: number) =>
    new Vector3(outward * length, 0, 0)
      .applyQuaternion(arms[`${side}LowerArm`])
      .applyQuaternion(arms[`${side}UpperArm`])
      .add(elbow);

  return lengths.map(along).map(({ x, y, z }) => ({
    out: x * outward + shoulder,
    up: y,
    front: z * facing.forward,
  }));
}

describe("stances", () => {
  test("hands stay out of the body on the way from every stance to every other", () => {
    for (const version of versions) {
      const facing = facingOf(version);

      for (const before of stanceNames) {
        for (const after of stanceNames) {
          for (const mirrored of [0.2, 0.8]) {
            let step = 0;
            const stance = createStance(() => mirrored);
            const go = (wanted: typeof before, now: number) =>
              stance.move({ wanted, emotion: "neutral", quiet: false }, facing, now);
            go(before, 0);
            go(after, 10);

            for (; step <= 20; step += 1) {
              const { arms } = stance.at(facing, 10 + (step / 20) * moveSeconds);

              for (const side of sides) {
                for (const { out, up, front } of handOf(arms, version, side)) {
                  const clear = Math.abs(out) > 0.125 || up > 0.05 || Math.abs(front) > 0.065;
                  expect(clear || `${before} to ${after}, step ${step}, ${side}`).toBe(true);
                }
              }
            }
          }
        }
      }
    }
  });

  test("arms in front of the body stay out of loose clothes", () => {
    const lengths = alongLowerArm.map((share) => share * (lowerArm + toFingers));

    for (const version of versions) {
      for (const name of stanceNames.filter((stance) => stance !== "behind")) {
        for (const mirrored of [false, true]) {
          const { arms } = standingIn(name, mirrored, facingOf(version));

          for (const side of sides) {
            for (const { out, up, front } of handOf(arms, version, side, lengths)) {
              const clear = up > 0.02 || front >= clothedDepth(out);
              expect(clear || `${name}, ${side}: ${out}, ${front}`).toBe(true);
            }
          }
        }
      }
    }
  });

  test("the soles stay on the floor and the head stays over them", () => {
    for (const name of stanceNames) {
      for (const mirrored of [false, true]) {
        const { footing } = standingIn(name, mirrored, facingOf("1"));
        const made = jointsOf("1", {});
        const now = jointsOf("1", footing);

        for (const side of sides) {
          expect(Math.abs(now[side].toes.up - made[side].toes.up)).toBeLessThan(0.006);
          expect(Math.abs(now[side].ankle.up - made[side].ankle.up)).toBeLessThan(0.006);
        }

        expect(Math.abs(footing.side ?? 0) * legLength(body("1"))).toBeLessThan(0.08);
      }
    }
  });

  test("there is a choice for every face, also in a quiet moment", () => {
    for (const emotion of emotions) {
      expect(stanceNames.filter((name) => suits(name, emotion, true)).length).toBeGreaterThan(1);
      expect(stanceNames.filter((name) => suits(name, emotion, false)).length).toBeGreaterThan(2);
    }
  });

  test("never stays as it is, and takes the wanted stance when it fits", () => {
    const facing = facingOf("1");
    const values = [0, 0.3, 0.99, 0.5, 0.7];
    let i = 0;
    const stance = createStance(() => values[i++ % values.length]!);
    const move = (wanted: "any" | "hips" | "front", emotion: "happy" | "sad" = "happy") =>
      stance.move({ wanted, emotion, quiet: false }, facing, i);
    expect(move("hips")).toBe("hips");
    expect(move("hips")).not.toBe("hips");
    expect(move("hips", "sad")).not.toBe("hips");
    let last = move("any");

    for (let turn = 0; turn < 30; turn += 1) {
      const next = move("any");
      expect(next).not.toBe(last);
      last = next;
    }
  });

  test("goes on smoothly when it changes its mind on the way", () => {
    const facing = facingOf("1");
    const stance = createStance(() => 0.3);
    stance.move({ wanted: "hips", emotion: "happy", quiet: false }, facing, 0);
    const before = stance.at(facing, 0.7).arms.leftLowerArm;
    stance.move({ wanted: "behind", emotion: "happy", quiet: false }, facing, 0.7);
    expect(stance.at(facing, 0.7).arms.leftLowerArm.angleTo(before)).toBeLessThan(0.01);
    expect(stance.isMoving(1)).toBe(true);
    expect(stance.isMoving(0.71 + moveSeconds)).toBe(false);
  });
});
