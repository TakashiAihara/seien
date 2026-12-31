import { expect, test } from "bun:test";
import { awayAfterSeconds, createPresence } from "../../src/main/presence";

test("tells how long the user has been there, from start and from each return", () => {
  let now = 0;
  const input = { idleSeconds: 0, locked: false };
  const presence = createPresence(
    () => input,
    () => now,
  );

  now = 10 * 60_000;
  expect(presence()).toEqual({ away: false, idleSeconds: 0, presentMinutes: 10 });

  input.idleSeconds = awayAfterSeconds;
  expect(presence()).toMatchObject({ away: true, presentMinutes: 0 });

  now = 60 * 60_000;
  input.idleSeconds = 1;
  expect(presence()).toMatchObject({ away: false, presentMinutes: 0 });

  now = 63 * 60_000;
  expect(presence().presentMinutes).toBe(3);

  input.locked = true;
  expect(presence().away).toBe(true);
});
