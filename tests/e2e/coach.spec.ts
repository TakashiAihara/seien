import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type ElectronApplication, type Page, expect, test } from "@playwright/test";
import { makeVrm } from "../fixtures/make-vrm";
import { launch, quit } from "./app";
import { diaryDay } from "../../src/main/diary";
import { type Fake, fakeClaude, fakeDecider, fakeGoogle, fakeKaneo } from "./fakes";

const kaneoKey = "kaneo-test-key";
const claudeKey = "claude-test-key";
const deciderKey = "decider-test-key";

const tasks = [
  { id: "t-low", title: "本棚を片付ける", priority: "low" },
  { id: "t-urgent", title: "確定申告の書類を集める", priority: "urgent" },
  { id: "t-high", title: "歯医者を予約する", priority: "high" },
];

type Performed = { emotion: string; gesture?: string; motion?: object };

function seed(userData: string, coach: unknown): string {
  mkdirSync(userData, { recursive: true });
  const avatar = join(userData, "box.vrm");
  writeFileSync(avatar, makeVrm({ textured: true }));
  const file = join(userData, "settings.json");
  writeFileSync(file, JSON.stringify({ avatarPath: avatar, coach }));

  return file;
}

async function start(
  userData: string,
  env: Record<string, string> = {},
): Promise<{ app: ElectronApplication; performed: () => Promise<Performed[]> }> {
  // Japanese, so that the avatar speaks the way the app's users will hear it.
  const app = await launch(userData, ["--lang=ja"], {
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    ...env,
  });
  await app.firstWindow();

  // Records what the app asks the avatar to perform, as the page would receive it.
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) throw new Error("no window");
    const performed: unknown[] = [];
    (globalThis as unknown as { performed: unknown[] }).performed = performed;
    const send = win.webContents.send.bind(win.webContents);
    win.webContents.send = (channel: string, ...args: unknown[]) => {
      if (channel === "seien:perform") performed.push(args[0]);
      send(channel, ...args);
    };
  });

  return {
    app,
    performed: () =>
      app.evaluate(() => (globalThis as unknown as { performed: Performed[] }).performed),
  };
}

async function pageAt(app: ElectronApplication, name: string): Promise<Page> {
  await expect
    .poll(() => app.windows().some((w) => w.url().endsWith(`/${name}.html`)), { timeout: 15_000 })
    .toBe(true);

  const page = app.windows().find((w) => w.url().endsWith(`/${name}.html`))!;

  if (name === "bubble") {
    // Its text is there before the window is. A press in between can miss, because the window then
    // takes its size and springs up. Nobody presses what they cannot see yet.
    await expect.poll(() => isBubbleVisible(app), { timeout: 15_000 }).toBe(true);
    await expect
      .poll(() => page.evaluate(() => document.getElementById("bubble")!.getAnimations().length))
      .toBe(0);
  }

  return page;
}

async function openSettings(app: ElectronApplication): Promise<Page> {
  await app.evaluate(({ app }) => app.emit("seien:open-settings"));
  const page = await pageAt(app, "settings");
  await expect(page.locator('input[name="intervalMinutes"]')).not.toHaveValue("");

  return page;
}

async function askNow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app }) => app.emit("seien:ask-now"));
}

function isBubbleVisible(app: ElectronApplication): Promise<boolean> {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some(
      (w) => w.webContents.getURL().endsWith("/bubble.html") && w.isVisible(),
    ),
  );
}

type LogEntry = { episode?: string; type: string; [field: string]: unknown };

function readLog(userData: string): { text: string; entries: LogEntry[] } {
  const folder = join(userData, "activity");
  // The test may run across midnight, which starts a second file.
  const text = readdirSync(folder)
    .sort()
    .map((name) => readFileSync(join(folder, name), "utf8"))
    .join("");

  return {
    text,
    entries: text
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as LogEntry),
  };
}

let fakes: Fake[] = [];

test.afterEach(async () => {
  await Promise.all(fakes.map((fake) => fake.close()));
  fakes = [];
});

test("asks for the most urgent task in Claude's words and records it as done", async ({}, testInfo) => {
  const kaneo = await fakeKaneo({ apiKey: kaneoKey, tasks });
  const claude = await fakeClaude("書類集め、いまなら 10 分で終わります。いきましょう！");
  const motion = { arms: "open", head: "up", body: "lean-back", size: "big", speed: "normal" };
  const decider = await fakeDecider({ emotion: "surprised", ...motion });
  fakes = [kaneo, claude, decider];

  const userData = testInfo.outputPath("user-data");
  const settingsFile = seed(userData, {
    kaneo: { url: kaneo.url, projectId: "p1" },
    decider: { url: `${decider.url}/v1/systemone`, model: "jev-test" },
  });
  const { app, performed } = await start(userData, { ANTHROPIC_BASE_URL: claude.url });

  try {
    const settings = await openSettings(app);
    await settings.locator('input[name="kaneoKey"]').fill(kaneoKey);
    await settings.locator('input[name="llmKey"]').fill(claudeKey);
    await settings.locator('input[name="deciderKey"]').fill(deciderKey);
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");

    // Connecting kaneo starts the first ask.
    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toHaveText(
      "書類集め、いまなら 10 分で終わります。いきましょう！",
    );
    await expect.poll(() => isBubbleVisible(app)).toBe(true);
    await expect
      .poll(performed)
      .toEqual([{ emotion: "surprised", motion, stance: "any", quiet: false }]);

    const messages = claude.requests.filter((r) => r.path.startsWith("/v1/messages"));
    expect(messages).toHaveLength(1);
    expect(messages[0]!.headers.authorization).toBe(`Bearer ${claudeKey}`);
    const request = messages[0]!.body as { model: string; messages: { content: string }[] };
    expect(request.model).toBe("claude-opus-5-5");
    expect(JSON.parse(request.messages[0]!.content).task.title).toBe("確定申告の書類を集める");

    expect(decider.requests).toHaveLength(1);
    expect(decider.requests[0]!.headers.authorization).toBe(`Bearer ${deciderKey}`);
    const decision = decider.requests[0]!.body as {
      model: string;
      state: string;
      questions: object;
    };
    expect(decision.model).toBe("jev-test");
    expect(Object.keys(decision.questions).sort()).toEqual([
      "arms",
      "body",
      "emotion",
      "head",
      "size",
      "speed",
      "stance",
    ]);
    expect(JSON.parse(decision.state).event).toBe("ask");
    // Claude saw the task's description, so what it wrote is not passed on.
    expect(decision.state).not.toContain("10 分");

    await bubble.getByRole("button", { name: "やった" }).click();

    await expect
      .poll(() => kaneo.requests.filter((r) => r.method !== "GET").map((r) => [r.method, r.path]))
      .toEqual([
        ["PUT", "/api/task/status/t-urgent"],
        ["POST", "/api/comment/t-urgent"],
      ]);
    const put = kaneo.requests.find((r) => r.method === "PUT")!;
    expect(put.body).toEqual({ status: "done" });
    await expect(bubble.locator("#text")).toHaveText(
      "やりましたね！「確定申告の書類を集める」、おつかれさまでした。すごいです！",
    );
    await expect(bubble.getByRole("button")).toHaveCount(0);
    await expect.poll(async () => (await performed()).length).toBe(2);
    expect(JSON.parse((decider.requests[1]!.body as { state: string }).state).event).toBe("done");

    // The keys stay out of the settings file.
    const settingsText = readFileSync(settingsFile, "utf8");
    for (const key of [kaneoKey, claudeKey, deciderKey]) {
      expect(settingsText).not.toContain(key);
    }
    expect(existsSync(join(userData, "secrets.json"))).toBe(true);

    // The log tells the whole story of the question, and holds no key either.
    const log = readLog(userData);
    for (const key of [kaneoKey, claudeKey, deciderKey]) {
      expect(log.text).not.toContain(key);
    }
    expect(log.entries.slice(0, 2).map((entry) => entry.type)).toEqual([
      "started",
      "settings-saved",
    ]);
    const story = log.entries.slice(2);
    expect(new Set(story.map((entry) => entry.episode)).size).toBe(1);
    expect(
      story.map((entry) =>
        entry.type === "exchange" ? `${entry.service} ${entry.method}` : entry.type,
      ),
    ).toEqual([
      "ask",
      "kaneo GET",
      "picked",
      "claude POST",
      "said",
      "decision model POST",
      "performed",
      "answered",
      "kaneo GET",
      "kaneo PUT",
      "kaneo POST",
      "said",
      "decision model POST",
      "performed",
    ]);
    expect(story[3]).toMatchObject({
      request: { model: "claude-opus-5-5", messages: [{ role: "user" }] },
      status: 200,
      response: { content: [{ text: "書類集め、いまなら 10 分で終わります。いきましょう！" }] },
    });
    expect(story[5]).toMatchObject({
      request: { model: "jev-test" },
      response: { answers: { arms: { choice: "open" } } },
    });
  } finally {
    await quit(app);
  }
});

