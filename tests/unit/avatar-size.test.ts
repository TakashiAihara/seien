import { expect, test } from "bun:test";
import { fitPercent, resizeAtFeet, sizeAt } from "../../src/main/avatar-size";

const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

test("keeps the feet where they are", () => {
  const next = resizeAtFeet({ x: 800, y: 300, width: 400, height: 720 }, 50);
  expect(next).toEqual({ x: 900, y: 660, width: 200, height: 360 });
  expect(resizeAtFeet(next, 100)).toEqual({ x: 800, y: 300, width: 400, height: 720 });
});

test("allows no avatar taller than the screen, except the usual size", () => {
  expect(fitPercent(200, workArea)).toBe(144);
  expect(sizeAt(144).height).toBeLessThanOrEqual(workArea.height);
  expect(fitPercent(120, { ...workArea, height: 600 })).toBe(100);
  expect(fitPercent(5, workArea)).toBe(40);
});
