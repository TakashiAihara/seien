import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, type Page, expect, test } from "@playwright/test";
import { makeVrm } from "../fixtures/make-vrm";
import { launch, quit } from "./app";

type IgnoreCall = { ignore: boolean; forward: boolean };

const onAvatar = { ignore: false, forward: false };
const offAvatar = { ignore: true, forward: true };

// Framed with room above the head for raised arms and in front of the feet for a step, the body
// covers about x 57 to 224, y 163 to 688 and the flag about x 270 to 339, y 196 to 262. The points away from the avatar are where a hit
// test flipped vertically or horizontally would find the flag or the body. Neighbouring probes
// expect different answers, because the check only sees the app's most recent decision.
const probes = [
  [140, 428, onAvatar],
  [5, 5, offAvatar],
  [311, 224, onAvatar],
  [5, 5, offAvatar],
  [311, 212, onAvatar],
  [311, 633, offAvatar],
  [140, 428, onAvatar],
  [311, 428, offAvatar],
] as const;

// The avatar would read the cursor by itself to look at it, and the tests of a drag count the reads.
function seed(userData: string, settings: object): string {
  const file = join(userData, "settings.json");
  mkdirSync(userData, { recursive: true });
  writeFileSync(file, JSON.stringify({ lively: false, idleAmount: "off", ...settings }));

  return file;
}

function writeAvatar(path: string): string {
  writeFileSync(path, makeVrm({ textured: true }));

  return path;
}

// Records what the app asks of the window instead of letting it through, so the test sees the
// decision the app made rather than what a given window system does with it.
async function recordIgnoreCalls(
  app: ElectronApplication,
): Promise<() => Promise<IgnoreCall | undefined>> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) throw new Error("no window");
    const calls: IgnoreCall[] = [];
    (globalThis as unknown as { ignoreCalls: IgnoreCall[] }).ignoreCalls = calls;
    win.setIgnoreMouseEvents = (ignore, options) => {
      calls.push({ ignore, forward: options?.forward === true });
    };
  });

  return () =>
    app.evaluate(() => (globalThis as unknown as { ignoreCalls: IgnoreCall[] }).ignoreCalls.at(-1));
}

// The app follows the real cursor while dragging, and Playwright's mouse does not move it.
async function putCursorAt(app: ElectronApplication, x: number, y: number): Promise<void> {
  await app.evaluate(
    ({ screen }, point) => {
      const reads = globalThis as unknown as { cursorReads: number };
      reads.cursorReads = 0;
      screen.getCursorScreenPoint = () => {
        reads.cursorReads += 1;

        return point;
      };
    },
    { x, y },
  );
}

// The page's request to start a drag reaches the main process on its own schedule. Moving the
// cursor before the app has read where the drag started would make the drag look like no travel.
async function dragStarted(app: ElectronApplication): Promise<void> {
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { cursorReads: number }).cursorReads))
    .toBeGreaterThan(0);
}

// Long enough for the page to have drawn and hit-tested with the latest pointer position, and for
// the window system to have applied a move.
async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }),
  );
}

function windowPosition(app: ElectronApplication): Promise<number[] | undefined> {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getPosition());
}

// No hint is shown while an avatar loads, so a hidden hint does not mean it is on screen yet.
// Taking the mouse over the body does. The pointer is nudged on every attempt because a move
// sent before the page has started listening is lost, and a still pointer is not looked at again.
async function avatarTakesMouse(
  page: Page,
  lastIgnoreCall: () => Promise<IgnoreCall | undefined>,
): Promise<void> {
  let nudge = 0;

  await expect(async () => {
    nudge = 1 - nudge;
    await page.mouse.move(140 + nudge, 300);
    expect(await lastIgnoreCall()).toEqual(onAvatar);
  }, "the avatar is shown").toPass({ timeout: 20_000 });
  await page.mouse.move(140, 300);
}