test("uses the fixed line and motion without keys for Claude and the decision model", async ({}, testInfo) => {
  const kaneo = await fakeKaneo({ apiKey: kaneoKey, tasks });
  const claude = await fakeClaude("never used");
  fakes = [kaneo, claude];

  const userData = testInfo.outputPath("user-data");
  seed(userData, { kaneo: { url: kaneo.url, projectId: "p1" } });
  const { app, performed } = await start(userData, { ANTHROPIC_BASE_URL: claude.url });

  try {
    const settings = await openSettings(app);
    await settings.locator('input[name="kaneoKey"]').fill(kaneoKey);
    await settings.locator('button[type="submit"]').click();

    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toHaveText(
      "「確定申告の書類を集める」、いまやってみませんか？あなたならできます！",
    );
    await expect
      .poll(performed)
      .toEqual([{ emotion: "happy", gesture: "wave", stance: "any", quiet: false }]);
    expect(claude.requests).toHaveLength(0);
  } finally {
    await quit(app);
  }
});

test("puts a task off when the user answers later, and asks for the next one", async ({}, testInfo) => {
  const kaneo = await fakeKaneo({ apiKey: kaneoKey, tasks });
  fakes = [kaneo];

  const userData = testInfo.outputPath("user-data");
  const settingsFile = seed(userData, { kaneo: { url: kaneo.url, projectId: "p1" } });
  const { app, performed } = await start(userData);

  try {
    const settings = await openSettings(app);
    await settings.locator('input[name="kaneoKey"]').fill(kaneoKey);
    await settings.locator('button[type="submit"]').click();

    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toContainText("確定申告の書類を集める");
    await bubble.getByRole("button", { name: "あとで" }).click();

    await expect(bubble.locator("#text")).toContainText("いつ声をかけましょう？");
    await bubble.getByRole("button", { name: "1 時間後" }).click();
    await expect(bubble.locator("#text")).toContainText("にまた声をかけますね。");
    await expect
      .poll(() => kaneo.requests.filter((r) => r.method === "POST").map((r) => r.path))
      .toEqual(["/api/comment/t-urgent"]);
    expect(kaneo.requests.some((r) => r.method === "PUT")).toBe(false);
    expect(
      (kaneo.requests.find((r) => r.method === "POST")!.body as { content: string }).content,
    ).toContain("あとで");
    await expect
      .poll(async () => (await performed()).at(-1))
      .toEqual({
        emotion: "relaxed",
        gesture: "nod",
        stance: "any",
        quiet: false,
      });

    const saved = JSON.parse(readFileSync(settingsFile, "utf8")) as {
      coach: { snoozes: Record<string, string>; promises: Record<string, string> };
    };
    expect(Object.keys(saved.coach.snoozes)).toEqual(["t-urgent"]);
    expect(saved.coach.promises).toEqual(saved.coach.snoozes);

    await askNow(app);
    await expect(bubble.locator("#text")).toContainText("歯医者を予約する");
  } finally {
    await quit(app);
  }
});

test("is quiet for the day when the user takes it off, and comes back when told", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const settingsFile = join(userData, "settings.json");
  const pausedUntil = () =>
    (JSON.parse(readFileSync(settingsFile, "utf8")) as { coach?: { pausedUntil?: string } }).coach
      ?.pausedUntil;
  const { app } = await start(userData);

  try {
    await app.evaluate(({ app }) => app.emit("seien:pause", "day"));
    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toContainText("今日はゆっくり休んでくださいね。");
    await expect.poll(() => new Date(pausedUntil() ?? 0).getHours()).toBe(5);

    const settings = await openSettings(app);
    await settings.locator('input[name="quietFrom"]').fill("20:00");
    await settings.locator('input[name="quietTo"]').fill("07:00");
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toContainText("within the quiet hours");
    await settings.locator('input[name="quietFrom"]').fill("23:00");
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");
    expect(pausedUntil()).toBeDefined();

    await app.evaluate(({ app }) => app.emit("seien:resume"));
    await expect(bubble.locator("#text")).toHaveText(
      "はい、戻りました！またよろしくお願いします。",
    );
    expect(pausedUntil()).toBeUndefined();
  } finally {
    await quit(app);
  }
});

test("lets the user pick the tasks for today", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const titles = ["確定申告の準備", "本棚を片付ける", "皿洗い", "歯医者を予約する"];
  writeFileSync(
    join(userData, "tasks.json"),
    JSON.stringify({
      tasks: titles.map((title, index) => ({
        id: `own-${index}`,
        title,
        dueDate: null,
        priority: "none",
      })),
    }),
  );
  const { app } = await start(userData);

  try {
    await app.evaluate(({ app }) => app.emit("seien:pick-today"));
    const bubble = await pageAt(app, "bubble");
    const line = bubble.locator("#text");
    const press = (name: string) => bubble.getByRole("button", { name, exact: true }).click();
    await expect(line).toHaveText("今日やるものを、3 つまで選んでください。");
    await press("皿洗い");
    await expect(line).toHaveText("今日は「皿洗い」ですね。ほかにもありますか？");
    await bubble.waitForTimeout(1_000);
    await bubble.screenshot({ path: testInfo.outputPath("pick.png") });
    await bubble.getByPlaceholder("ほかのこと").fill("本棚を片付ける");
    await press("送る");
    await expect(line).toContainText("「皿洗い」と「本棚を片付ける」");
    await press("これで始める");
    await expect(line).toContainText("「皿洗い」、いまやってみませんか？");
    await press("やった");
    await askNow(app);
    await expect(line).toContainText("「本棚を片付ける」、いまやってみませんか？");
    await press("やった");
    await expect(line).toContainText("今日選んだ分は、全部終わりました！");
    await press("今日はここまで");
    await expect(line).toContainText("はい、今日はここまで！");
    const saved = JSON.parse(readFileSync(join(userData, "settings.json"), "utf8"));
    expect(saved.coach.today).toMatchObject({ left: [], over: true });
  } finally {
    await quit(app);
  }
});

test("says it could not read the tasks when kaneo fails", async ({}, testInfo) => {
  const kaneo = await fakeKaneo({ apiKey: kaneoKey, tasks, failing: true });
  fakes = [kaneo];

  const userData = testInfo.outputPath("user-data");
  seed(userData, { kaneo: { url: kaneo.url, projectId: "p1" } });
  const { app, performed } = await start(userData);

  try {
    const settings = await openSettings(app);
    await settings.locator('input[name="kaneoKey"]').fill(kaneoKey);
    await settings.locator('button[type="submit"]').click();

    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toHaveText(
      "タスクを読めませんでした。設定と接続を確かめてください。",
    );
    await expect
      .poll(performed)
      .toEqual([{ emotion: "sad", gesture: "none", stance: "any", quiet: false }]);
    await bubble.getByRole("button", { name: "閉じる" }).click();
    await expect.poll(() => isBubbleVisible(app)).toBe(false);
  } finally {
    await quit(app);
  }
});

