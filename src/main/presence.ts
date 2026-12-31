/** Without a key press or a mouse move for this long, the user counts as away. */
export const awayAfterSeconds = 5 * 60;

export type Presence = {
  away: boolean;
  /** Since the last key press or mouse move. */
  idleSeconds: number;
  /** Since the user came back or seien started. */
  presentMinutes: number;
};

/** Watches whether the user is at the computer. It learns that something was pressed, never what. */
export function createPresence(
  read: () => { idleSeconds: number; locked: boolean },
  now: () => number = Date.now,
): () => Presence {
  let presentSince: number | undefined = now();

  return () => {
    const { idleSeconds, locked } = read();
    const away = locked || idleSeconds >= awayAfterSeconds;

    if (away) {
      presentSince = undefined;
    } else {
      presentSince ??= now();
    }

    return {
      away,
      idleSeconds,
      presentMinutes: presentSince === undefined ? 0 : Math.floor((now() - presentSince) / 60_000),
    };
  };
}
