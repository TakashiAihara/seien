import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { basename } from "node:path";
import { PassThrough } from "node:stream";
import { createForegroundReader, foregroundOf, startPowerShell } from "../../src/main/foreground";

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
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

test("names each program in a call once", () => {
  const calls = [
    { app: "MSTeams_8wekyb3d8bbwe", ended: true },
    { app: "zoom", ended: false },
    { app: "MSTeams_8wekyb3d8bbwe", ended: false },
    { app: 5, ended: false },
    null,
  ];
  expect(foregroundOf(JSON.stringify({ app: "Editor", state: 5, calls }))!.calls).toEqual([
    { app: "MSTeams", ended: false },
    { app: "zoom", ended: false },
  ]);
  expect(foregroundOf('{"app":"Editor","state":5,"calls":[]}')).not.toHaveProperty("calls");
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

test("waits longer for the first answer, for which Windows has to prepare", async () => {
  jest.useFakeTimers();
  const stdout = new PassThrough();
  let killed = false;
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout,
    kill: () => (killed = true),
  }) as unknown as ChildProcess;
  const reader = createForegroundReader(() => child);

  const first = reader.read();
  jest.advanceTimersByTime(50_000);
  expect(killed).toBe(false);
  stdout.write('{"app":"Editor","state":5}\n');
  expect(await first).toEqual({ app: "Editor", fullScreen: false });

  const second = reader.read();
  jest.advanceTimersByTime(21_000);
  expect(await second).toBeUndefined();
  expect(killed).toBe(true);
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
  90_000,
);

test.if(process.platform === "win32")(
  "finds the programs in a call where Windows writes them down",
  async () => {
    // The same shape as the real list, in a place of its own.
    const root = `Software\\seien-test-${process.pid}`;
    const fileTime = (minutesAgo: number) =>
      String((BigInt(Date.now() - minutesAgo * 60_000) + 11_644_473_600_000n) * 10_000n);
    const use = (place: string, start: string, stop: string) => {
      for (const [name, value] of [
        ["LastUsedTimeStart", start],
        ["LastUsedTimeStop", stop],
      ] as const) {
        const args = ["/v", name, "/t", "REG_QWORD", "/d", value, "/f"];
        execFileSync("reg", ["add", `HKCU\\${root}\\${place}`, ...args], { stdio: "ignore" });
      }
    };
    const own = basename(process.execPath);
    use(`microphone\\NonPackaged\\C:#x#${own}`, fileTime(10), "0");
    use("microphone\\NonPackaged\\C:#x#crashed-long-ago.exe", fileTime(900), "0");
    use("microphone\\NonPackaged\\C:#x#short.exe", fileTime(2), fileTime(1));
    use("microphone\\NonPackaged\\C:#x#yesterday.exe", fileTime(1500), fileTime(1440));
    use("webcam\\MSTeams_8wekyb3d8bbwe", fileTime(30), fileTime(2));
    const reader = createForegroundReader(() => startPowerShell(root));

    try {
      const calls = (await reader.read())!.calls!;
      expect(calls.toSorted((a, b) => a.app.localeCompare(b.app))).toEqual(
        [
          { app: own.replace(/\.exe$/, ""), ended: false },
          { app: "MSTeams", ended: true },
        ].toSorted((a, b) => a.app.localeCompare(b.app)),
      );
    } finally {
      reader.stop();
      execFileSync("reg", ["delete", `HKCU\\${root}`, "/f"], { stdio: "ignore" });
    }
  },
  40_000,
);
