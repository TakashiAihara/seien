import { describe, expect, test } from "bun:test";

import { facingOf } from "../../src/renderer/src/gesture";
import {
  createIdle,
  type Fidget,
  fidgetPose,
  fidgets,
  squint,
  wanderingGaze,
} from "../../src/renderer/src/idle";

const names = Object.keys(fidgets) as Fidget[];
const free = { liveliness: "lively", emotion: "neutral", busy: false } as const;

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

describe("createIdle", () => {
  test("moves every now and then, and never fidgets the same way twice in a row", () => {
    const moves = movesIn(3600, free);
    expect(new Set(moves.map(({ move }) => move))).toEqual(new Set(["stance", ...names]));

    for (const [index, { at, move }] of moves.entries()) {
      const before = moves[index - 1];

      if (before) {
        expect(at - before.at).toBeGreaterThanOrEqual(20);
        expect(at - before.at).toBeLessThanOrEqual(46);
        expect(move === "stance" || move !== before.move).toBe(true);
      }
    }
  });

  test("only changes its stance and looks around in a quiet moment, and less often", () => {
    const quiet = movesIn(3600, { ...free, liveliness: "quiet" });
    expect(new Set(quiet.map(({ move }) => move))).toEqual(new Set(["stance", "look"]));
    expect(quiet.length).toBeLessThan(movesIn(3600, free).length);
  });

  test("does nothing when it is told to keep still or has something to do", () => {
    expect(movesIn(600, { ...free, liveliness: "still" })).toEqual([]);
    expect(movesIn(600, { ...free, busy: true })).toEqual([]);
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
      expect(offsets).toEqual({ turns: {}, lift: 0 });
      expect(footing).toEqual({});
      expect(arms.weight).toBe(0);
      expect(squint(name, t)).toBe(0);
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
