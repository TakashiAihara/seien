import { describe, expect, test } from "bun:test";
import { headTop, placeBubble } from "../../src/main/bubble-placement";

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
