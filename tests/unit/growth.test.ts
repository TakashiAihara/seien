import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createActivityLog } from "../../src/main/activity-log";
import { createGrowth } from "../../src/main/growth";
import { createMaterial, type ReactionEntry } from "../../src/main/material";
import { createJournal } from "../../src/main/journal";
import { createMemory, notesIn } from "../../src/main/memory";
import { reviewPrompt, reviewTools, wasSaid } from "../../src/main/review";
import { createWays } from "../../src/main/ways";

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

const start = Date.parse("2027-01-04T09:00:00Z");
const minute = 60_000;
const at = (minutes: number) => new Date(start + minutes * minute);
const file = () => join(mkdtempSync(join(tmpdir(), "seien-material-")), "material.json");
const reaction = (answer: ReactionEntry["answer"], minutes = 0): ReactionEntry => ({
  at: at(minutes).toISOString(),
  asked: "task",
  answer,
  minutesUntilAnswer: 1,
});
const talk = (user: string, minutes = 0) => ({ at: at(minutes).toISOString(), user, avatar: "ok" });

describe("when to review", () => {
  test("once a talk has rested for ten minutes, and at most once an hour", () => {
    const material = createMaterial(file());
    expect(material.due(at(0))).toBe(false);
    material.heard(talk("hello"));
    expect(material.due(at(9))).toBe(false);
    expect(material.due(at(10))).toBe(true);
    material.reviewed(material.current(), true, at(10));
    material.heard(talk("again", 11));
    expect(material.due(at(30))).toBe(false);
    expect(material.due(at(70))).toBe(true);
  });

  test("after ten answers, which stay for the patterns to show", () => {
    const material = createMaterial(file());
    Array.from({ length: 9 }, () => material.reacted(reaction("later")));
    expect(material.due(at(60))).toBe(false);
    material.reacted(reaction("later"));
    expect(material.due(at(60))).toBe(true);
    material.reviewed(material.current(), true, at(60));
    expect(material.current()).toMatchObject({ newReactions: 0 });
    expect(material.current().reactions).toHaveLength(10);
  });

  test("less and less often while it fails, without losing anything", () => {
    const place = file();
    const material = createMaterial(place);
    material.heard(talk("hello"));
    material.reviewed(material.current(), false, at(10));
    expect(material.due(at(71))).toBe(false);
    expect(material.due(at(130))).toBe(true);
    expect(createMaterial(place).current().talks).toEqual([talk("hello")]);
  });

  test("keeps what was said during the review for the next one", () => {
    const material = createMaterial(file());
    material.heard(talk("one"));
    const seen = material.current();
    material.heard(talk("two", 1));
    material.reviewed(seen, true, at(2));
    expect(material.current().talks).toEqual([talk("two", 1)]);
  });
});

