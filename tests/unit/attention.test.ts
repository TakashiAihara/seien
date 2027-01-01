import { describe, expect, test } from "bun:test";

import { createGaze, farBreak, farSeconds, nearby } from "../../src/main/gaze";
import {
  createAttention,
  createPetting,
  gazeAt,
  gazeStep,
  headOffsets,
  lookSeconds,
  restSeconds,
} from "../../src/renderer/src/attention";
import { facingOf } from "../../src/renderer/src/gesture";

const window = { x: 100, y: 100, width: 200, height: 400 };

describe("the cursor", () => {
  test("counts within half the window's height of the window", () => {
    expect(nearby({ x: 150, y: 120 }, window)).toEqual({ x: 50, y: 20 });
    expect(nearby({ x: 500, y: 120 }, window)).toEqual({ x: 400, y: 20 });
    expect(nearby({ x: 501, y: 120 }, window)).toBeUndefined();
    expect(nearby({ x: 150, y: 701 }, window)).toBeUndefined();
  });

  test("is told when it moves, and once when it goes or may not be looked at", () => {
    const sent: unknown[] = [];
    let cursor = { x: 150, y: 120 };
    let allowed = true;
    const gaze = createGaze({
      allowed: () => allowed,
      allowedFar: () => false,
      now: () => 0,
      random: () => 0,
      cursor: () => cursor,
      window: () => window,
      send: (point) => sent.push(point),
    });
    gaze.look();
    gaze.look();
    cursor = { x: 151, y: 120 };
    gaze.look();
    allowed = false;
    gaze.look();
    gaze.look();
    allowed = true;
    gaze.look();
    cursor = { x: 9000, y: 0 };
    gaze.look();
    gaze.look();
    expect(sent).toEqual([{ x: 50, y: 20 }, { x: 51, y: 20 }, null, { x: 51, y: 20 }, null]);
  });
});

describe("a cursor far away", () => {
  const far = { x: 9000, y: 0 };

  function watching() {
    const sent: (object | null)[] = [];
    const it = {
      sent,
      now: 0,
      cursor: { ...far },
      allowedFar: true,
      run: (() => {}) as (seconds: number) => void,
    };
    const gaze = createGaze({
      allowed: () => true,
      allowedFar: () => it.allowedFar,
      now: () => it.now,
      random: () => 0,
      cursor: () => it.cursor,
      window: () => window,
      send: (point) => sent.push(point),
    });
    /** Ten looks a second, with the cursor moving all the time. */
    it.run = (seconds) => {
      for (let step = 0; step < seconds * 10; step += 1) {
        it.now += 0.1;
        it.cursor = { x: it.cursor.x + 1, y: it.cursor.y };
        gaze.look();
      }
    };

    return Object.assign(it, { look: gaze.look });
  }

  test("gets a look of a few seconds now and then", () => {
    const it = watching();
    it.run(farBreak.from - 1);
    expect(it.sent).toEqual([]);
    it.run(2);
    expect(it.sent[0]).toMatchObject({ y: -100 });
    it.run(farSeconds);
    expect(it.sent.at(-1)).toBeNull();
    expect(it.sent.length).toBeLessThanOrEqual(farSeconds * 10 + 2);
    it.sent.length = 0;
    it.run(farBreak.from - 5);
    expect(it.sent).toEqual([]);
    it.run(8);
    expect(it.sent.length).toBeGreaterThan(0);
  });

  test("waits until it moves", () => {
    const it = watching();
    it.look();
    it.now = farBreak.to;
    it.look();
    it.look();
    expect(it.sent).toEqual([]);
    it.cursor = { x: 8000, y: 0 };
    it.look();
    expect(it.sent).toHaveLength(1);
  });

  test("gets none while the avatar should not bother, which also ends a look", () => {
    const it = watching();
    it.allowedFar = false;
    it.run(farBreak.to);
    expect(it.sent).toEqual([]);
    it.allowedFar = true;
    it.run(1);
    expect(it.sent.at(-1)).not.toBeNull();
    it.allowedFar = false;
    it.run(0.1);
    expect(it.sent.at(-1)).toBeNull();
  });
});

