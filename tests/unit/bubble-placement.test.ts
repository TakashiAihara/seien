import { describe, expect, test } from "bun:test";
import { headTop, placeAtSpot, placeBubble, spotOf } from "../../src/main/bubble-placement";

const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
const bubble = { width: 300, height: 120 };

describe("placeBubble", () => {
  test("puts the bubble above the head, centred on the avatar", () => {
    const avatar = { x: 800, y: 400, width: 400, height: 720 };
    const placed = placeBubble(avatar, bubble, workArea);

    expect(placed).toEqual({ x: 850, y: 400 + 720 * headTop - 120, tail: "bottom" });
  });

  test("keeps the bubble on screen when the avatar is near the left edge", () => {
    const placed = placeBubble({ x: -100, y: 400, width: 400, height: 720 }, bubble, workArea);

    expect(placed.x).toBe(0);
    expect(placed.tail).toBe("bottom");
  });

  test("moves beside the head when there is no room above", () => {
    const avatar = { x: 800, y: -60, width: 400, height: 720 };
    const placed = placeBubble(avatar, bubble, workArea);

    expect(placed).toEqual({ x: 1080, y: 84, tail: "left" });
  });

  test("uses the left side when the right side is off screen", () => {
    const avatar = { x: 1600, y: -60, width: 400, height: 720 };
    const placed = placeBubble(avatar, bubble, workArea);

    expect(placed).toEqual({ x: 1420, y: 84, tail: "right" });
  });

  test("stays on screen wherever the avatar was dragged", () => {
    for (let x = -350; x <= 1900; x += 50) {
      for (let y = -650; y <= 1000; y += 50) {
        const placed = placeBubble({ x, y, width: 400, height: 720 }, bubble, workArea);

        expect(placed.x).toBeWithin(0, workArea.width - bubble.width + 1);
        expect(placed.y).toBeWithin(0, workArea.height - bubble.height + 1);
      }
    }
  });

  test("respects a work area that does not start at the origin", () => {
    const placed = placeBubble({ x: 2000, y: 100, width: 400, height: 720 }, bubble, {
      x: 1920,
      y: 40,
      width: 1280,
      height: 1000,
    });

    expect(placed.y).toBeGreaterThanOrEqual(40);
    expect(placed.x).toBeGreaterThanOrEqual(1920);
  });
});

describe("placeAtSpot", () => {
  const avatar = { x: 800, y: 300, width: 400, height: 720 };

  test("puts the bubble back where the user let it go", () => {
    for (const at of [
      { x: 500, y: 200 },
      { x: 1200, y: 700 },
      { x: 860, y: 40 },
    ]) {
      const spot = spotOf(avatar, { ...at, ...bubble });
      expect(placeAtSpot(avatar, bubble, workArea, spot)).toMatchObject(at);
    }
  });

  test("points at the avatar from where it is", () => {
    const tailAt = (x: number, y: number) =>
      placeAtSpot(avatar, bubble, workArea, spotOf(avatar, { x, y, ...bubble })).tail;
    expect(tailAt(860, 100)).toBe("bottom");
    expect(tailAt(400, 700)).toBe("right");
    expect(tailAt(1250, 700)).toBe("left");
  });

  test("follows the avatar's place and size, and grows away from its head", () => {
    const spot = spotOf(avatar, { x: 850, y: 200, ...bubble });
    const moved = { x: 100, y: 400, width: 200, height: 360 };
    // Above the head: the lower edge stays, 20 of 720 above the window's top.
    expect(placeAtSpot(moved, { width: 300, height: 200 }, workArea, spot)).toEqual({
      x: 50,
      y: 410 - 200,
      tail: "bottom",
    });
  });

  test("comes back onto the screen", () => {
    const spot = spotOf(avatar, { x: 1700, y: -90, ...bubble });
    expect(placeAtSpot(avatar, bubble, workArea, spot)).toMatchObject({ x: 1620, y: 0 });
  });
});
