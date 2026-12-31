import { expect, test } from "bun:test";

import { inHours, pausedUntil } from "../../src/main/quiet";

test("knows hours within a day and past midnight", () => {
  const lunch = { from: "12:00", to: "13:00" };
  const night = { from: "22:30", to: "07:00" };
  expect(["11:59", "12:00", "12:59", "13:00"].map((at) => inHours(lunch, at))).toEqual([
    false,
    true,
    true,
    false,
  ]);
  expect(["22:29", "22:30", "3:5", "07:00"].map((at) => inHours(night, at))).toEqual([
    false,
    true,
    true,
    false,
  ]);
});

test("is over when the later of both times has passed", () => {
  const now = new Date("2026-12-31T12:00:00Z");
  const early = "2026-12-31T11:00:00.000Z";
  const late = "2026-12-31T13:00:00.000Z";
  expect(pausedUntil(undefined, now)).toBeUndefined();
  expect(pausedUntil({ pausedUntil: early }, now)).toBeUndefined();
  expect(pausedUntil({ pausedUntil: early, quietUntil: late }, now)).toEqual(new Date(late));
});
