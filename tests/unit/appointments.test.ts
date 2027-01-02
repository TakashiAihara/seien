import { describe, expect, test } from "bun:test";

import { type Appointment, createAgenda, takesTheUser } from "../../src/main/appointments";

const day = "2026-12-22T";
const at = (clock: string) => new Date(`${day}${clock}:00Z`);
const from = (start: string, end: string, more: Partial<Appointment> = {}): Appointment => ({
  start: at(start),
  end: at(end),
  allDay: false,
  free: false,
  answer: "yes",
  ...more,
});

test("a whole day, free time and a declined invitation do not take the user", () => {
  expect(takesTheUser(from("10:00", "11:00"))).toBe(true);
  expect(takesTheUser(from("10:00", "11:00", { answer: "maybe" }))).toBe(true);
  expect(takesTheUser(from("10:00", "11:00", { answer: "none" }))).toBe(true);
  expect(takesTheUser(from("10:00", "11:00", { answer: "no" }))).toBe(false);
  expect(takesTheUser(from("10:00", "11:00", { free: true }))).toBe(false);
  expect(takesTheUser(from("00:00", "23:59", { allDay: true }))).toBe(false);
  const trip = { start: at("10:00"), end: new Date(at("10:00").getTime() + 24 * 60 * 60_000) };
  expect(takesTheUser({ ...from("10:00", "11:00"), ...trip })).toBe(false);
});

