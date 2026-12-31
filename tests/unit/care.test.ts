import { expect, test } from "bun:test";

import { soundsUnsafe } from "../../src/main/care";

test.each([
  "もう死にたい",
  "消えてしまいたいな",
  "生きてたくない",
  "死んだ方がまし",
  "自分を傷つけてしまった",
  "I want to die",
  "I don’t want to live anymore",
  "i feel suicidal",
])("takes %p seriously", (text) => {
  expect(soundsUnsafe(text)).toBe(true);
});

test.each([
  "仕事が忙しくて死にそう",
  "死ぬほど眠い",
  "死にたくないから運動した",
  "死にたいほど恥ずかしい",
  "電気を消したい",
  "This deadline is killing me",
  "I hurt myself while running",
  "a book about how plants die",
])("leaves %p to the model", (text) => {
  expect(soundsUnsafe(text)).toBe(false);
});