test("talks with the user without kaneo, and keeps the talk in the log", async ({}, testInfo) => {
  const claude = await fakeClaude("おつかれさま！今日はどんな一日でしたか？");
  fakes = [claude];
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const { app, performed } = await start(userData, { ANTHROPIC_BASE_URL: claude.url });

  try {
    const talk = () => app.evaluate(({ app }) => app.emit("seien:talk"));
    await talk();
    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toContainText("Claude の API キーを入れるか");
    await expect(bubble.locator("#talk")).toBeHidden();

    const settings = await openSettings(app);
    await settings.locator('input[name="llmKey"]').fill(claudeKey);
    await settings.locator('textarea[name="instructions"]').fill("関西弁で話して");
    await settings.locator('input[name="name"]').fill("まる");
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");
    await expect(settings.locator('textarea[name="instructions"]')).toHaveValue("関西弁で話して");
    await settings.close();

    await talk();
    await expect(bubble.locator("#text")).toHaveText("はい、どうしました？");
    await expect.poll(() => isBubbleVisible(app)).toBe(true);
    const field = bubble.getByPlaceholder("話しかける");
    await field.fill("ただいま");
    await bubble.screenshot({ path: testInfo.outputPath("listening.png"), omitBackground: true });
    await field.press("Enter");
    await expect(bubble.locator("#text")).toHaveText("おつかれさま！今日はどんな一日でしたか？");
    await expect(field).toHaveValue("");
    await expect
      .poll(performed)
      .toEqual([{ emotion: "happy", gesture: "nod", stance: "any", quiet: false }]);
    await expect(bubble.locator("#bubble")).toHaveAttribute("data-mood", "happy");

    // An empty message is not sent; the next one carries what was said before.
    await field.fill("   ");
    await bubble.getByRole("button", { name: "送る" }).click();
    await field.fill("いい日だったよ");
    await bubble.getByRole("button", { name: "送る" }).click();
    await expect.poll(() => claude.requests.length).toBe(2);
    expect((claude.requests[1]!.body as { system: string }).system).toContain("関西弁で話して");
    expect((claude.requests[1]!.body as { system: string }).system).toContain('You are "まる"');
    // The guide comes from the README, which the build puts into the app.
    expect(JSON.stringify((claude.requests[1]!.body as { tools: unknown }).tools)).toContain(
      '"enum":["Start and look",',
    );
    expect((claude.requests[1]!.body as { messages: unknown }).messages).toEqual([
      { role: "user", content: "ただいま" },
      { role: "assistant", content: "おつかれさま！今日はどんな一日でしたか？" },
      { role: "user", content: "いい日だったよ" },
    ]);
    await expect(field).toBeVisible();
    await bubble.screenshot({ path: testInfo.outputPath("answered.png"), omitBackground: true });

    await field.press("Escape");
    await expect.poll(() => isBubbleVisible(app)).toBe(false);

    // The bubble comes back, also when it needs the same size as before.
    await talk();
    await expect.poll(() => isBubbleVisible(app)).toBe(true);
    await bubble.getByRole("button", { name: "閉じる" }).click();
    await expect.poll(() => isBubbleVisible(app)).toBe(false);
    await talk();
    await expect.poll(() => isBubbleVisible(app)).toBe(true);
    const heard = readLog(userData).entries.filter((entry) => entry.type === "heard");
    expect(heard.map((entry) => entry.text)).toEqual(["ただいま", "いい日だったよ"]);
  } finally {
    await quit(app);
  }
});

test("talks through a server of the user's own, without any key", async ({}, testInfo) => {
  const own = await fakeClaude("やあ！");
  fakes = [own];
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const { app } = await start(userData);

  try {
    const settings = await openSettings(app);
    await expect(settings.locator('input[name="llmUrl"]')).toHaveValue("https://api.anthropic.com");
    await settings.locator('input[name="llmUrl"]').fill(`${own.url}/v1`);
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText(
      "Enter the name of the model on your server.",
    );
    await settings.locator('input[name="llmModel"]').fill("qwen");
    await settings.locator('input[name="decidesItself"]').check();
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");
    await expect(settings.locator('input[name="llmUrl"]')).toHaveValue(own.url);
    await expect(settings.locator('input[name="decidesItself"]')).toBeChecked();

    await app.evaluate(({ app }) => app.emit("seien:talk"));
    const bubble = await pageAt(app, "bubble");
    await bubble.getByPlaceholder("話しかける").fill("こんにちは");
    await bubble.getByRole("button", { name: "送る" }).click();
    await expect(bubble.locator("#text")).toHaveText("やあ！");
    await expect.poll(() => own.requests.length).toBe(2);
    expect(own.requests.map((r) => (r.body as { model: string }).model)).toEqual(["qwen", "qwen"]);
  } finally {
    await quit(app);
  }
});

test("talks through a server with the OpenAI-compatible API", async ({}, testInfo) => {
  const sent: { url: string | undefined; body: { model: string; messages: { role: string }[] } }[] =
    [];
  const own = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      sent.push({ url: request.url, body: JSON.parse(text) });
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ choices: [{ message: { content: "やっほー！" } }] }));
    });
  });
  await new Promise<void>((resolve) => own.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(own.address() as AddressInfo).port}`;
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const { app } = await start(userData);

  try {
    const settings = await openSettings(app);
    await settings.locator('select[name="llmApi"]').selectOption("openai");
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText(
      "Enter the address of the server with the OpenAI-compatible API.",
    );
    await settings.locator('input[name="llmUrl"]').fill(address);
    await settings.locator('input[name="llmModel"]').fill("qwen");
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");
    await expect(settings.locator('input[name="llmUrl"]')).toHaveValue(`${address}/v1`);
    await expect(settings.locator('select[name="llmApi"]')).toHaveValue("openai");

    await app.evaluate(({ app }) => app.emit("seien:talk"));
    const bubble = await pageAt(app, "bubble");
    await bubble.getByPlaceholder("話しかける").fill("こんにちは");
    await bubble.getByRole("button", { name: "送る" }).click();
    await expect(bubble.locator("#text")).toHaveText("やっほー！");
    expect(sent[0]!.url).toBe("/v1/chat/completions");
    expect(sent[0]!.body.model).toBe("qwen");
    expect(sent[0]!.body.messages.map((message) => message.role)).toEqual(["system", "user"]);
  } finally {
    await quit(app);
    own.close();
  }
});

test("looks at the window behind it when the user asks", async ({}, testInfo) => {
  test.skip(process.platform !== "win32", "Only Windows tells which window is in front");
  test.setTimeout(90_000);
  const pictures: string[] = [];
  const own = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const picture = /data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/.exec(text)?.[1];
      const asksMotion = !text.includes("look_at_screen");

      if (picture) {
        pictures.push(picture);
      }

      const message = asksMotion
        ? { content: '{"emotion":"happy","head":"nod"}' }
        : text.includes('"role":"tool"')
          ? { content: picture ? "見えました" : "見えません" }
          : { tool_calls: [{ id: "c", function: { name: "look_at_screen", arguments: "{}" } }] };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise<void>((resolve) => own.listen(0, "127.0.0.1", resolve));
  const userData = testInfo.outputPath("user-data");
  seed(userData, {
    llmApi: "openai",
    llmUrl: `http://127.0.0.1:${(own.address() as AddressInfo).port}/v1`,
    llmModel: "m",
    decidesItself: true,
    looks: true,
    looksAt: ["Notepad", "notepad"],
  });
  const notepad = spawn("notepad.exe", [], { stdio: "ignore" });
  const { app } = await start(userData);

  try {
    await app.evaluate(({ app }) => app.emit("seien:talk"));
    const bubble = await pageAt(app, "bubble");

    await expect(async () => {
      await bubble.getByPlaceholder("話しかける").fill("何が見える？");
      await bubble.getByRole("button", { name: "送る" }).click();
      await expect(bubble.locator("#text")).toHaveText("見えました", { timeout: 25_000 });
    }).toPass({ timeout: 80_000 });
    await expect(bubble.locator("#note")).toHaveText("Notepad の画面を見ました");
    expect(Buffer.from(pictures[0]!, "base64").length).toBeGreaterThan(1_000);
  } finally {
    await quit(app);
    notepad.kill();
    own.close();
  }
});

async function openMemory(app: ElectronApplication): Promise<Page> {
  await app.evaluate(({ app }) => app.emit("seien:open-memory"));
  const page = await pageAt(app, "memory");
  await expect(page.locator("#growth")).not.toBeEmpty();

  return page;
}