async function shownAvatar(
  userData: string,
  extraArgs: string[] = [],
): Promise<{
  app: ElectronApplication;
  page: Page;
  lastIgnoreCall: () => Promise<IgnoreCall | undefined>;
}> {
  const app = await launch(userData, extraArgs);

  try {
    const page = await app.firstWindow();
    const lastIgnoreCall = await recordIgnoreCalls(app);
    await avatarTakesMouse(page, lastIgnoreCall);
    await expect(page.locator("#hint")).toBeHidden();
    await expect(page.locator("#hint")).toHaveText("");

    return { app, page, lastIgnoreCall };
  } catch (error) {
    await quit(app);
    throw error;
  }
}

test("asks for a .vrm when no avatar is chosen", async ({}, testInfo) => {
  const app = await launch(testInfo.outputPath("user-data"));

  try {
    const page = await app.firstWindow();

    await expect(page.locator("#hint")).toBeVisible();
    await expect(page.locator("#hint")).toHaveText("Choose an avatar (.vrm) from the tray menu.");
  } finally {
    await quit(app);
  }
});

for (const [name, prepare] of [
  ["is not a VRM", (path: string) => writeFileSync(path, "this is not a vrm")],
  [
    "is a 3D model without VRM data",
    (path: string) => writeFileSync(path, makeVrm({ textured: false, format: "gltf" })),
  ],
  ["no longer exists", () => {}],
] as const) {
  test(`says the avatar could not be loaded when the chosen file ${name}`, async ({}, testInfo) => {
    const userData = testInfo.outputPath("user-data");
    const avatarPath = testInfo.outputPath("broken.vrm");
    prepare(avatarPath);
    seed(userData, { avatarPath });

    const app = await launch(userData);

    try {
      const page = await app.firstWindow();

      await expect(page.locator("#hint")).toBeVisible();
      await expect(page.locator("#hint")).toHaveText(
        "The avatar could not be loaded. Choose another .vrm from the tray menu.",
      );
    } finally {
      await quit(app);
    }
  });
}

for (const [name, extraArgs] of [
  ["at 100% display scale", []],
  ["at 150% display scale", ["--force-device-scale-factor=1.5"]],
] as const) {
  test(`shows the chosen avatar and takes the mouse only on it ${name}`, async ({}, testInfo) => {
    const userData = testInfo.outputPath("user-data");
    seed(userData, { avatarPath: writeAvatar(testInfo.outputPath("box.vrm")) });
    const { app, page, lastIgnoreCall } = await shownAvatar(userData, [...extraArgs]);

    try {
      // The system may shorten a window that is taller than the screen, as Windows does on a small
      // screen at 150%. The avatar is framed by height around the middle of the width, so the
      // points shrink with the window.
      const [width, height] = await page.evaluate(() => [innerWidth, innerHeight] as const);
      const scale = height / 720;

      for (const [probeX, probeY, expected] of probes) {
        const x = Math.round(width / 2 + (probeX - 200) * scale);
        const y = Math.round(probeY * scale);
        await page.mouse.move(x, y);
        await expect
          .poll(lastIgnoreCall, `pointer at ${x}, ${y} in a window of ${width}x${height}`)
          .toEqual(expected);
      }
    } finally {
      await quit(app);
    }
  });
}

test("loads a textured avatar without tripping the content security policy", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, { avatarPath: writeAvatar(testInfo.outputPath("box.vrm")) });

  const app = await launch(userData);
  const errors: string[] = [];
  // Attached before the window exists, so nothing logged while loading is missed.
  app.context().on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  app.context().on("weberror", (error) => errors.push(String(error.error())));

  try {
    const page = await app.firstWindow();
    const lastIgnoreCall = await recordIgnoreCalls(app);
    await avatarTakesMouse(page, lastIgnoreCall);

    expect(errors).toEqual([]);
  } finally {
    await quit(app);
  }
});

