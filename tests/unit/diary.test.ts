import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createDeeds,
  createDiary,
  type DiaryDraft,
  diaryDay,
  isClock,
  isPast,
  nextDayStart,
} from "../../src/main/diary";
import { changeDiary, readDiaryChange, speaksOf } from "../../src/main/diary-writer";

const at = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes);

describe("the diary's day", () => {
  test("lasts until five in the morning", () => {
    expect(diaryDay(at(31, 23, 59))).toBe("2026-12-31");
    expect(diaryDay(at(32, 4, 59))).toBe("2026-12-31");
    expect(diaryDay(at(32, 5))).toBe("2027-01-01");
    expect(nextDayStart(at(31, 21))).toEqual(at(32, 5));
    expect(nextDayStart(at(32, 1))).toEqual(at(32, 5));
    expect(nextDayStart(at(32, 5))).toEqual(at(33, 5));
  });

  test("reaches a time once, also after midnight", () => {
    expect(isPast("21:00", at(31, 20, 59))).toBe(false);
    expect(isPast("21:00", at(31, 21))).toBe(true);
    expect(isPast("21:00", at(32, 2))).toBe(true);
    expect(isPast("21:00", at(32, 6))).toBe(false);
    expect(isPast("00:30", at(31, 23))).toBe(false);
    expect(isPast("00:30", at(32, 0, 30))).toBe(true);
  });

  test("knows a time of day", () => {
    expect(["00:00", "23:59"].every(isClock)).toBe(true);
    expect(["24:00", "9:00", "21:60", "", 21, null].some(isClock)).toBe(false);
  });
});

test("the diary is written in the user's language, and each round of a day is kept", () => {
  const directory = mkdtempSync(join(tmpdir(), "seien-diary-"));
  const diary = createDiary({ directory: () => directory, locale: "ja" });
  const draft: DiaryDraft = {
    done: [{ text: "皿洗い" }],
    undone: [{ text: "請求書" }],
    words: [],
  };
  expect(diary.text("2026-12-31")).toBe("");
  diary.keep("2026-12-31", draft, at(31, 21));
  diary.keep("2026-12-31", { done: [{ text: "風呂" }], undone: [], words: [] }, at(31, 23, 5));
  expect(diary.text("2026-12-31")).toBe(`# 2026-12-31

## できたこと

- 皿洗い

## まだのこと、気になること

- 請求書

## 日記 23:05

### できたこと

- 風呂
`);
});

test("remembers how far each task got, for two days", () => {
  const file = join(mkdtempSync(join(tmpdir(), "seien-deeds-")), "deeds.json");
  let now = at(29, 12);
  const deeds = createDeeds(file, () => now);
  deeds.add("done", "Old");
  now = at(31, 12);
  deeds.add("start", "A");
  deeds.add("step", "A");
  deeds.add("start", "B");
  deeds.add("done", "B");
  const again = createDeeds(file, () => now);
  expect(again.on("2026-12-31")).toEqual([
    { kind: "done", title: "B" },
    { kind: "step", title: "A" },
  ]);
  expect(again.on("2026-12-29")).toEqual([]);
});

describe("what the model writes", () => {
  const open = [{ id: "own-1", title: "請求書を送る" }];

  test("counts only with the user's words, in whatever letter forms", () => {
    const change = readDiaryChange(
      {
        reply: " Nice. ",
        done: [
          { text: "ジムに行った", quote: "ｼﾞﾑ 行った", task: "own-9" },
          { text: "早起きした", quote: "早起き" },
        ],
        undone: [{ text: "請求書", quote: "請求書", task: "own-1" }],
        words: [{ text: "早く寝たい", quote: "早く寝たい", task: "own-1" }],
        list: [{ text: "牛乳を買う", quote: "牛乳も一覧に" }],
        remove: ["d1", 3],
      },
      "ジム行った。請求書はまだ。早く寝たい",
      open,
    );
    expect(change).toEqual({
      reply: "Nice.",
      stay: false,
      worried: false,
      done: [{ text: "ジムに行った" }],
      undone: [{ text: "請求書", task: "own-1" }],
      words: [{ text: "早く寝たい" }],
      list: [],
      remove: ["d1"],
      invented: true,
    });
    expect(readDiaryChange({ done: [] }, "x", open)).toBeUndefined();
    expect(readDiaryChange(null, "x", open)).toBeUndefined();
  });

  test("is about a task only when the words fit that one alone", () => {
    const tasks = [
      { id: "tax", title: "確定申告の準備" },
      { id: "shelf", title: "本棚を片付ける" },
      { id: "bank", title: "Call the bank" },
      { id: "run", title: "Running shoes" },
      { id: "sleep", title: "早く寝る" },
    ];
    const about = (words: string) =>
      tasks.filter(({ id }) => speaksOf(words, id, tasks)).map(({ id }) => id);
    expect(about("確定申告がまだ")).toEqual(["tax"]);
    expect(about("本棚はまた今度")).toEqual(["shelf"]);
    expect(about("the bank was closed")).toEqual(["bank"]);
    expect(about("the garden")).toEqual([]);
    expect(speaksOf("買い物した", "buy", [{ id: "buy", title: "買い物" }])).toBe(true);
    expect(speaksOf("I was going home", "go", [{ id: "go", title: "Go" }])).toBe(false);
    expect(speaksOf("Go", "go", [{ id: "go", title: "Go" }])).toBe(true);
    expect(about("もう少し睡眠をとりたい")).toEqual([]);
    expect(about("片付けるのは苦手")).toEqual(["shelf"]);
    // Two tasks fit as well as each other, so it is not clear which one was meant.
    const more = [...tasks, { id: "send", title: "確定申告の提出" }];
    expect(more.filter(({ id }) => speaksOf("確定申告がまだ", id, more))).toEqual([]);
    expect(speaksOf("確定申告の提出がまだ", "send", more)).toBe(true);
  });

  test("changes the diary by the ids of its lines, and adds nothing twice", () => {
    const draft: DiaryDraft = {
      done: [{ text: "A" }, { text: "B" }],
      undone: [{ text: "C" }, { text: "D" }],
      words: [{ text: "W" }],
    };
    const change = readDiaryChange(
      {
        reply: "",
        remove: ["d1", "u2", "w1"],
        done: [
          { text: "b", quote: "x" },
          { text: "D", quote: "x" },
        ],
      },
      "x",
      open,
    )!;
    expect(changeDiary(draft, change)).toEqual({
      done: [{ text: "B" }, { text: "D" }],
      undone: [{ text: "C" }],
      words: [],
    });
  });
});