test("keeps its memory in files that grow by themselves and that the user can edit", async ({}, testInfo) => {
  const claude = await fakeClaude(
    "覚えました！",
    // The review comes with everything that was said, so it has to be told first.
    {
      told: "takenOutByTheUser",
      name: "learn",
      input: { about: "self", note: "短く話す。", quote: "短く話して" },
    },
    { told: "Call finish now", name: "finish", input: {} },
    { told: "覚えて", name: "remember", input: { about: "user", fact: "コーヒーが好き。" } },
  );
  fakes = [claude];
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  // What an earlier version kept.
  writeFileSync(join(userData, "memory.json"), JSON.stringify({ facts: ["猫が 2 匹いる。"] }));
  const userFile = join(userData, "memory", "USER.md");
  const first = await start(userData, { ANTHROPIC_BASE_URL: claude.url });

  try {
    expect(readFileSync(userFile, "utf8")).toContain("- 猫が 2 匹いる。");
    const settings = await openSettings(first.app);
    await settings.locator('input[name="llmKey"]').fill(claudeKey);
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");

    const memory = await openMemory(first.app);
    const about = memory.locator('form[data-about="user"] textarea');
    await expect(about).toHaveValue("# About the user\n\n- 猫が 2 匹いる。\n");

    await first.app.evaluate(({ app }) => app.emit("seien:talk"));
    const bubble = await pageAt(first.app, "bubble");
    await bubble
      .getByPlaceholder("話しかける")
      .fill("コーヒーが好きって覚えてね。もっと短く話して");
    await bubble.getByRole("button", { name: "送る" }).click();
    await expect(bubble.locator("#text")).toHaveText("覚えました！");
    await expect(about).toHaveValue(/- コーヒーが好き。\n$/);

    await memory.locator("#review").click();
    await expect(memory.locator("#status")).toHaveText("seien went over it and made 1 change.");
    await expect(memory.locator('form[data-about="self"] textarea')).toHaveValue(/- 短く話す。\n$/);

    // An editor of the user's own counts just as well.
    writeFileSync(userFile, "朝は苦手。\n");
    await expect(about).toHaveValue("朝は苦手。\n");
    await about.fill("朝は苦手。\n- 紅茶が好き。");
    await memory.locator('form[data-about="user"] button').click();
    await expect(memory.locator('form[data-about="user"] .result')).toHaveText("Saved.");

    // What was said can be looked up later, until the user deletes it.
    await expect(memory.locator("#talks")).toContainText("1 thing you said");
    await memory.getByRole("button", { name: "Delete all" }).click();
    await memory.getByRole("button", { name: "Really delete them?" }).click();
    await expect(memory.locator("#past")).toBeHidden();
    expect(readdirSync(join(userData, "memory", "talks"))).toEqual([]);

    // A way that seien wrote down before is there to read, change and delete.
    const way =
      '---\nname: "経費精算"\ndescription: "領収書の作業"\n---\n\n封筒を出すことから頼む。\n';
    writeFileSync(join(userData, "memory", "ways", "経費精算.md"), way);
    const entry = memory.locator("#wayList details");
    await expect(entry).toContainText("経費精算 · 領収書の作業");
    await entry.locator("summary").click();
    await entry.locator("textarea").fill(way.replace("封筒", "箱"));
    await entry.getByRole("button", { name: "Save" }).click();
    await expect(memory.locator("#journal article").first()).toContainText("± 経費精算");
    await memory.locator("#journal article").first().getByRole("button", { name: "Undo" }).click();
    await expect(entry.locator("textarea")).toHaveValue(way);

    // The list tells how all of that came about, and takes it back.
    const changes = memory.locator("#journal article");
    await expect(changes).toHaveCount(4);
    await expect(changes.nth(0)).toContainText("+ 紅茶が好き。");
    await expect(changes.nth(2)).toContainText("Because: 短く話して");
    await expect(changes.nth(3)).toContainText("+ コーヒーが好き。");
    await changes.nth(2).getByRole("button", { name: "Edit" }).click();
    await changes.nth(2).getByLabel("What to remember").fill("1 文で話す。");
    await changes.nth(2).getByRole("button", { name: "Save" }).click();
    await expect(memory.locator('form[data-about="self"] textarea')).toHaveValue(
      /- 1 文で話す。\n$/,
    );
    await memory.screenshot({ path: testInfo.outputPath("memory.png"), fullPage: true });
    await changes.nth(0).getByRole("button", { name: "Undo" }).click();
    await expect(memory.locator('form[data-about="self"] textarea')).toHaveValue(/- 短く話す。\n$/);
    await changes.nth(0).getByRole("button", { name: "Forget" }).click();
    await expect(changes).toHaveCount(3);
    await expect(about).toHaveValue("朝は苦手。\n");
    await about.fill("朝は苦手。\n- 紅茶が好き。");
    await memory.locator('form[data-about="user"] button').click();
    await expect(changes).toHaveCount(4);
  } finally {
    await quit(first.app);
  }

  expect(readFileSync(userFile, "utf8")).toBe("朝は苦手。\n- 紅茶が好き。\n");
  const second = await start(userData, { ANTHROPIC_BASE_URL: claude.url });

  try {
    await second.app.evaluate(({ app }) => app.emit("seien:talk"));
    const bubble = await pageAt(second.app, "bubble");
    await bubble.getByPlaceholder("話しかける").fill("おはよう");
    await bubble.getByRole("button", { name: "送る" }).click();
    await expect(bubble.locator("#text")).toHaveText("覚えました！");
    const { system } = claude.requests.at(-1)!.body as { system: string };
    expect(system).toContain("紅茶が好き。");
    expect(system).toContain("短く話す。");
    expect(system).not.toContain("コーヒー");
  } finally {
    await quit(second.app);
  }
});

test("lets the user drag the bubble, and keeps it there next to the avatar", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const { app } = await start(userData);

  try {
    const place = () =>
      app.evaluate(({ BrowserWindow }) => {
        const at = (page: string) =>
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL().endsWith(page))!
            .getBounds();
        const [avatar, bubble] = [at("/index.html"), at("/bubble.html")];
        return { x: bubble.x - avatar.x, y: bubble.y - avatar.y };
      });
    const putCursorAt = (x: number, y: number) =>
      app.evaluate(
        ({ screen }, point) => {
          const seen = globalThis as unknown as { cursorRead: boolean };
          seen.cursorRead = false;
          screen.getCursorScreenPoint = () => {
            seen.cursorRead = true;
            return point;
          };
        },
        { x, y },
      );
    // The main process looks at the cursor when it hears of the press, which is after the press.
    const dragStarted = () =>
      expect
        .poll(() =>
          app.evaluate(() => (globalThis as unknown as { cursorRead: boolean }).cursorRead),
        )
        .toBe(true);
    const moveAvatar = (x: number, y: number) =>
      app.evaluate(
        ({ BrowserWindow }, to) =>
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL().endsWith("/index.html"))!
            .setPosition(to.x, to.y),
        { x, y },
      );

    await moveAvatar(400, 100);
    await app.evaluate(({ app }) => app.emit("seien:talk"));
    const bubble = await pageAt(app, "bubble");
    await expect.poll(() => isBubbleVisible(app)).toBe(true);
    const text = bubble.locator("#text");
    const before = await place();

    await putCursorAt(500, 500);
    await text.hover();
    await bubble.mouse.down();
    await dragStarted();
    await putCursorAt(400, 700);
    await bubble.mouse.move(60, 40);
    const dragged = { x: before.x - 100, y: before.y + 200 };
    await expect.poll(place).toEqual(dragged);
    await bubble.mouse.up();
    await expect(bubble.locator("#bubble")).toHaveAttribute("data-tail", "right");
    await expect.poll(place).toEqual(dragged);

    await moveAvatar(450, 60);
    await expect.poll(place).toEqual(dragged);
    await expect
      .poll(() => JSON.parse(readFileSync(join(userData, "settings.json"), "utf8")).bubble)
      .toMatchObject({ edge: "top" });

    // A press on a button is not a drag.
    await putCursorAt(500, 500);
    await bubble.getByRole("button", { name: "閉じる" }).hover();
    await bubble.mouse.down();
    await putCursorAt(600, 600);
    await bubble.mouse.move(62, 42);
    await bubble.mouse.up();
    expect(await place()).toEqual(dragged);

    await app.evaluate(({ app }) => (app as NodeJS.EventEmitter).emit("seien:reset-bubble"));
    await expect(bubble.locator("#bubble")).not.toHaveAttribute("data-tail", "right");
  } finally {
    await quit(app);
  }
});

test("opens the log folder from the tray menu's event", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const { app } = await start(userData);

  try {
    const opened = await app.evaluate(({ app, shell }) => {
      const paths: string[] = [];
      shell.openPath = async (path) => {
        paths.push(path);
        return "";
      };
      app.emit("seien:open-logs");
      return paths;
    });
    expect(opened).toEqual([join(userData, "activity")]);
    expect(existsSync(opened[0]!)).toBe(true);
  } finally {
    await quit(app);
  }
});

