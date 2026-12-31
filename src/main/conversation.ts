/** One thing said, in the shape the Messages API takes. */
export type Said = { role: "user" | "assistant"; content: string };

export type Conversation = {
  /** What was said so far, oldest first, starting with the user. */
  history(): Said[];
  add(user: string, avatar: string): void;
};

/**
 * What the user and the avatar said to each other since the app started. Only the last
 * `maxExchanges` are kept, so that a long day of talking does not make every reply slower.
 */
export function createConversation(maxExchanges = 10): Conversation {
  let said: Said[] = [];

  return {
    history: () => [...said],

    add(user, avatar) {
      said = [
        ...said,
        { role: "user" as const, content: user },
        { role: "assistant" as const, content: avatar },
      ].slice(-2 * maxExchanges);
    },
  };
}