test("stops taking the mouse when the pointer leaves the window from the avatar", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, { avatarPath: writeAvatar(testInfo.outputPath("box.vrm")) });
  const { app, page, lastIgnoreCall } = await shownAvatar(userData);

  try {
    await page.mouse.move(140, 300);
    await expect.poll(lastIgnoreCall).toEqual(onAvatar);

    await page.dispatchEvent("#avatar", "pointerleave");
    await expect.poll(lastIgnoreCall).toEqual(offAvatar);
  } finally {
    await quit(app);
  }
});

test("follows the cursor when dragged by the avatar and saves where it was dropped", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  const avatarPath = writeAvatar(testInfo.outputPath("box.vrm"));
  const settingsFile = seed(userData, { window: { x: 137, y: 211 }, avatarPath });
  const { app, page, lastIgnoreCall } = await shownAvatar(userData);

  try {
    await putCursorAt(app, 1000, 1000);
    await page.mouse.move(140, 300);
    await expect.poll(lastIgnoreCall).toEqual(onAvatar);
    await page.mouse.down();
    await dragStarted(app);

    await putCursorAt(app, 1030, 1020);
    await page.mouse.move(141, 301);
    await expect.poll(() => windowPosition(app)).toEqual([167, 231]);

    // More mouse moves with the cursor in the same place must not push the window further.
    await page.mouse.move(150, 310, { steps: 5 });
    // While dragging, the pointer may get ahead of the avatar; the window must keep the mouse.
    await page.mouse.move(5, 5);
    await putCursorAt(app, 1010, 1040);
    await page.mouse.move(6, 6);
    await expect.poll(() => windowPosition(app)).toEqual([147, 251]);
    await settled(page);
    expect(await lastIgnoreCall()).toEqual(onAvatar);

    await page.mouse.up();
    await expect
      .poll(() => JSON.parse(readFileSync(settingsFile, "utf8")))
      .toEqual({ window: { x: 147, y: 251 }, avatarPath, lively: false, idleAmount: "off" });
    await expect.poll(lastIgnoreCall, "the pointer was left off the avatar").toEqual(offAvatar);

    await putCursorAt(app, 1500, 1500);
    await page.mouse.move(140, 300);
    await expect.poll(lastIgnoreCall).toEqual(onAvatar);
    expect(await windowPosition(app)).toEqual([147, 251]);
  } finally {
    await quit(app);
  }
});

for (const [name, press] of [
  ["starts outside the avatar", { x: 5, y: 5, button: "left", ignoring: offAvatar }],
  ["uses the right mouse button", { x: 140, y: 300, button: "right", ignoring: onAvatar }],
] as const) {
  test(`does not move when the drag ${name}`, async ({}, testInfo) => {
    const userData = testInfo.outputPath("user-data");
    seed(userData, {
      window: { x: 137, y: 211 },
      avatarPath: writeAvatar(testInfo.outputPath("box.vrm")),
    });
    const { app, page, lastIgnoreCall } = await shownAvatar(userData);

    try {
      await putCursorAt(app, 1000, 1000);
      await page.mouse.move(140, 300);
      await expect.poll(lastIgnoreCall).toEqual(onAvatar);
      await page.mouse.move(press.x, press.y);
      await expect.poll(lastIgnoreCall).toEqual(press.ignoring);

      await page.mouse.down({ button: press.button });
      await putCursorAt(app, 1030, 1020);
      await page.mouse.move(press.x + 30, press.y + 20);
      await page.mouse.up({ button: press.button });

      // A real drag from the avatar afterwards shows the earlier moves were handled and ignored:
      // it starts from the untouched position.
      await putCursorAt(app, 2000, 2000);
      await page.mouse.move(140, 300);
      await expect.poll(lastIgnoreCall).toEqual(onAvatar);
      await page.mouse.down();
      await dragStarted(app);
      await putCursorAt(app, 2010, 2020);
      await page.mouse.move(141, 301);
      await expect.poll(() => windowPosition(app)).toEqual([147, 231]);
      await page.mouse.up();
    } finally {
      await quit(app);
    }
  });
}

