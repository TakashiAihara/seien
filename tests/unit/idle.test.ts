import { describe, expect, test } from "bun:test";

import { facingOf } from "../../src/renderer/src/gesture";
import {
  createIdle,
  type Fidget,
  fidgetPose,
  fidgets,
  gape,
  squint,
  wanderingGaze,
} from "../../src/renderer/src/idle";

const names = Object.keys(fidgets) as Fidget[];
const free = { liveliness: "normal", emotion: "neutral", busy: false, hour: 14 } as const;

/** Numbers that look random and are the same each time. */
function numbers(): () => number {
  let seed = 7;

  return () => {
    seed = (seed * 16_807) % 2_147_483_647;

    return seed / 2_147_483_647;
  };
}

function movesIn(seconds: number, state: Parameters<ReturnType<typeof createIdle>["next"]>[1]) {
  const idle = createIdle(numbers());
  const moves: { at: number; move: string }[] = [];

  for (let now = 0; now < seconds; now += 0.5) {
    const next = idle.next(now, state);

    if (next) {
      moves.push({ at: now, move: next.move });
    }
  }

  return moves;
}

const isRare = (move: string) => "rare" in (fidgets[move as Fidget] ?? {});
const count = (moves: { move: string }[], move: string) =>
  moves.filter((one) => one.move === move).length;

describe("createIdle", () => {
  test("moves a little every now and then, and more so every few minutes", () => {
    const moves = movesIn(36_000, free);
    expect(new Set(moves.map(({ move }) => move))).toEqual(
      new Set(["stance", ...names.filter((name) => name !== "drowse")]),
    );

    for (const [index, { at, move }] of moves.entries()) {
      const before = moves[index - 1];
      expect(move === "stance" || move !== before?.move).toBe(true);
      expect(at - (before?.at ?? at)).toBeLessThanOrEqual(46);
    }

    const rare = moves.filter(({ move }) => isRare(move));

    for (const [index, { at }] of rare.entries()) {
      expect(at - (rare[index - 1]?.at ?? at - 150)).toBeGreaterThanOrEqual(150);
      expect(at - (rare[index - 1]?.at ?? at)).toBeLessThanOrEqual(331);
    }
  });

  test("is fresh in the morning and sleepy at night", () => {
    const [morning, noon, night] = [7, 14, 23].map((hour) => movesIn(72_000, { ...free, hour }));
    expect(count(morning!, "stretch")).toBeGreaterThan(count(noon!, "stretch"));
    expect(count(night!, "yawn")).toBeGreaterThan(count(noon!, "yawn"));
    expect(count(night!, "drowse")).toBeGreaterThan(count(morning!, "drowse"));
    expect(count(night!, "dance")).toBe(0);
    expect(count(noon!, "drowse")).toBe(0);
  });

  test("moves as often as the user chose", () => {
    const [few, normal, many] = (["few", "normal", "many"] as const).map(
      (liveliness) => movesIn(7200, { ...free, liveliness }).length,
    );
    expect(normal! / few!).toBeGreaterThan(1.6);
    expect(many! / normal!).toBeGreaterThan(1.6);
  });

  test("only changes its stance and looks around in a quiet moment", () => {
    for (const emotion of ["neutral", "sad"] as const) {
      const quiet = movesIn(7200, { ...free, liveliness: "quiet", emotion });
      expect(new Set(quiet.map(({ move }) => move))).toEqual(new Set(["stance", "look"]));
    }
  });

  test("does nothing when it is told to keep still or has something to do", () => {
    expect(movesIn(1200, { ...free, liveliness: "still" })).toEqual([]);
    expect(movesIn(1200, { ...free, busy: true })).toEqual([]);
  });

  test("waits after something happened", () => {
    const idle = createIdle(numbers());
    idle.wait(100);
    expect(idle.next(110, free)).toBeUndefined();
    expect(idle.next(131, free)).toBeDefined();
  });
});

test.each(names)("%s begins and ends where the avatar stands", (name) => {
  for (const version of ["0", "1"]) {
    for (const t of [-1, 0, fidgets[name].seconds, 99]) {
      const { offsets, footing, arms } = fidgetPose(name, t, 1, facingOf(version));
      expect(offsets).toEqual({ turns: {} });
      expect(footing).toEqual({});
      expect(arms.weight).toBe(0);
      expect(squint(name, t)).toBe(0);
      expect(gape(name, t)).toBe(0);
    }
  }
});

test("looks to one side, to the other, and ahead again", () => {
  expect(wanderingGaze("look", 1, 1)!.yaw).toBeGreaterThan(0);
  expect(wanderingGaze("look", 3, 1)!.yaw).toBeLessThan(0);
  expect(wanderingGaze("look", 1, -1)!.yaw).toBeLessThan(0);
  expect(wanderingGaze("look", 4.2, 1)).toEqual({ yaw: 0, pitch: 0 });
  expect(wanderingGaze("stretch", 1, 1)).toBeUndefined();
});

test("closes its eyes to yawn and stretch, and opens its mouth only to yawn", () => {
  expect(squint("yawn", 2)).toBe(1);
  expect(gape("yawn", 2)).toBeGreaterThan(0.5);
  expect(squint("stretch", 1.9)).toBe(1);
  expect(gape("stretch", 1.9)).toBe(0);
  expect(squint("dance", 3)).toBe(0);
});

test("nods off slowly and wakes with a start", () => {
  const sunk = (t: number) =>
    fidgetPose("drowse", t, 1, facingOf("1")).offsets.turns.head?.[0] ?? 0;
  expect(sunk(1)).toBeLessThan(sunk(4));
  expect(sunk(4)).toBeGreaterThan(0.3);
  expect(sunk(4.8)).toBe(0);
});

test("feet that dance or dangle stay above the floor and near the body", () => {
  for (const name of names) {
    for (let t = 0; t < fidgets[name].seconds; t += 0.05) {
      const { footing } = fidgetPose(name, t, -1, facingOf("0"));
      expect(footing.leftUp ?? 0).toBeGreaterThanOrEqual(0);
      expect(footing.rightUp ?? 0).toBeGreaterThanOrEqual(0);
      expect(Math.abs(footing.side ?? 0)).toBeLessThan(0.12);
    }
  }
});