describe("what a review may write", () => {
  const material = {
    talks: [talk("実は毎週 火曜は在宅なんだ。もっと短く話して")],
    reactions: [
      ...Array.from({ length: 5 }, () => reaction("later")),
      reaction("done"),
      reaction("smaller"),
    ],
    newReactions: 7,
    takenOut: ["猫が好き。"],
  };
  const tools = (user = "", self = "") => {
    const { toolbox, changes } = reviewTools({ user, self, days: "" }, material);
    return { use: async (name: string, input: object) => await toolbox.use(name, input), changes };
  };

  test("takes only the user's own words as a quote", () => {
    expect(wasSaid("毎週火曜は在宅", material)).toBe(true);
    expect(wasSaid("ok", material)).toBe(false);
    expect(wasSaid("火曜", material)).toBe(false);
  });

  test("writes a note with evidence, and keeps the evidence with it", async () => {
    const { use, changes } = tools();
    const note = { about: "user", note: "火曜は在宅で働く。", quote: "毎週 火曜は在宅" };
    expect(await use("learn", note)).toEqual({ text: "Noted.", failed: false });
    expect(await use("learn", { ...note, note: "x", quote: "水曜は在宅" })).toMatchObject({
      failed: true,
    });
    expect(await use("learn", { about: "user", note: "x" })).toMatchObject({ failed: true });
    expect(changes()).toEqual([
      { about: "user", add: ["火曜は在宅で働く。"], remove: [], why: "毎週 火曜は在宅" },
    ]);
  });

  test("sees a pattern only in enough answers that point the same way", async () => {
    const { use, changes } = tools();
    const note = { about: "self", note: "Mornings do not work." };
    const later = ["a1", "a2", "a3", "a4", "a5"];
    expect(await use("learn", { ...note, answers: later.slice(1) })).toMatchObject({
      failed: true,
    });
    expect(await use("learn", { ...note, answers: ["a1", "a1", "a2", "a3", "a4"] })).toMatchObject({
      failed: true,
    });
    expect(await use("learn", { ...note, answers: [...later, "a6"] })).toMatchObject({
      failed: true,
    });
    expect(await use("learn", { ...note, answers: [...later, "a99"] })).toMatchObject({
      failed: true,
    });
    expect(await use("learn", { ...note, about: "user", answers: later })).toMatchObject({
      failed: true,
    });
    expect(await use("learn", { ...note, answers: [...later, "a7"] })).toMatchObject({
      failed: false,
    });
    expect(changes()[0]!.why).toBe("6 answers: later, smaller");
  });

  describe("about single days", () => {
    const told = {
      at: talk("").at,
      user: "発表で頭が真っ白になった。悔しい",
      diary: "2026-12-30",
      asked: "ほかにもありますか？",
    };
    const days = (file = "", takenOut: string[] = []) => {
      const { toolbox, changes } = reviewTools(
        { user: "", self: "", days: file },
        { ...material, talks: [...material.talks, told], takenOut },
        [],
        new Date("2027-01-01T12:00:00"),
      );
      return { use: async (input: object) => await toolbox.use("learn", input), changes };
    };
    const note = { about: "days", note: "発表がうまくいかず悔しかった。", quote: "悔しい" };
    const dated = "2026-12-30: 発表がうまくいかず悔しかった。";

    test("puts the day of the diary in front, whatever the model wrote", async () => {
      const { use, changes } = days();
      const wrong = { ...note, note: `2020-01-01: ${note.note}`, quote: "頭が真っ白" };
      expect(await use(wrong)).toMatchObject({ failed: false });
      expect(changes()).toEqual([{ about: "days", add: [dated], remove: [], why: "頭が真っ白" }]);
    });

    test("needs words said for the diary, and never what must not be kept", async () => {
      const { use } = days("", [dated]);
      expect(await use(note)).toMatchObject({ failed: true });
      expect(await use({ ...note, quote: "頭が真っ白" })).toMatchObject({ failed: true });
      expect(await use({ ...note, quote: "毎週 火曜は在宅" })).toMatchObject({ failed: true });
      expect(
        await use({ ...note, note: "死にたいと言っていた。", quote: "頭が真っ白" }),
      ).toMatchObject({ failed: true });
    });

    test("lets days that are long past make room", async () => {
      const old = Array.from(
        { length: 12 },
        (_, index) => `- 2026-0${(index % 9) + 1}-10: ${"あ".repeat(150)}${index}`,
      );
      const { use, changes } = days(`${old.join("\n")}\n- 2026-12-29: 最近のこと。\n`);
      expect(await use({ ...note, quote: "頭が真っ白" })).toMatchObject({ failed: false });
      expect(changes()[0]!.remove).toHaveLength(12);
    });

    test("shows the model which words were for the diary", () => {
      const prompt = reviewPrompt(
        { user: "", self: "", days: "" },
        { ...material, talks: [told] },
        at(0),
      );
      expect(JSON.parse(prompt).talks[0]).toMatchObject({
        diary: "2026-12-30",
        youAsked: "ほかにもありますか？",
      });
      expect(JSON.parse(prompt).talks[0].you).toBeUndefined();
    });
  });

  test("merges only into something shorter, and drops only with a quote", async () => {
    const { use, changes } = tools("- likes tea\n- likes coffee\n");
    const old = { about: "user", notes: ["likes tea", "likes coffee"] };
    expect(await use("merge", { ...old, into: "likes tea and also likes coffee" })).toMatchObject({
      failed: true,
    });
    expect(await use("merge", { ...old, into: "likes tea, coffee" })).toMatchObject({
      failed: false,
    });
    expect(await use("drop", { about: "user", note: "likes tea, coffee" })).toMatchObject({
      failed: true,
    });
    expect(changes()).toHaveLength(1);
  });

  test("does not bring back what the user took out", async () => {
    const { use } = tools();
    const note = { about: "user", note: "猫が好き。", quote: "もっと短く話して" };
    expect(await use("learn", note)).toMatchObject({ failed: true });
  });

  test("tells the model where an answer was left out", () => {
    const { avatar: _avatar, ...unseen } = talk("what is on my screen?");
    const prompt = reviewPrompt(
      { user: "", self: "", days: "" },
      { ...material, talks: [unseen] },
      at(0),
    );
    expect(prompt).toContain("left out");
  });
});