describe("the agenda", () => {
  function setup(appointments: Appointment[]) {
    const it = {
      appointments,
      now: at("09:00").getTime(),
      reads: [] as string[],
      fails: false,
      connected: true,
      changes: 0,
      failures: 0,
    };
    const agenda = createAgenda({
      now: () => it.now,
      source: () =>
        it.connected
          ? {
              async between(start, end) {
                it.reads.push(`${start.toISOString()} ${end.toISOString()}`);

                if (it.fails) {
                  throw new Error("down");
                }

                return it.appointments;
              },
            }
          : undefined,
      changed: () => (it.changes += 1),
      failed: () => (it.failures += 1),
    });

    return { it, agenda, near: (clock: string) => agenda.near(at(clock)) };
  }

  test("says when one is near, from ten minutes before to its end", async () => {
    const { agenda, near } = setup([from("11:00", "11:30"), from("10:00", "11:00")]);
    await agenda.refresh();
    expect(near("09:49")).toBeUndefined();
    expect(near("09:50")).toBe("soon");
    expect(near("10:00")).toBe("on");
    // The next one follows at once.
    expect(near("10:55")).toBe("on");
    expect(near("11:00")).toBe("on");
    expect(near("11:30")).toBeUndefined();
  });

  test("counts the minutes to the next one that has not begun", async () => {
    const { agenda } = setup([from("10:00", "11:00"), from("13:00", "14:00")]);
    await agenda.refresh();
    expect(agenda.minutesToNext(at("09:15"))).toBe(45);
    expect(agenda.minutesToNext(at("10:30"))).toBe(150);
    expect(agenda.minutesToNext(at("13:30"))).toBeUndefined();
  });

  test("reads a day ahead, every ten minutes at most, and tells of changes only", async () => {
    const { it, agenda } = setup([from("10:00", "11:00")]);
    await agenda.refresh();
    it.now += 9 * 60_000;
    await agenda.refresh();
    expect(it.reads).toEqual(["2026-12-22T09:00:00.000Z 2026-12-23T09:00:00.000Z"]);
    it.now += 60_000;
    await agenda.refresh();
    expect(it.reads).toHaveLength(2);
    expect(it.changes).toBe(1);
  });

  test("keeps what it read last when reading fails", async () => {
    const { it, agenda, near } = setup([from("10:00", "11:00")]);
    await agenda.refresh();
    it.fails = true;
    it.now += 11 * 60_000;
    await agenda.refresh();
    expect(it.failures).toBe(1);
    expect(near("10:30")).toBe("on");
  });

  test("tries again at the next look while it has no answer at all", async () => {
    const { it, agenda, near } = setup([from("10:00", "11:00")]);
    it.fails = true;
    await agenda.refresh();
    it.fails = false;
    it.now += 60_000;
    await agenda.refresh();
    expect(near("10:30")).toBe("on");
  });

  test("waits longer each time Google keeps failing, and starts over after a change", async () => {
    const { it, agenda } = setup([]);
    const began = it.now;
    const triedAt: number[] = [];
    it.fails = true;

    for (let minute = 0; minute <= 40; minute += 1) {
      it.now = began + minute * 60_000;
      const before = it.reads.length;
      await agenda.refresh();

      if (it.reads.length > before) {
        triedAt.push(minute);
      }
    }

    expect(triedAt).toEqual([0, 1, 3, 7, 15, 25, 35]);
    await agenda.reset();
    it.now += 60_000;
    await agenda.refresh();
    expect(it.reads).toHaveLength(9);
  });

  test("tells what is left of the day, whole days first, and each meeting once", async () => {
    const local = (hours: number, minutes = 0) => new Date(2026, 11, 22, hours, minutes);
    const one = (from: Date, to: Date, more: Partial<Appointment> = {}): Appointment => ({
      ...{ start: from, end: to, allDay: false, free: false, answer: "yes" },
      ...more,
    });
    const meeting = one(local(15), local(16), { title: "Meeting" });
    const { agenda } = setup([
      meeting,
      { ...meeting },
      one(local(9), local(10), { title: "Over" }),
      one(local(13), local(14), { title: "Free", free: true }),
      one(local(14), local(15), { title: "Declined", answer: "no" }),
      one(local(0), local(24), { title: "Holiday", allDay: true, free: true }),
      one(local(-20), local(30), { title: "Trip" }),
      one(local(0), local(24), { title: "Not going", allDay: true, answer: "no" }),
      one(local(25), local(26), { title: "Tomorrow" }),
      one(local(11), local(12), { title: "Dentist" }),
    ]);
    expect(agenda.today(local(10, 30))).toBeUndefined();
    await agenda.refresh();
    expect(agenda.today(local(10, 30))!.map(({ title }) => title)).toEqual([
      "Holiday",
      "Trip",
      "Dentist",
      "Meeting",
    ]);
    expect(agenda.today(local(10, 30))![1]!.allDay).toBe(true);
    // It is on right now.
    expect(agenda.today(local(11, 30))).toHaveLength(4);
  });

  test("names those that start within ten minutes, but not what has begun", async () => {
    const { agenda } = setup([
      from("10:00", "11:00", { title: "A" }),
      from("10:00", "11:00", { title: "A" }),
      from("10:05", "11:00", { title: "B" }),
      from("10:05", "11:00", { title: "Free", free: true }),
    ]);
    await agenda.refresh();
    const soon = (clock: string) => agenda.soon(at(clock)).map(({ title }) => title);
    expect(soon("09:49")).toEqual([]);
    expect(soon("09:50")).toEqual(["A"]);
    expect(soon("09:55")).toEqual(["A", "B"]);
    expect(soon("10:00")).toEqual(["B"]);
    expect(soon("10:05")).toEqual([]);
  });

  test("forgets everything once there is no calendar to go by", async () => {
    const { it, agenda, near } = setup([from("10:00", "11:00")]);
    await agenda.refresh();
    it.connected = false;
    await agenda.reset();
    expect(near("10:30")).toBeUndefined();
  });

  test("drops an answer that comes after the calendar was changed", async () => {
    const slow = Promise.withResolvers<Appointment[]>();
    const answers = [slow.promise, Promise.resolve([from("13:00", "14:00")])];
    const agenda = createAgenda({
      now: () => at("09:00").getTime(),
      source: () => ({ between: () => answers.shift()! }),
    });
    const first = agenda.refresh();
    await agenda.reset();
    slow.resolve([from("10:00", "11:00")]);
    await first;
    expect(agenda.near(at("10:30"))).toBeUndefined();
    expect(agenda.near(at("13:30"))).toBe("on");
  });
});