test("keeps the chosen avatar when the app quits", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  const avatarPath = writeAvatar(testInfo.outputPath("box.vrm"));
  const settingsFile = seed(userData, { avatarPath });
  const { app } = await shownAvatar(userData);
  await quit(app);

  const saved = JSON.parse(readFileSync(settingsFile, "utf8"));
  expect(saved.avatarPath).toBe(avatarPath);
  expect(Number.isInteger(saved.window.x)).toBe(true);
  expect(Number.isInteger(saved.window.y)).toBe(true);
});

test("exposes only its own functions to the page and ignores malformed requests", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, {
    window: { x: 137, y: 211 },
    avatarPath: writeAvatar(testInfo.outputPath("box.vrm")),
  });
  const { app, page, lastIgnoreCall } = await shownAvatar(userData);
  const call = (name: string, ...args: unknown[]) =>
    page.evaluate(
      ([name, args]) => {
        const api = (
          globalThis as unknown as { seien: Record<string, (...args: unknown[]) => void> }
        ).seien;
        api[name]?.(...args);
      },
      [name, args] as const,
    );
  const ignoreCallCount = () =>
    app.evaluate(() => (globalThis as unknown as { ignoreCalls: unknown[] }).ignoreCalls.length);

  try {
    expect(
      await page.evaluate(() =>
        Object.keys((globalThis as unknown as { seien: object }).seien).sort(),
      ),
    ).toEqual([
      "dragEnd",
      "dragMove",
      "dragStart",
      "loadAvatar",
      "onAvatarChanged",
      "onDoze",
      "onGaze",
      "onLiveliness",
      "onPerform",
      "openMenu",
      "petted",
      "resizeBy",
      "setHit",
    ]);

    // Off the avatar, a truthy value that is not a boolean must not make the window interactive.
    // The well-formed request after them is the only one that may reach the window.
    await page.mouse.move(5, 5);
    await expect.poll(lastIgnoreCall).toEqual(offAvatar);
    const before = await ignoreCallCount();
    await call("setHit", "yes");
    await call("setHit", 1);
    await call("setHit", true);
    await expect.poll(lastIgnoreCall).toEqual(onAvatar);
    expect(await ignoreCallCount()).toBe(before + 1);

    // A move without a drag in progress.
    await putCursorAt(app, 1000, 1000);
    await call("dragMove");
    await call("dragStart");
    await dragStarted(app);
    await putCursorAt(app, 1010, 1020);
    await call("dragMove");
    await expect.poll(() => windowPosition(app)).toEqual([147, 231]);

    // A move after the drag has ended: the window must still be there when the next drag starts.
    await call("dragEnd");
    await putCursorAt(app, 1500, 1500);
    await call("dragMove");
    await settled(page);
    expect(await windowPosition(app)).toEqual([147, 231]);
    await call("dragStart");
    await dragStarted(app);
    await putCursorAt(app, 1510, 1520);
    await call("dragMove");
    await expect.poll(() => windowPosition(app)).toEqual([157, 251]);
  } finally {
    await quit(app);
  }
});

test("lets clicks through when the WebGL context is lost under the pointer", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, { avatarPath: writeAvatar(testInfo.outputPath("box.vrm")) });
  const { app, page, lastIgnoreCall } = await shownAvatar(userData);
  type LoseContext = { loseContext(): void; restoreContext(): void };

  try {
    // The extension has to be fetched while the context is alive; a lost context hands out none.
    await page.evaluate(() => {
      const canvas = document.getElementById("avatar") as HTMLCanvasElement;
      const extension = canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context");
      if (!extension) throw new Error("WEBGL_lose_context is not available");
      (globalThis as unknown as { loseContext: LoseContext }).loseContext = extension;
      extension.loseContext();
    });
    await expect.poll(lastIgnoreCall).toEqual(offAvatar);

    // Once the context is back the avatar is drawn again and must take the mouse again.
    await page.evaluate(() => {
      (globalThis as unknown as { loseContext: LoseContext }).loseContext.restoreContext();
    });
    await avatarTakesMouse(page, lastIgnoreCall);
  } finally {
    await quit(app);
  }
});