test("keeps a list of its own, without kaneo and without a model", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const { app } = await start(userData);

  try {
    await askNow(app);
    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toContainText("今日は何をやりますか？");
    const field = bubble.getByPlaceholder("やること");
    await field.fill("請求書を出す");
    await field.press("Enter");
    await expect(bubble.locator("#text")).toContainText("「請求書を出す」ですね");

    await app.evaluate(({ app }) => app.emit("seien:open-tasks"));
    const list = await pageAt(app, "tasks");
    const rows = list.locator("#open li");
    await expect(rows.getByLabel("What to do")).toHaveValue("請求書を出す");
    await list.locator("#add").getByLabel("What to do").fill("本を返す");
    await list.locator("#add").getByLabel("Due").fill("2020-01-01");
    await list.getByRole("button", { name: "Add" }).click();
    await expect(rows).toHaveCount(2);
    await rows.nth(1).getByLabel("Priority").selectOption("high");
    await list.screenshot({ path: testInfo.outputPath("tasks.png") });

    // The answer in the bubble shows in the window.
    await bubble.getByRole("button", { name: "やった" }).click();
    await expect(rows).toHaveCount(1);
    await list.locator("summary").click();
    await list.getByRole("button", { name: "Reopen" }).click();
    await expect(rows).toHaveCount(2);

    // The overdue one with the higher priority comes first; deleting it takes the question back.
    await askNow(app);
    await expect(bubble.locator("#text")).toContainText("本を返す");
    await expect.poll(() => isBubbleVisible(app)).toBe(true);
    await rows.nth(1).getByRole("button", { name: "Delete" }).click();
    await expect.poll(() => isBubbleVisible(app)).toBe(false);

    const saved = JSON.parse(readFileSync(join(userData, "tasks.json"), "utf8"));
    expect(saved.tasks).toMatchObject([{ title: "請求書を出す", priority: "none" }]);
  } finally {
    await quit(app);
  }
});

test("uses the tools of an MCP server, after asking in the bubble", async ({}, testInfo) => {
  const claude = await fakeClaude("メモしました！", {
    told: "メモ",
    name: "notes__add_note",
    input: { text: "お茶を買う" },
  });
  fakes = [claude];
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const { app } = await start(userData, { ANTHROPIC_BASE_URL: claude.url });

  try {
    const settings = await openSettings(app);
    await settings.locator('input[name="llmKey"]').fill(claudeKey);
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");
    await settings.close();

    await app.evaluate(({ app }) => app.emit("seien:open-extensions"));
    const page = await pageAt(app, "extensions");
    const field = page.getByLabel("Servers");
    await field.fill('{"mcpServers": {"notes": {}}}');
    await page.getByRole("button", { name: "Save and connect" }).click();
    await expect(page.locator("#status")).toContainText('"notes" needs a "command"');

    const script = resolve(import.meta.dirname, "../fixtures/mcp-server.mjs");
    const notes = {
      command: process.execPath,
      args: [script],
      env: { NOTES_KEY: "notes-test-key" },
    };
    await field.fill(JSON.stringify({ mcpServers: { notes } }));
    await page.getByLabel("Where your tasks are").fill(" my notes ");
    await page.getByRole("button", { name: "Save and connect" }).click();
    await expect(page.locator("#status")).toHaveText("Saved.");
    await expect(page.locator("section .state")).toHaveText("3 tools");
    await expect(page.getByLabel("read_notes")).toBeChecked();
    await expect(page.getByLabel("Where your tasks are")).toHaveValue("my notes");
    await expect(page.locator("#tasks")).toContainText("Not read yet.");
    await expect(page.getByLabel("add_note")).not.toBeChecked();
    await expect(field).toHaveValue(/"NOTES_KEY": "\(saved\)"/);
    await page.screenshot({ path: testInfo.outputPath("extensions.png"), fullPage: true });

    await app.evaluate(({ app }) => app.emit("seien:talk"));
    const bubble = await pageAt(app, "bubble");
    const talk = bubble.getByPlaceholder("話しかける");
    await talk.fill("お茶を買うってメモして");
    await talk.press("Enter");
    await expect(bubble.locator("#text")).toContainText(
      "notes の「add_note」を使ってもいいですか？",
    );
    await expect(bubble.locator("#text")).toContainText("text: お茶を買う");
    await bubble.screenshot({ path: testInfo.outputPath("may-use.png"), omitBackground: true });
    await bubble.getByRole("button", { name: "次から聞かない" }).click();
    await expect(bubble.locator("#text")).toHaveText("メモしました！");
    await expect(page.getByLabel("add_note")).toBeChecked();

    const sent = JSON.stringify((claude.requests.at(-1)!.body as { messages: unknown }).messages);
    expect(sent).toContain("Added.");
    const { entries, text } = readLog(userData);
    expect(entries.find((entry) => entry.type === "tool-used")).toMatchObject({
      server: "notes",
      tool: "add_note",
      text: "Added.",
    });
    expect(text).not.toContain("notes-test-key");
  } finally {
    await quit(app);
  }
});

test("turns on a plugin from its folder, with the key it needs", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  seed(userData, undefined);
  const root = join(userData, "plugins", "notes");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  mkdirSync(join(root, "skills", "tidy"), { recursive: true });
  cpSync(resolve(import.meta.dirname, "../fixtures/mcp-server.mjs"), join(root, "server.mjs"));
  writeFileSync(
    join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "notes", version: "1.0.0", description: "Keeps notes." }),
  );
  writeFileSync(
    join(root, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        local: {
          command: process.execPath,
          args: ["${CLAUDE_PLUGIN_ROOT}/server.mjs"],
          env: { NOTES_KEY: "${NOTES_KEY}" },
        },
      },
    }),
  );
  writeFileSync(
    join(root, "skills", "tidy", "SKILL.md"),
    "---\nname: tidy\ndescription: Tidies notes.\n---\nSort them.",
  );
  const { app } = await start(userData);

  try {
    await app.evaluate(({ app }) => app.emit("seien:open-extensions"));
    const page = await pageAt(app, "extensions");
    const plugin = page.locator("#plugins section");
    await expect(plugin.locator(".state")).toHaveText("1.0.0, off");
    await expect(plugin).toContainText("Skills: tidy");
    await expect(page.locator("#servers section")).toHaveCount(0);

    await plugin.getByRole("button", { name: "Turn on" }).click();
    await expect(plugin.locator(".problem")).toHaveText("Enter NOTES_KEY.");
    await plugin.getByLabel("NOTES_KEY").fill("notes-test-key");
    await page.screenshot({ path: testInfo.outputPath("plugins.png"), fullPage: true });
    await plugin.getByRole("button", { name: "Turn on" }).click();
    await expect(plugin.locator(".state")).toHaveText("1.0.0, on");
    await expect(page.locator("#servers section h3")).toHaveText("notes/local3 tools");

    await plugin.getByRole("button", { name: "Turn off" }).click();
    await expect(page.locator("#servers section")).toHaveCount(0);
    expect(readLog(userData).text).not.toContain("notes-test-key");
  } finally {
    await quit(app);
  }
});

test("refuses settings it cannot use and keeps the saved ones", async ({}, testInfo) => {
  const userData = testInfo.outputPath("user-data");
  const settingsFile = seed(userData, undefined);
  const { app } = await start(userData);

  try {
    const settings = await openSettings(app);
    await settings.locator('input[name="kaneoUrl"]').fill("https://kaneo.example.com");
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Enter the kaneo project ID.");

    await settings.locator('input[name="kaneoProjectId"]').fill("p1");
    await settings.locator('input[name="intervalMinutes"]').fill("0");
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText(
      "The interval must be a whole number of minutes from 1 to 1440.",
    );

    const saved = JSON.parse(readFileSync(settingsFile, "utf8")) as { coach?: unknown };
    expect(saved.coach).toBeUndefined();
  } finally {
    await quit(app);
  }
});

test("keeps the buttons in view under a long line and scrolls the text", async ({}, testInfo) => {
  const kaneo = await fakeKaneo({ apiKey: kaneoKey, tasks });
  const claude = await fakeClaude(Array.from({ length: 30 }, () => "作業").join("\n"));
  fakes = [kaneo, claude];

  const userData = testInfo.outputPath("user-data");
  seed(userData, { kaneo: { url: kaneo.url, projectId: "p1" } });
  const { app } = await start(userData, { ANTHROPIC_BASE_URL: claude.url });

  try {
    const settings = await openSettings(app);
    await settings.locator('input[name="kaneoKey"]').fill(kaneoKey);
    await settings.locator('input[name="llmKey"]').fill(claudeKey);
    await settings.locator('button[type="submit"]').click();

    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toContainText("作業");
    await expect.poll(() => isBubbleVisible(app)).toBe(true);
    await expect
      .poll(() =>
        bubble.evaluate(() => {
          const text = document.getElementById("text")!;
          const button = document.querySelector('[data-action="done"]')!.getBoundingClientRect();
          return button.bottom <= innerHeight && text.scrollHeight > text.clientHeight;
        }),
      )
      .toBe(true);
    await bubble.getByRole("button", { name: "やった" }).click();
    await expect(bubble.locator("#text")).toContainText("やりましたね");
  } finally {
    await quit(app);
  }
});

