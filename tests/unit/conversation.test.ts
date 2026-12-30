import { expect, test } from "bun:test";
import { createConversation } from "../../src/main/conversation";

test("keeps the last exchanges and always starts with the user", () => {
  const conversation = createConversation(2);
  conversation.add("a", "A");
  conversation.add("b", "B");
  conversation.add("c", "C");

  expect(conversation.history()).toEqual([
    { role: "user", content: "b" },
    { role: "assistant", content: "B" },
    { role: "user", content: "c" },
    { role: "assistant", content: "C" },
  ]);
});