test("ends the drag and saves when the pointer capture is lost", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  const avatarPath = writeAvatar(testInfo.outputPath("box.vrm"));
  const settingsFile = seed(userData, { window: { x: 137, y: 211 }, avatarPath });
  const { app, page } = await shownAvatar(userData);

  try {
    await putCursorAt(app, 1000, 1000);
    await page.mouse.down();
    await dragStarted(app);
    await putCursorAt(app, 1030, 1020);
    await page.mouse.move(141, 301);
    await expect.poll(() => windowPosition(app)).toEqual([167, 231]);

    // What happens when another window takes the mouse away mid-drag: no pointerup arrives.
    // The browser reports the lost capture when it handles the next pointer event.
    await page.evaluate(() => {
      const canvas = document.getElementById("avatar") as HTMLCanvasElement;
      // 1 is the pointer id browsers give the mouse.
      canvas.releasePointerCapture(1);
    });
    await putCursorAt(app, 1500, 1500);
    await page.mouse.move(150, 310);

    await expect
      .poll(() => JSON.parse(readFileSync(settingsFile, "utf8")))
      .toEqual({ window: { x: 167, y: 231 }, avatarPath, lively: false, idleAmount: "off" });
    await settled(page);
    expect(await windowPosition(app)).toEqual([167, 231]);
  } finally {
    await quit(app);
  }
});

test("lets clicks through again after the page reloads under the pointer", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, { avatarPath: writeAvatar(testInfo.outputPath("box.vrm")) });
  const { app, page, lastIgnoreCall } = await shownAvatar(userData);

  try {
    await page.reload();
    await expect.poll(lastIgnoreCall, "the new page has not seen the pointer").toEqual(offAvatar);

    await avatarTakesMouse(page, lastIgnoreCall);
  } finally {
    await quit(app);
  }
});

// Records what the avatar asks the app for, instead of opening windows and native menus.
async function recordRequests(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ app }) => {
    const requests: string[] = [];
    (globalThis as unknown as { requests: string[] }).requests = requests;
    for (const name of ["seien:talk", "seien:open-menu"]) {
      app.removeAllListeners(name as "ready");
      (app as NodeJS.EventEmitter).on(name, () => requests.push(name));
    }
  });

  return () =>
    app.evaluate(() => (globalThis as unknown as { requests: string[] }).requests.slice());
}

test("tells a click on the avatar from a drag, and does not move for it", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, {
    window: { x: 137, y: 211 },
    avatarPath: writeAvatar(testInfo.outputPath("box.vrm")),
  });
  const { app, page } = await shownAvatar(userData);

  try {
    const requests = await recordRequests(app);

    // A drag comes first, so that a talk it wrongly asked for would show up before the click's.
    await putCursorAt(app, 1000, 1000);
    await page.mouse.down();
    await dragStarted(app);
    await putCursorAt(app, 1010, 1020);
    await page.mouse.move(141, 301);
    await expect.poll(() => windowPosition(app)).toEqual([147, 231]);
    await page.mouse.up();

    // A hand that trembles a little while it clicks.
    await putCursorAt(app, 500, 500);
    await page.mouse.move(140, 300);
    await settled(page);
    await page.mouse.down();
    await dragStarted(app);
    await putCursorAt(app, 502, 501);
    await page.mouse.move(142, 301);
    await page.mouse.up();
    await expect.poll(requests).toEqual(["seien:talk"]);
    expect(await windowPosition(app)).toEqual([147, 231]);
  } finally {
    await quit(app);
  }
});