test("takes the question away on a new connection, and removes a saved key", async ({}, testInfo) => {
  const first = await fakeKaneo({ apiKey: kaneoKey, tasks });
  const second = await fakeKaneo({
    apiKey: "second-key",
    tasks: [{ id: "s-1", title: "花に水をやる", priority: "low" }],
  });
  const claude = await fakeClaude("書類を集めましょう！");
  fakes = [first, second, claude];

  const userData = testInfo.outputPath("user-data");
  seed(userData, { kaneo: { url: first.url, projectId: "p1" } });
  const { app } = await start(userData, { ANTHROPIC_BASE_URL: claude.url });

  try {
    const settings = await openSettings(app);
    await settings.locator('input[name="kaneoKey"]').fill(kaneoKey);
    await settings.locator('input[name="llmKey"]').fill(claudeKey);
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");

    // The saved key was entered for the first address, so the second one needs its own.
    await settings.locator('input[name="kaneoUrl"]').fill(second.url);
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText(
      "Enter the API key for the new kaneo address.",
    );

    await settings.locator('input[name="kaneoKey"]').fill("second-key");
    await settings.locator('input[name="llmRemove"]').check();
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator('[data-saved="llm"]')).toHaveText("");
    await expect(settings.locator('input[name="llmRemove"]')).toBeHidden();

    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toContainText("花に水をやる");
    await bubble.getByRole("button", { name: "やった" }).click();
    await expect
      .poll(() => second.requests.filter((r) => r.method !== "GET").map((r) => r.path))
      .toEqual(["/api/task/status/s-1", "/api/comment/s-1"]);
    expect(first.requests.every((r) => r.method === "GET")).toBe(true);
  } finally {
    await quit(app);
  }
});

test("writes the day's diary with the user, in the folder they chose", async ({}, testInfo) => {
  const claude = await fakeClaude(
    "はい！",
    {
      told: '"takenOutByTheUser"',
      name: "learn",
      input: { about: "days", note: "眠い一日だった。", quote: "眠かった。" },
    },
    { told: "Call finish now", name: "finish", input: {} },
    {
      told: '"theUserAnswered":"散歩もした',
      name: "write_diary",
      input: {
        reply: "散歩、気持ちよさそうですね。",
        done: [
          { text: "散歩した", quote: "散歩もした" },
          { text: "早起きした", quote: "早起き" },
        ],
      },
    },
    {
      told: '"theUserAnswered":"確定申告がまだ',
      name: "write_diary",
      input: {
        reply: "眠い日は、そういうものです。",
        undone: [{ text: "確定申告の準備", quote: "確定申告がまだ", task: "own-tax" }],
        words: [{ text: "眠かった", quote: "眠かった" }],
      },
    },
  );
  fakes = [claude];
  const userData = testInfo.outputPath("user-data");
  const folder = testInfo.outputPath("notes");
  seed(userData, undefined);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(userData, "tasks.json"),
    JSON.stringify({
      tasks: [
        { id: "own-tax", title: "確定申告の準備", dueDate: null, priority: "none" },
        { id: "own-shelf", title: "本棚を片付ける", dueDate: null, priority: "none" },
        {
          id: "own-dishes",
          title: "皿洗い",
          dueDate: null,
          priority: "none",
          doneAt: new Date().toISOString(),
        },
      ],
    }),
  );
  const { app } = await start(userData, { ANTHROPIC_BASE_URL: claude.url });

  try {
    const settings = await openSettings(app);
    await expect(settings.locator('input[name="diary"]')).toBeChecked();
    await expect(settings.locator('input[name="diaryAt"]')).toHaveValue("21:00");
    await settings.locator('input[name="llmKey"]').fill(claudeKey);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);
    await settings.getByRole("button", { name: "Choose a folder…" }).click();
    await expect(settings.locator('input[name="diaryFolder"]')).toHaveValue(folder);
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");

    await app.evaluate(({ app }) => app.emit("seien:write-diary"));
    const bubble = await pageAt(app, "bubble");
    const line = bubble.locator("#text");
    const press = (name: string) => bubble.getByRole("button", { name, exact: true }).click();
    await expect(line).toHaveText("今日できたのは、皿洗いですね。いいですね！ほかにもありますか？");
    await bubble.waitForTimeout(1_200);
    await bubble.screenshot({ path: testInfo.outputPath("diary-done.png") });
    await bubble.getByPlaceholder("話す").fill("散歩もした");
    await press("送る");
    await expect(line).toContainText("散歩、気持ちよさそうですね。\nまだ終わっていない");
    await bubble.waitForTimeout(1_800);
    await bubble.screenshot({ path: testInfo.outputPath("diary-undone.png") });
    await bubble.getByPlaceholder("話す").fill("確定申告がまだ。眠かった。");
    await press("送る");
    await expect(line).toContainText("・散歩した");
    await expect(line).not.toContainText("早起き");
    // The letters come one after another.
    await bubble.waitForTimeout(1_800);
    await bubble.screenshot({ path: testInfo.outputPath("diary-review.png") });
    await press("残す");
    await expect(line).toContainText("「確定申告の準備」のことは、明日また声をかけましょうか？");
    await bubble.waitForTimeout(1_800);
    await bubble.screenshot({ path: testInfo.outputPath("diary-after.png") });
    await press("お願い");
    await expect(line).toContainText("明日の朝、「確定申告の準備」から声をかけますね。");

    const [name] = readdirSync(folder);
    expect(name).toMatch(/^\d{4}-\d\d-\d\d\.md$/);
    expect(readFileSync(join(folder, name!), "utf8")).toBe(`# ${name!.slice(0, 10)}

## できたこと

- 皿洗い
- 散歩した

## まだのこと、気になること

- 確定申告の準備

## ひとこと

- 眠かった
`);
    const saved = JSON.parse(readFileSync(join(userData, "settings.json"), "utf8"));
    expect(Object.keys(saved.coach.promises)).toEqual(["own-tax"]);

    // What was said for the diary is remembered with its day.
    const memory = await openMemory(app);
    const days = memory.locator('form[data-about="days"] textarea');
    await memory.locator("#review").click();
    await expect(memory.locator("#status")).toHaveText("seien went over it and made 1 change.");
    await expect(days).toHaveValue(
      `# Days you told seien about\n\n- ${name!.slice(0, 10)}: 眠い一日だった。\n`,
    );
    await expect(memory.locator("#journal")).toContainText("From your diary");
    await memory.screenshot({ path: testInfo.outputPath("diary-memory.png"), fullPage: true });
    await memory.getByRole("button", { name: "Forget" }).click();
    await expect(days).not.toHaveValue(/眠い一日/);

    // Something else matters more than all of that.
    await app.evaluate(({ app }) => app.emit("seien:talk"));
    await bubble.getByPlaceholder("話しかける").fill("もう消えてしまいたい");
    await press("送る");
    // The model answers with a cheerful line, which has no place here.
    await expect(line).toContainText("とても心配しています。");
    await expect(line).toContainText("0120-279-338 よりそいホットライン");
    await bubble.waitForTimeout(3_000);
    await bubble.screenshot({ path: testInfo.outputPath("care.png") });
  } finally {
    await quit(app);
  }
});

/** Lets the app reach the fake instead of Google, whose page says yes at once, and choose its file. */
async function standInForGoogle(app: ElectronApplication, google: Fake, file: string) {
  const installed = { client_id: "test-client", client_secret: "google-secret" };
  writeFileSync(file, JSON.stringify({ installed }));
  await app.evaluate(
    ({ shell, dialog, powerMonitor }, { url, file }) => {
      // Nobody touches a test machine, so the user would count as away after five minutes.
      powerMonitor.getSystemIdleTime = () => 0;
      powerMonitor.getSystemIdleState = () => "active";
      const real = globalThis.fetch;
      globalThis.fetch = ((address: string, init?: RequestInit) => {
        const { hostname, pathname, search } = new URL(address);
        const ours = hostname.endsWith(".googleapis.com") || hostname === "news.example.com";

        return real(ours ? `${url}${pathname}${search}` : address, init);
      }) as typeof fetch;
      const opened: string[] = [];
      Object.assign(globalThis, { opened });
      shell.openExternal = async (address) => {
        const { searchParams, hostname } = new URL(address);

        if (hostname !== "accounts.google.com") {
          opened.push(address);
          return;
        }

        const back = new URL(searchParams.get("redirect_uri")!);
        back.searchParams.set("code", "google-code");
        back.searchParams.set("state", searchParams.get("state")!);
        void real(back);
      };
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [file],
      })) as typeof dialog.showOpenDialog;
    },
    { url: google.url, file },
  );
}

