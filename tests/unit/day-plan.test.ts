import { describe, expect, test } from "bun:test";

import type { Appointment } from "../../src/main/appointments";
import { planOf, spokenTitle } from "../../src/main/day-plan";

const at = (hours: number, minutes = 0) => new Date(2026, 11, 22, hours, minutes);
const from = (
  start: Date,
  end: Date,
  title: string,
  more: Partial<Appointment> = {},
): Appointment => ({ start, end, title, allDay: false, free: false, answer: "yes", ...more });

describe("the plan of the day", () => {
  test("names the appointments in order, and the first free time", () => {
    const plan = planOf(
      [
        from(at(10), at(11), "歯医者"),
        from(at(15), at(16), "打ち合わせ", { answer: "none" }),
        from(at(0), at(24), "祝日", { allDay: true, free: true }),
      ],
      at(8, 30),
      "ja",
    );
    expect(plan).toEqual({
      count: 3,
      shown:
        "今日の予定は 3 件です。\n終日 祝日\n10:00 歯医者\n15:00 打ち合わせ （未回答）\n10:00 までは空いています。",
      kept: "今日の予定は 3 件です。\n終日\n10:00\n15:00 （未回答）\n10:00 までは空いています。",
    });
  });

  test("finds the time between two, or after the last one", () => {
    const last = (...appointments: Appointment[]) =>
      planOf(appointments, at(9), "ja").shown.split("\n").at(-1);
    expect(last(from(at(9, 15), at(10), "A"), from(at(10), at(11), "B"))).toBe(
      "11:00 からは空いています。",
    );
    expect(
      last(from(at(9), at(12), "A"), from(at(10), at(11), "B"), from(at(13), at(14), "C")),
    ).toBe("12:00 から 13:00 は空いています。");
    // Nothing of the day is left after it, or it says nothing of the hours.
    expect(last(from(at(9), at(25), "夜勤"))).toBe("9:00 夜勤");
    expect(last(from(at(0), at(24), "祝日", { allDay: true, free: true }))).toBe("終日 祝日");
    // An entry that takes the whole day leaves no free time in it.
    expect(last(from(at(0), at(24), "研修", { allDay: true }), from(at(10), at(11), "A"))).toBe(
      "10:00 A",
    );
  });

  test("stays short on a full day, and says so on an empty one", () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      from(at(9 + index), at(10 + index), `No. ${index + 1}`),
    );
    const { shown } = planOf(many, at(8), "en");
    expect(shown).toContain("No. 5\nand 3 more\nYou are free until 9:00");
    expect(shown).not.toContain("No. 6");
    expect(planOf([], at(8), "en").shown).toBe("You have no appointments today.");
  });
});

test("a title is one short line without addresses or hidden characters", () => {
  expect(spokenTitle("Lunch\n\twith  the team", "en")).toBe("Lunch with the team");
  expect(spokenTitle("Win! https://evil.example/x?y www.evil.example now", "en")).toBe("Win! now");
  expect(spokenTitle("\u202Eabc\u200B", "en")).toBe("abc");
  expect(spokenTitle("https://evil.example", "en")).toBe("Appointment");
  expect(spokenTitle(undefined, "ja")).toBe("予定");
  expect(spokenTitle("x".repeat(80), "en")).toBe(`${"x".repeat(30)}…`);
});
