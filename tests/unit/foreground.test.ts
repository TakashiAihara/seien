import { beforeEach, expect, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import { createForegroundReader, foregroundOf } from "../../src/main/foreground";

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

/** A process that answers each line it gets with what this code writes. */
const answering = (code: string) => () =>
  spawn(process.execPath, ["-e", code], { stdio: ["pipe", "pipe", "ignore"] });

test("understands what Windows answers", () => {
  expect(foregroundOf('{"app":"Editor","state":5}')).toEqual({ app: "Editor", fullScreen: false });
  expect(foregroundOf('{"app":null,"state":2}')).toEqual({ app: null, fullScreen: true });
  expect(foregroundOf('{"state":3}')).toEqual({ app: null, fullScreen: true });
  expect(foregroundOf('{"app":" ","state":1}')).toEqual({ app: null, fullScreen: false });
  expect(foregroundOf("oops")).toBeUndefined();
});

test("asks one process again and again", async () => {
  let starts = 0;
  const start = answering(
    `let n = 0; for await (const line of console) console.log(JSON.stringify({ app: "a" + ++n, state: 5 }));`,
  );
  const reader = createForegroundReader(() => {
    starts += 1;
    return start();
  });

  expect(await reader.read()).toEqual({ app: "a1", fullScreen: false });
  expect(await reader.read()).toEqual({ app: "a2", fullScreen: false });
  expect(starts).toBe(1);
  reader.stop();
  expect(await reader.read()).toBeUndefined();
});

test("gives up after a few processes that end without an answer", async () => {
  let starts = 0;
  const start = answering("process.exit(1)");
  const reader = createForegroundReader(() => {
    starts += 1;
    return start();
  });

  for (let i = 0; i < 6; i += 1) {
    expect(await reader.read()).toBeUndefined();
  }

  expect(starts).toBe(3);
});

test("knows nothing on another system", async () => {
  expect(await createForegroundReader(() => undefined).read()).toBeUndefined();
});

test.if(process.platform === "win32")(
  "gets an answer from Windows",
  async () => {
    const reader = createForegroundReader();
    const foreground = await reader.read();
    expect(foreground).toBeDefined();
    expect(foreground!.app === null || foreground!.app.length > 0).toBe(true);
    expect(await reader.read()).toBeDefined();
    reader.stop();
  },
  40_000,
);