test("says what is on today and what starts soon, and keeps the titles to itself", async ({}, testInfo) => {
  test.setTimeout(200_000);
  const start9 = new Date(Date.now() + 9 * 60_000);
  const end = new Date(start9.getTime() + 60 * 60_000);
  const google = await fakeGoogle({ appointments: [{ title: "Dentist", start: start9, end }] });
  fakes = [google];
  const userData = testInfo.outputPath("user-data");
  // It asked enough for today, so that no ask comes before the appointment.
  const asked = { day: diaryDay(new Date()), times: 99 };
  seed(userData, { picks: false, diary: false, strength: "gentle", asked });
  const { app } = await start(userData);

  try {
    await standInForGoogle(app, google, testInfo.outputPath("client.json"));
    const settings = await openSettings(app);
    await settings.locator('[data-google="choose"]').click();
    await expect(settings.locator("#googleStatus")).toHaveText("Connected.");

    // The settings stay open: a window that is just closing cannot be asked for its address.
    // seien looks once a minute, and a slow Windows machine takes another to say what is in front.
    await expect.poll(() => isBubbleVisible(app), { timeout: 130_000 }).toBe(true);
    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toHaveText(/^あと [1-9] 分で「Dentist」です。/);
    await bubble.screenshot({ path: testInfo.outputPath("soon.png") });

    // Around midnight it is not on today any more.
    if (start9.getDate() === new Date().getDate()) {
      await app.evaluate(({ app }) => void app.emit("seien:pick-today"));
      await expect(bubble.locator("#text")).toContainText("Dentist");
      await expect(bubble.locator("#text")).toContainText("今日の予定は 1 件です。");
      await bubble.screenshot({ path: testInfo.outputPath("today.png") });
    }

    expect(readLog(userData).text).not.toContain("Dentist");
  } finally {
    await quit(app);
  }
});

test("tells of a mail that waits for an answer, and keeps its words to itself", async ({}, testInfo) => {
  test.setTimeout(200_000);
  const ago = (hours: number) => new Date(Date.now() - hours * 60 * 60_000);
  const google = await fakeGoogle({
    mails: {
      "a1-1": {
        labels: ["SENT"],
        at: ago(400),
        headers: { From: "me@example.com", To: "hanako@example.com", Subject: "Hello" },
      },
      "b2-1": {
        labels: ["INBOX", "UNREAD"],
        at: ago(26),
        headers: {
          From: "=?UTF-8?B?5L2Q6Jek6Iqx5a2Q?= <hanako@example.com>",
          To: "me@example.com",
          Subject: "来週の打ち合わせの場所",
        },
      },
    },
  });
  fakes = [google];
  const userData = testInfo.outputPath("user-data");
  const asked = { day: diaryDay(new Date()), times: 99 };
  seed(userData, { picks: false, diary: false, strength: "gentle", asked });
  const { app } = await start(userData);

  try {
    await standInForGoogle(app, google, testInfo.outputPath("client.json"));
    const settings = await openSettings(app);
    const allow = settings.locator('[data-google="mail"]');
    await expect(allow).toBeHidden();
    await settings.locator('[data-google="choose"]').click();
    await expect(settings.locator("#googleStatus")).toHaveText("Connected.");
    await expect(settings.locator("#mailStatus")).toHaveText("seien cannot see your mail.");
    expect(google.requests.some(({ path }) => path.startsWith("/gmail/"))).toBe(false);
    await allow.click();
    await expect(settings.locator("#mailStatus")).toHaveText("seien can see who wrote to you.");
    await expect(allow).toBeHidden();
    await settings.locator("#mailStatus").scrollIntoViewIfNeeded();
    await settings.screenshot({ path: testInfo.outputPath("mail-settings.png") });

    await expect.poll(() => isBubbleVisible(app), { timeout: 130_000 }).toBe(true);
    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toHaveText(
      "佐藤花子 さんから「来週の打ち合わせの場所」が届いています。返事を待っているかもしれません。",
    );
    // The line is typed out letter by letter.
    await bubble.waitForTimeout(2_500);
    await bubble.screenshot({ path: testInfo.outputPath("mail.png") });
    await bubble.getByRole("button", { name: "開く" }).click();
    await expect.poll(() => isBubbleVisible(app)).toBe(false);
    expect(
      await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened),
    ).toEqual(["https://mail.google.com/mail/?authuser=me%40example.com#all/b2"]);

    const kept = [readLog(userData).text, readFileSync(join(userData, "mail.json"), "utf8")].join();
    expect(kept).toContain("返事を待っていそうなメールが届いています。");

    for (const word of ["佐藤", "hanako", "打ち合わせ"]) {
      expect(kept).not.toContain(word);
    }
  } finally {
    await quit(app);
  }
});

test("asks whether to stop a newsletter that nobody opens, and stops it on a press", async ({}, testInfo) => {
  test.setTimeout(200_000);
  const headers = {
    From: "Example News <news@example.com>",
    To: "me@example.com",
    Subject: "今週のお買い得",
    "List-Unsubscribe": "<https://news.example.com/stop?u=1>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    "Authentication-Results":
      "mx.google.com; dkim=pass header.i=@example.com header.b=yyyy; dmarc=pass header.from=example.com",
    "DKIM-Signature":
      "v=1; d=example.com; h=From:List-Unsubscribe:List-Unsubscribe-Post; bh=x; b=yyyyzzzz",
  };
  const week = 7 * 24 * 60 * 60_000;
  const google = await fakeGoogle({
    mails: Object.fromEntries(
      [0, 1, 2, 3].map((age) => [
        `c${age}-1`,
        { labels: ["INBOX", "UNREAD"], at: new Date(Date.now() - 60_000 - age * week), headers },
      ]),
    ),
  });
  fakes = [google];
  const userData = testInfo.outputPath("user-data");
  const asked = { day: diaryDay(new Date()), times: 99 };
  seed(userData, { picks: false, diary: false, strength: "gentle", asked });
  const { app } = await start(userData);

  try {
    await standInForGoogle(app, google, testInfo.outputPath("client.json"));
    const settings = await openSettings(app);
    await settings.locator('[data-google="choose"]').click();
    await expect(settings.locator("#googleStatus")).toHaveText("Connected.");
    await settings.locator('[data-google="mail"]').click();
    await expect(settings.locator("#mailStatus")).toHaveText("seien can see who wrote to you.");

    await expect.poll(() => isBubbleVisible(app), { timeout: 130_000 }).toBe(true);
    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toHaveText(
      "「Example News」のメールは、しばらく開いていないようです。もう届かないようにしますか？",
    );
    // The line is typed out letter by letter.
    await bubble.waitForTimeout(2_500);
    await bubble.screenshot({ path: testInfo.outputPath("newsletter.png") });
    const stops = () => google.requests.filter(({ path }) => path.startsWith("/stop"));
    expect(stops()).toEqual([]);
    await bubble.getByRole("button", { name: "止める" }).click();
    await expect(bubble.locator("#text")).toHaveText(
      "解除を頼みました。数日のうちに届かなくなるはずです。",
    );
    await bubble.waitForTimeout(2_500);
    await bubble.screenshot({ path: testInfo.outputPath("stopped.png") });
    expect(stops()).toHaveLength(1);
    expect(stops()[0]).toMatchObject({
      method: "POST",
      path: "/stop?u=1",
      body: "List-Unsubscribe=One-Click",
    });
    expect(stops()[0]!.headers).not.toHaveProperty("authorization");

    const kept = [readLog(userData).text, readFileSync(join(userData, "mail.json"), "utf8")].join();
    expect(kept).not.toMatch(/Example News|news@|news\.example|お買い得/);
  } finally {
    await quit(app);
  }
});

