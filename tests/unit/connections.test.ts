import { describe, expect, test } from "bun:test";
import {
  calendarsChanged,
  type Connections,
  kaneoChanged,
  updateConnections,
} from "../../src/main/connections";
import type { ConnectionUpdate } from "../../src/shared/settings-api";

const jev = "https://api.typesafe.ai/v1/systemone";

const current: Connections = {
  coach: {
    kaneo: { url: "https://a.example.com", projectId: "p1" },
    decider: { url: jev, model: "jev-latest" },
    snoozes: { t: "2026-12-22T05:00:00Z" },
  },
  keys: { secrets: { kaneo: "ka", llm: "la", decider: "da" }, unreadable: {} },
};

const keep: ConnectionUpdate = {
  kaneoUrl: "https://a.example.com",
  kaneoProjectId: "p1",
  llmApi: "anthropic",
  llmUrl: "https://api.anthropic.com",
  llmModel: "claude-opus-5-5",
  name: "",
  instructions: "",
  remembers: true,
  decidesItself: false,
  deciderUrl: jev,
  deciderModel: "jev-latest",
  intervalMinutes: 30,
  strength: "normal",
  togetherMinutes: 25,
  looksForUpdates: true,
  takesCandidates: false,
  idleAmount: "normal",
  lively: true,
  judges: true,
  sharesApp: false,
  looks: false,
  looksAt: [],
  cheers: true,
  picks: true,
  diary: true,
  quietFrom: "",
  quietTo: "",
  quietInCalls: true,
  notCalls: [],
  quietInAppointments: true,
  tellsDay: true,
  tellsNext: true,
  tellsMail: true,
  stopsMail: true,
  sortsMail: false,
  calendars: ["primary"],
  diaryAt: "21:00",
  diaryFolder: "",
  learnsFromDiary: true,
  forgetHistory: false,
  keys: { kaneo: "", llm: "", decider: "" },
};

describe("updateConnections", () => {
  test("keeps the keys and snoozes when only the interval changes", () => {
    const next = updateConnections(current, keep);

    expect(next.keys).toEqual(current.keys);
    expect(next.coach.snoozes).toEqual(current.coach.snoozes);
    expect(next.coach.intervalMinutes).toBe(30);
    expect(kaneoChanged(current, next)).toBe(false);
  });

  test("keeps the calendars only when they are not just the user's own one", () => {
    const set = updateConnections(current, {
      ...keep,
      quietInAppointments: false,
      tellsDay: false,
      calendars: ["primary", "team"],
    });
    expect(set.coach).toMatchObject({
      quietInAppointments: false,
      tellsDay: false,
      calendars: ["primary", "team"],
    });
    const back = updateConnections({ ...current, coach: set.coach }, keep);
    expect(back.coach).not.toHaveProperty("calendars");
    expect(back.coach).not.toHaveProperty("quietInAppointments");
    expect(updateConnections(current, { ...keep, calendars: [] }).coach.calendars).toEqual([]);
    expect(back.coach).not.toHaveProperty("tellsDay");
    expect(calendarsChanged(current, set)).toBe(true);
    // The titles must be read, or forgotten, at once.
    for (const off of [{ tellsDay: false }, { tellsNext: false }]) {
      const untold = updateConnections(current, { ...keep, ...off });
      expect(untold.coach).toMatchObject(off);
      expect(calendarsChanged(current, untold)).toBe(true);
    }
    expect(calendarsChanged(current, updateConnections(current, keep))).toBe(false);
  });

  test("sets the avatar's name on one line, and goes back to seien when it is emptied", () => {
    const set = updateConnections(current, { ...keep, name: "  まる\n" });
    expect(set.coach.name).toBe("まる");
    expect(updateConnections(set, keep).coach).not.toHaveProperty("name");
  });

  test("sets the instructions, and forgets them when the field is emptied", () => {
    const set = updateConnections(current, { ...keep, instructions: "  Be brief.\n" });
    expect(set.coach.instructions).toBe("Be brief.");

    const emptied = updateConnections({ ...current, coach: set.coach }, keep);
    expect(emptied.coach).not.toHaveProperty("instructions");
  });

  test("forgets the model's key on a change of server, and keeps the server's bare address", () => {
    const own = { ...keep, llmUrl: " http://localhost:11434/v1/ ", llmModel: "qwen" };
    const next = updateConnections(current, own);
    expect(next.coach).toMatchObject({ llmUrl: "http://localhost:11434", llmModel: "qwen" });
    expect(next.keys.secrets).toEqual({ kaneo: "ka", decider: "da" });

    const typed = updateConnections(current, { ...own, keys: { ...own.keys, llm: "mine" } });
    expect(typed.keys.secrets.llm).toBe("mine");

    const back = updateConnections(typed, { ...keep, llmUrl: "" });
    expect(back.coach).not.toHaveProperty("llmUrl");
    expect(back.keys.secrets).not.toHaveProperty("llm");
  });

  test("writes down only that the memory is off", () => {
    expect(updateConnections(current, keep).coach).not.toHaveProperty("remembers");
    expect(updateConnections(current, { ...keep, remembers: false }).coach.remembers).toBe(false);
  });

  test("removes and replaces keys", () => {
    const next = updateConnections(current, {
      ...keep,
      keys: { kaneo: " new ", llm: null, decider: "" },
    });

    expect(next.keys.secrets).toEqual({ kaneo: "new", decider: "da" });
    expect(kaneoChanged(current, next)).toBe(true);
    // The connections in use stay as they were until the new ones are on disk.
    expect(current.keys.secrets.llm).toBe("la");
  });

  test("asks for the kaneo key again when the address moves to another server", () => {
    const moved = { ...keep, kaneoUrl: "https://b.example.com" };

    expect(() => updateConnections(current, moved)).toThrow("Enter the API key");
    expect(
      updateConnections(current, { ...moved, keys: { ...keep.keys, kaneo: "kb" } }).keys.secrets
        .kaneo,
    ).toBe("kb");
  });

  test("does not send the decision model's key to another server", () => {
    const next = updateConnections(current, {
      ...keep,
      deciderUrl: "http://192.168.1.20:18301/v1/systemone",
    });

    expect(next.keys.secrets.decider).toBeUndefined();
  });

  test("forgets the kaneo key with the address", () => {
    const next = updateConnections(current, { ...keep, kaneoUrl: "", kaneoProjectId: "" });

    expect(next.coach.kaneo).toBeUndefined();
    expect(next.keys.secrets.kaneo).toBeUndefined();
  });

  test("replaces a key that could not be read", () => {
    const unreadable = { kaneo: { encrypted: true, value: "eA==" } };
    const locked = { ...current, keys: { secrets: {}, unreadable } };

    expect(updateConnections(locked, keep).keys.unreadable).toEqual(unreadable);
    expect(updateConnections(locked, { ...keep, keys: { ...keep.keys, kaneo: "k" } }).keys).toEqual(
      { secrets: { kaneo: "k" }, unreadable: {} },
    );
  });
});
