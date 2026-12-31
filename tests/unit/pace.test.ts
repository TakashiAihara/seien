import { describe, expect, test } from "bun:test";

import type { HistoryEntry } from "../../src/main/history";
import { goesWell, paceOf } from "../../src/main/pace";

const now = new Date("2026-12-31T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const entry = (kind: HistoryEntry["kind"], minutes: number) => ({ kind, at: ago(minutes) });

describe("goesWell", () => {
  test("sees two good answers in a row", () => {
    expect(goesWell([entry("done", 100)], [], now)).toBe(false);
    expect(goesWell([entry("done", 100), entry("asked", 40), entry("done", 30)], [], now)).toBe(
      true,
    );
    expect(goesWell([entry("done", 100), entry("start", 30)], [], now)).toBe(true);
    expect(goesWell([entry("done", 100), entry("done", 30), entry("later", 5)], [], now)).toBe(
      false,
    );
    expect(goesWell([entry("done", 400), entry("done", 30)], [], now)).toBe(false);
  });

  test("counts what was finished without an ask, and nothing twice", () => {
    expect(goesWell([], [ago(90), ago(20)], now)).toBe(true);
    expect(goesWell([entry("done", 20)], [ago(20)], now)).toBe(false);
  });
});

describe("paceOf", () => {
  const pace = (strength: "gentle" | "normal" | "persistent", goesWell = false) =>
    paceOf({ strength, minutes: 60, goesWell });

  test("follows the strength", () => {
    expect(pace("normal")).toEqual({ minutes: 60, soonest: 5, insists: 120 });
    expect(pace("gentle")).toEqual({
      minutes: 120,
      soonest: 60,
      insists: Number.POSITIVE_INFINITY,
    });
    expect(pace("persistent")).toEqual({ minutes: 30, soonest: 5, insists: 30 });
  });

  test("steps back when things go well, unless the user wants to be pushed", () => {
    expect(pace("normal", true)).toEqual({
      minutes: 120,
      soonest: 60,
      insists: Number.POSITIVE_INFINITY,
    });
    expect(pace("persistent", true)).toEqual(pace("persistent"));
  });
});