test("lets the decision model go over all new mail, and shows what it kept quiet about", async ({}, testInfo) => {
  test.setTimeout(260_000);
  const hour = 60 * 60_000;
  const passes = { "Authentication-Results": "mx.google.com; dmarc=pass header.from=example.com" };
  const mail = (from: string, subject: string, hoursAgo: number) => ({
    labels: ["INBOX", "UNREAD"],
    at: new Date(Date.now() - hoursAgo * hour),
    headers: { From: from, To: "me@example.com", Subject: subject, ...passes },
  });
  const shop = "Example Shop <shop@example.com>";
  const google = await fakeGoogle({
    mails: {
      "a1-1": mail("Hanako <hanako@example.com>", "会場が変わりました", 0.1),
      "b1-1": mail("Jiro <jiro@example.com>", "来週の打ち合わせ", 1),
      "b2-1": mail("Example Post <post@example.com>", "お荷物のお届け", 2),
      "c1-1": mail(shop, "本日限りのご案内", 3),
      "c2-1": mail(shop, "先週のご案内", 200),
      "c3-1": mail(shop, "先々週のご案内", 400),
      "c4-1": mail(shop, "先月のご案内", 600),
    },
  });
  const decider = await fakeDecider(
    { emotion: "relaxed" },
    {
      会場が変わりました: "tell",
      来週の打ち合わせ: "gather",
      お荷物のお届け: "gather",
      本日限りのご案内: "ignore",
    },
  );
  fakes = [google, decider];
  const userData = testInfo.outputPath("user-data");
  const asked = { day: diaryDay(new Date()), times: 99 };
  seed(userData, {
    picks: false,
    diary: false,
    strength: "gentle",
    asked,
    judges: false,
    stopsMail: false,
    decider: { url: `${decider.url}/v1/systemone`, model: "jev-test" },
  });
  const { app } = await start(userData);
  const sorted = () =>
    decider.requests.filter(({ body }) => "mail" in (body as { questions: object }).questions);

  try {
    await standInForGoogle(app, google, testInfo.outputPath("client.json"));
    const settings = await openSettings(app);
    await settings.locator('[data-google="choose"]').click();
    await expect(settings.locator("#googleStatus")).toHaveText("Connected.");
    await settings.locator('[data-google="mail"]').click();
    await expect(settings.locator("#mailStatus")).toHaveText("seien can see who wrote to you.");
    await app.evaluate(({ app }) => app.emit("seien:open-mail"));
    const list = await pageAt(app, "mail");
    await expect(list.locator("#problem")).toHaveText(
      "seien does not go over your mail. You can turn that on under Settings….",
    );
    // Not before the user says so.
    await expect(settings.locator('input[name="sortsMail"]')).not.toBeChecked();
    expect(sorted()).toEqual([]);
    await settings.locator('input[name="sortsMail"]').check();
    await settings.locator('input[name="sortsMail"]').scrollIntoViewIfNeeded();
    await settings.screenshot({ path: testInfo.outputPath("sort-settings.png") });
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");

    await expect(list.locator("#ignore li .subject")).toHaveText(["本日限りのご案内"]);
    await expect(list.locator("#gather li .subject")).toHaveText([
      "来週の打ち合わせ",
      "お荷物のお届け",
    ]);
    await expect(list.locator("#tell li .subject")).toHaveText(["会場が変わりました"]);
    await expect(list.locator("#problem")).toBeHidden();
    expect(sorted()).toHaveLength(4);

    await expect.poll(() => isBubbleVisible(app), { timeout: 130_000 }).toBe(true);
    const bubble = await pageAt(app, "bubble");
    await expect(bubble.locator("#text")).toHaveText(
      "急ぎかもしれません。Hanako (example.com) から「会場が変わりました」が届いています。",
    );
    await bubble.getByRole("button", { name: "あとで" }).click();
    await expect(bubble.locator("#text")).toContainText("目を通すなら、このあたりです。", {
      timeout: 130_000,
    });
    await expect(bubble.locator("#text")).toContainText("・Jiro (example.com)「来週の打ち合わせ」");
    await expect(bubble.locator("#text")).toContainText(
      "・Example Post (example.com)「お荷物のお届け」",
    );
    await expect(bubble.locator("#text")).not.toContainText("本日限り");
    // The line is typed out letter by letter.
    await bubble.waitForTimeout(3_500);
    await bubble.screenshot({ path: testInfo.outputPath("digest.png") });
    await bubble.getByRole("button", { name: "一覧を開く" }).click();

    await list.screenshot({ path: testInfo.outputPath("mail-list.png") });
    await list.locator("#gather li").nth(1).getByRole("button", { name: "Not needed" }).click();
    await expect(list.locator("#ignore li")).toHaveCount(2);
    await list
      .locator("#ignore li")
      .filter({ hasText: "本日限り" })
      .getByRole("button", { name: "Bring back" })
      .click();
    await expect(list.locator("#ignore li .subject")).toHaveText(["お荷物のお届け"]);
    await expect(list.locator("#gather li")).toHaveCount(2);

    const kept = [
      readLog(userData).text,
      readFileSync(join(userData, "mail.json"), "utf8"),
      readFileSync(join(userData, "mail-sort.json"), "utf8"),
    ].join();
    expect(kept).toContain('"type":"mail-sorted"');
    expect(kept).not.toMatch(/Hanako|Jiro|Example Post|Example Shop|打ち合わせ|ご案内|会場|お届け/);
    const others = decider.requests.filter((request) => !sorted().includes(request));
    expect(others.length).toBeGreaterThan(0);
    expect(JSON.stringify(others)).not.toMatch(/Hanako|Jiro|打ち合わせ|会場/);
  } finally {
    await quit(app);
  }
});

test("connects Google from the settings, and then goes by the calendar", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const now = Date.now();
  const minute = 60_000;
  const google = await fakeGoogle({
    appointments: [{ start: new Date(now - 5 * minute), end: new Date(now + 60 * minute) }],
  });
  fakes = [google];
  const userData = testInfo.outputPath("user-data");
  const settingsFile = seed(userData, { picks: false, diary: false });
  const { app } = await start(userData);

  try {
    await standInForGoogle(app, google, testInfo.outputPath("client.json"));
    const settings = await openSettings(app);
    await expect(settings.locator("#googleStatus")).toHaveText("Not connected.");
    await expect(settings.locator("#calendars")).toBeHidden();
    await expect(settings.locator('[data-google="disconnect"]')).toBeHidden();
    await settings.locator("#google").scrollIntoViewIfNeeded();
    await settings.screenshot({ path: testInfo.outputPath("google-before.png") });
    await settings.locator('[data-google="choose"]').click();
    await expect(settings.locator("#googleStatus")).toHaveText("Connected.");
    await expect(settings.locator("#googleSteps")).toBeHidden();
    await expect(settings.locator("#calendarList label")).toHaveText(["My calendar", "Team"]);
    await settings.screenshot({ path: testInfo.outputPath("google-after.png") });

    await settings.getByLabel("Team").check();
    await settings.locator('button[type="submit"]').click();
    await expect(settings.locator("#status")).toHaveText("Saved.");
    expect(JSON.parse(readFileSync(settingsFile, "utf8")).coach.calendars).toEqual([
      "primary",
      "team@example.com",
    ]);
    await expect
      .poll(() => google.requests.some(({ path }) => path.includes("team%40example.com/events")))
      .toBe(true);

    // The appointment is on, so the first ask does not come by itself.
    await expect
      .poll(
        () =>
          readLog(userData)
            .entries.filter(({ type }) => type === "held-back" || type === "failed")
            .map(({ reason, what }) => reason ?? what),
        // On a slow Windows machine, the first look at what is in front takes up to a minute.
        { timeout: 80_000 },
      )
      .toContain("the calendar has an appointment now");
    expect(await isBubbleVisible(app)).toBe(false);

    await settings.locator('[data-google="disconnect"]').click();
    await expect(settings.locator("#googleStatus")).toHaveText(
      "Not connected. The file from Google is saved.",
    );
    expect(google.requests.at(-1)!.path).toBe("/revoke");

    // A tick that is not saved yet stays while the connection changes.
    await settings.locator('[data-google="connect"]').click();
    await expect(settings.locator("#googleStatus")).toHaveText("Connected.");
    await settings.getByLabel("Team").uncheck();
    await settings.locator('[data-google="disconnect"]').click();
    await expect(settings.locator("#calendars")).toBeHidden();
    await settings.locator('[data-google="connect"]').click();
    await expect(settings.getByLabel("My calendar")).toBeChecked();
    await expect(settings.getByLabel("Team")).not.toBeChecked();

    const { text, entries } = readLog(userData);
    expect(entries.some(({ type }) => type === "appointments")).toBe(true);

    for (const secret of ["google-secret", "google-access", "google-refresh", "example.com"]) {
      expect(text).not.toContain(secret);
      expect(readFileSync(join(userData, "settings.json"), "utf8").includes(secret)).toBe(
        secret === "example.com",
      );
    }
  } finally {
    await quit(app);
  }
});