describe("a review", () => {
  let server: ReturnType<typeof Bun.serve>;
  let answers: { name: string; input: object }[][];
  let sent: { system: string; tools: { name: string }[] }[];

  beforeEach(() => {
    sent = [];
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        sent.push((await request.json()) as (typeof sent)[number]);
        const calls = answers.shift();

        return calls
          ? Response.json({
              id: "m",
              type: "message",
              role: "assistant",
              model: "m",
              content: calls.map((call, i) => ({ type: "tool_use", id: `c${i}`, ...call })),
              stop_reason: "tool_use",
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            })
          : new Response("no", { status: 400 });
      },
    });
  });

  afterEach(() => server.stop(true));

  function setup(remembers = () => true) {
    const directory = mkdtempSync(join(tmpdir(), "seien-memory-"));
    const journal = createJournal(join(directory, "journal.jsonl"));
    const memory = createMemory(directory, { journal });
    const ways = createWays({
      directory: join(directory, "ways"),
      recordsFile: join(directory, "ways.json"),
      journal,
    });
    const material = createMaterial(file());
    const logged: { type: string }[] = [];
    material.heard(talk("I work from home on Tuesdays"));
    const growth = createGrowth({
      memory,
      material,
      ways,
      model: () => ({
        url: String(server.url).replace(/\/$/, ""),
        model: "m",
        instructions: "Be a pirate",
      }),
      remembers,
      log: createActivityLog({
        sink: (line) => logged.push(JSON.parse(line)),
        secrets: () => [],
      }),
      now: () => at(20),
    });

    return { memory, material, ways, growth, logged };
  }

  const learn = {
    name: "learn",
    input: {
      about: "user",
      note: "Works from home on Tuesdays.",
      quote: "work from home on Tuesdays",
    },
  };

  test("writes down what the model learned, and starts afresh", async () => {
    answers = [[learn], [{ name: "finish", input: {} }]];
    const { memory, material, growth, logged } = setup();
    expect(await growth.reviewNow()).toBe("seien went over it and made 1 change.");
    expect(notesIn(memory.texts().user)).toEqual(["Works from home on Tuesdays."]);
    expect(material.current().talks).toEqual([]);
    expect(logged.map(({ type }) => type)).toEqual([
      "memory-review",
      "exchange",
      "exchange",
      "memory-changed",
    ]);
    expect(sent[0]!.system).not.toContain("pirate");
    expect(sent[0]!.tools.map(({ name }) => name)).toEqual([
      "learn",
      "merge",
      "drop",
      "read_way",
      "write_way",
      "finish",
    ]);
    expect(await growth.reviewNow()).toContain("Nothing new");
  });

  test("keeps everything for the next time when the model fails", async () => {
    answers = [];
    const { memory, material, growth } = setup();
    expect(await growth.reviewNow()).toContain("did not work");
    expect(memory.texts().user).toBe("");
    expect(material.current().talks).toHaveLength(1);
  });

  test("writes nothing when the user turned the memory off meanwhile", async () => {
    let on = true;
    answers = [[learn], [{ name: "finish", input: {} }]];
    const { memory, growth } = setup(() => on);
    const review = growth.reviewNow();
    on = false;
    await review;
    expect(memory.texts().user).toBe("");
    expect(await growth.reviewNow()).toContain("turned off");
  });
});