describe("attention", () => {
  const point = { x: 1, y: 2 };

  test("looks for a few seconds at most, and then away", () => {
    const attention = createAttention();
    expect(attention.target(0)).toBeUndefined();
    let looked = 0;

    for (let now = 0; now < lookSeconds + restSeconds; now += 0.1) {
      attention.see({ x: now, y: 0 }, now);
      looked += attention.target(now) ? 0.1 : 0;
    }

    expect(looked).toBeCloseTo(lookSeconds, 0);
    const later = lookSeconds + restSeconds + 1;
    attention.see(point, later);
    expect(attention.target(later)).toEqual(point);
  });

  test("loses interest when the cursor lies still or leaves", () => {
    const still = createAttention();
    still.see(point, 0);
    expect(still.target(1)).toEqual(point);
    expect(still.target(2)).toBeUndefined();

    const gone = createAttention();
    gone.see(point, 0);
    expect(gone.target(0)).toEqual(point);
    gone.see(null, 0.1);
    expect(gone.target(0.1)).toBeUndefined();
  });

  test("turns toward the cursor, not too far, and the head follows on both kinds of avatar", () => {
    const head = { x: 100, y: 100 };
    const rightDown = gazeAt({ x: 150, y: 150 }, head, 300);
    expect(rightDown.yaw).toBeGreaterThan(0);
    expect(rightDown.pitch).toBeGreaterThan(0);
    expect(gazeAt({ x: -9000, y: -9000 }, head, 300)).toEqual({ yaw: -0.6, pitch: -0.35 });
    const [x1, y1] = headOffsets(rightDown, true, facingOf("1")).turns.head!;
    const [x0, y0] = headOffsets(rightDown, true, facingOf("0")).turns.head!;
    expect(x1).toBeGreaterThan(0);
    expect(x0).toBe(-x1);
    expect(y0).toBe(y1);
    // Without eyes that turn, the head does more.
    expect(headOffsets(rightDown, false, facingOf("1")).turns.head![1]).toBeGreaterThan(y1);

    let gaze = { yaw: 0, pitch: 0 };

    for (let step = 0; step < 60; step += 1) {
      gaze = gazeStep(gaze, rightDown, 1 / 60);
    }

    expect(gaze.yaw).toBeCloseTo(rightDown.yaw, 2);
  });
});

describe("petting", () => {
  /** Moves back and forth; returns how often it counted as petting. */
  function stroke(
    petting: ReturnType<typeof createPetting>,
    how: { from?: number; every?: number; width?: number; onHead?: boolean; pressed?: boolean },
  ): number {
    const { from = 0, every = 0.3, width = 40, onHead = true, pressed = false } = how;
    let times = 0;

    for (let turn = 0; turn < 7; turn += 1) {
      for (const share of [0, 0.5, 1]) {
        const x = turn % 2 === 0 ? share * width : (1 - share) * width;
        const now = from + (turn + share * 0.9) * every;
        times += petting.move({ x, onHead, pressed }, now) ? 1 : 0;
      }
    }

    return times;
  }

  test("is back and forth over the head without a button", () => {
    expect(stroke(createPetting(), {})).toBe(1);
    expect(stroke(createPetting(), { pressed: true })).toBe(0);
    expect(stroke(createPetting(), { onHead: false })).toBe(0);
    expect(stroke(createPetting(), { width: 8 })).toBe(0);
    expect(stroke(createPetting(), { every: 1 })).toBe(0);
  });

  test("is enjoyed once in a while", () => {
    const petting = createPetting();
    expect(stroke(petting, {})).toBe(1);
    expect(stroke(petting, { from: 3 })).toBe(0);
    expect(stroke(petting, { from: 15 })).toBe(1);
  });
});