test("notices the cursor near it and enjoys petting, unless it is told not to", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, {
    window: { x: 137, y: 211 },
    avatarPath: writeAvatar(testInfo.outputPath("box.vrm")),
    lively: true,
    idleAmount: "few",
  });
  const { app, page } = await shownAvatar(userData);

  try {
    await app.evaluate(({ BrowserWindow, powerMonitor }) => {
      const contents = BrowserWindow.getAllWindows()[0]!.webContents;
      const send = contents.send.bind(contents);
      const sent: unknown[][] = [];
      // Nobody presses a key on the computer that tests, and the avatar stays still for nobody.
      powerMonitor.getSystemIdleTime = () => 0;
      (globalThis as unknown as { sent: unknown[][] }).sent = sent;
      contents.send = (channel: string, ...args: unknown[]) => {
        sent.push([channel, ...args]);
        send(channel, ...args);
      };
    });
    const sent = () => app.evaluate(() => (globalThis as unknown as { sent: unknown[][] }).sent);
    await putCursorAt(app, 147, 221);
    await expect.poll(sent).toContainEqual(["seien:gaze", { x: 10, y: 10 }]);
    await putCursorAt(app, 5000, 5000);
    await expect.poll(sent).toContainEqual(["seien:gaze", null]);
    // The page that loads again has to be told again how much to move by itself.
    await page.reload();
    await expect.poll(sent).toContainEqual(["seien:liveliness", "few"]);

    const performed = async () => (await sent()).filter(([channel]) => channel === "seien:perform");
    // The head is the upper part of the box.
    const y = await page.evaluate(() => window.innerHeight * 0.3);

    async function pet(): Promise<void> {
      for (let stroke = 0; stroke < 7; stroke += 1) {
        await page.mouse.move(stroke % 2 === 0 ? 120 : 160, y, { steps: 4 });
        await settled(page);
      }
    }

    // With the button down it is a drag.
    await page.mouse.move(140, y);
    await settled(page);
    await page.mouse.down();
    await pet();
    await page.mouse.up();
    expect(await performed()).toEqual([]);
    await pet();
    await expect
      .poll(performed)
      .toEqual([["seien:perform", { emotion: "relaxed", gesture: "none" }]]);
  } finally {
    await quit(app);
  }
});

test("asks for the menu on a right click on the avatar only", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, { avatarPath: writeAvatar(testInfo.outputPath("box.vrm")) });
  const { app, page, lastIgnoreCall } = await shownAvatar(userData);

  try {
    const requests = await recordRequests(app);
    await page.mouse.move(5, 5);
    await expect.poll(lastIgnoreCall).toEqual(offAvatar);
    await page.mouse.click(5, 5, { button: "right" });
    expect(await requests()).toEqual([]);

    await page.mouse.move(140, 300);
    await expect.poll(lastIgnoreCall).toEqual(onAvatar);
    await page.mouse.click(140, 300, { button: "right" });
    await expect.poll(requests).toEqual(["seien:open-menu"]);
  } finally {
    await quit(app);
  }
});

test("resizes the avatar on its feet, from the menu and with the wheel, and keeps the size", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, {
    window: { x: 300, y: 20 },
    avatarPath: writeAvatar(testInfo.outputPath("box.vrm")),
  });
  const first = await shownAvatar(userData);
  const bounds = (app: ElectronApplication) =>
    app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().endsWith("/index.html"),
      );
      return win?.getBounds();
    });

  try {
    await first.app.evaluate(({ app }) => {
      (app as NodeJS.EventEmitter).emit("seien:resize-avatar", 50);
    });
    await expect.poll(() => bounds(first.app)).toEqual({ x: 400, y: 380, width: 200, height: 360 });

    // The avatar still fills the window, so its middle is a hit.
    await first.page.mouse.move(70, 150);
    await expect.poll(first.lastIgnoreCall).toEqual(onAvatar);
    await first.page.mouse.wheel(0, -100);
    await settled(first.page);
    expect((await bounds(first.app))?.width).toBe(200);
    await first.page.keyboard.down("Control");
    await first.page.mouse.wheel(0, -100);
    await first.page.keyboard.up("Control");
    await expect.poll(() => bounds(first.app)).toEqual({ x: 380, y: 308, width: 240, height: 432 });
  } finally {
    await quit(first.app);
  }

  const second = await launch(userData);

  try {
    await expect.poll(() => bounds(second)).toEqual({ x: 380, y: 308, width: 240, height: 432 });
  } finally {
    await quit(second);
  }
});
