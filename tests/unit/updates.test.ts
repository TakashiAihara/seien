import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createActivityLog } from "../../src/main/activity-log";
import { createUpdater } from "../../src/main/updater";
import {
  downloadUpdate,
  fileNames,
  findUpdate,
  isCandidate,
  type Update,
  updateIn,
} from "../../src/main/updates";

const running = { version: "0.1.0", electron: "45.5.0" };
const at = "https://github.com/TakashiAihara/seien/releases/download/v0.2.0/";
const file = (name: string, fields: object = {}) => ({
  name,
  size: 500_000,
  digest: `sha256:${"a".repeat(64)}`,
  browser_download_url: at + name,
  ...fields,
});
const patch = file("seien-patch-0.2.0-electron-45.5.0.exe");
const setup = file("seien-setup-0.2.0.exe");

beforeEach(() => {
  spyOn(console, "warn").mockImplementation(() => {});
});

describe("updateIn", () => {
  test("takes the small patch when Electron stays, and the installer when it changes", () => {
    const release = { tag_name: "v0.2.0", assets: [setup, patch] };
    expect(updateIn(release, running)).toMatchObject({ version: "0.2.0", kind: "patch" });
    expect(updateIn(release, { ...running, electron: "46.0.0" })).toMatchObject({
      kind: "installer",
      url: setup.browser_download_url,
    });
  });

  test("offers only what is newer, number by number", () => {
    for (const [tag, newer] of [
      ["v0.1.0", false],
      ["v0.0.9", false],
      ["v0.1.1", true],
      ["v0.10.0", true],
      ["v1.0.0", true],
      ["nightly", false],
    ] as const) {
      const assets = [file(fileNames(tag.slice(1), running.electron).patch)];
      expect(updateIn({ tag_name: tag, assets }, running) !== undefined).toBe(newer);
    }
  });

  test("refuses files from elsewhere or without a hash", () => {
    for (const bad of [
      { browser_download_url: "https://evil.example/seien-patch-0.2.0-electron-45.5.0.exe" },
      { digest: null },
    ]) {
      const assets = [{ ...patch, ...bad }];
      expect(() => updateIn({ tag_name: "v0.2.0", assets }, running)).toThrow();
    }
  });

  test("finds nothing before the first release", async () => {
    const none = async () => new Response("{}", { status: 404 });
    expect(await findUpdate(running, false, none)).toBeUndefined();
    expect(await findUpdate(running, true, async () => new Response("[]"))).toBeUndefined();
  });
});

describe("release candidates", () => {
  const release = (version: string, fields: object = {}) => {
    const { patch: small, installer } = fileNames(version, running.electron);
    return { tag_name: `v${version}`, assets: [file(installer), file(small)], ...fields };
  };

  /** Answers as GitHub does: the latest is the newest final version. */
  const github = (releases: ReturnType<typeof release>[]) => async (url: string) => {
    if (!url.endsWith("/releases/latest")) {
      return Response.json(releases);
    }

    const final = releases.find(({ tag_name: tag }) => !isCandidate(tag));
    return final ? Response.json(final) : new Response("{}", { status: 404 });
  };

  const offered = async (version: string, candidates: boolean, releases: object[]) =>
    (await findUpdate({ ...running, version }, candidates, github(releases as never)))?.version;

  test("lead from one to the next, and to the final version", async () => {
    const some = [release("0.2.0-rc.2"), release("0.2.0-rc.1")];
    expect(await offered("0.2.0-rc.0", true, some)).toBe("0.2.0-rc.2");
    expect(await offered("0.2.0-rc.1", true, some)).toBe("0.2.0-rc.2");
    expect(await offered("0.2.0-rc.2", true, some)).toBeUndefined();
    const done = [release("0.2.0"), release("0.2.0-rc.10"), ...some];
    expect(await offered("0.2.0-rc.9", true, done)).toBe("0.2.0");
    expect(await offered("0.2.0", true, done)).toBeUndefined();
    expect(await offered("0.2.0", true, [release("0.3.0-rc.1"), ...done])).toBe("0.3.0-rc.1");
  });

  test("go by their number, not by their date, and never by a draft", async () => {
    const mixed = [
      release("0.1.5"),
      release("0.2.0-rc.11", { draft: true }),
      release("0.2.0-rc.9"),
      release("0.2.0-rc.10"),
      { tag_name: "nightly", assets: [] },
    ];
    expect(await offered("0.2.0-rc.9", true, mixed)).toBe("0.2.0-rc.10");
  });

  test("stay away from those who did not ask for them", async () => {
    expect(await offered("0.1.0", false, [release("0.2.0-rc.1")])).toBeUndefined();
    expect(await offered("0.1.0", false, [release("0.3.0-rc.1"), release("0.2.0")])).toBe("0.2.0");
    expect(await offered("0.2.0-rc.3", false, [release("0.2.0")])).toBe("0.2.0");
  });
});

describe("downloadUpdate", () => {
  let directory: string;

  beforeEach(() => {
    directory = join(mkdtempSync(join(tmpdir(), "seien-update-")), "update");
  });

  afterEach(() => rmSync(join(directory, ".."), { recursive: true, force: true }));

  const update = (content: string): Update => ({
    version: "0.2.0",
    kind: "patch",
    url: patch.browser_download_url,
    bytes: content.length,
    sha256: createHash("sha256").update(content).digest("hex"),
  });

  test("keeps a file that matches its hash, and clears what was there before", async () => {
    mkdirSync(directory);
    writeFileSync(join(directory, "old.exe"), "old");
    const path = await downloadUpdate(update("new"), directory, async () => new Response("new"));
    expect(readFileSync(path, "utf8")).toBe("new");
    expect(existsSync(join(directory, "old.exe"))).toBe(false);
  });

  test("leaves nothing of a file that does not match, or did not arrive", async () => {
    for (const answer of [new Response("other"), new Response("", { status: 404 })]) {
      expect(downloadUpdate(update("new"), directory, async () => answer)).rejects.toThrow();
      await Bun.sleep(20);
      expect(existsSync(directory)).toBe(false);
    }
  });
});

describe("createUpdater", () => {
  const found: Update = {
    version: "0.2.0",
    kind: "patch",
    url: patch.browser_download_url,
    bytes: 512_345,
    sha256: "a",
  };

  function setupUpdater(next: () => Promise<Update | undefined>) {
    const said: { text: string; press?: (() => void) | undefined }[] = [];
    const state = { free: true, enabled: true, looks: 0, installed: 0 };
    const updater = createUpdater({
      running,
      directory: "/unused",
      locale: "en",
      log: createActivityLog({ sink: () => {}, secrets: () => [] }),
      enabled: () => state.enabled,
      candidates: () => false,
      announce: async (text, { button, manual }) => {
        if (!manual && !state.free) {
          return false;
        }
        said.push({ text, press: button?.press });
        return true;
      },
      find: () => {
        state.looks += 1;
        return next();
      },
      download: async () => "file.exe",
      install: async () => {
        state.installed += 1;
        throw new Error("refused");
      },
    });

    return { updater, said, state };
  }

  const turns = async () => {
    for (let i = 0; i < 20; i += 1) {
      await Promise.resolve();
    }
  };

  test("asks before it downloads, and says so when the update did not work", async () => {
    const { updater, said, state } = setupUpdater(async () => found);
    await updater.check();
    expect(said[0]!.text).toContain("0.5 MB");
    expect(state.installed).toBe(0);
    said[0]!.press!();
    await turns();
    expect(state.installed).toBe(1);
    expect(said.at(-1)!.text).toContain("didn't work");
  });

  test("answers the user also when there is nothing new or no connection", async () => {
    const none = setupUpdater(async () => undefined);
    await none.updater.check();
    expect(none.said[0]!.text).toContain("0.1.0 is the latest");
    const down = setupUpdater(() => Promise.reject(new TypeError("fetch failed")));
    await down.updater.check();
    expect(down.said[0]!.text).toContain("couldn't look");
  });

  test("looks once a day by itself, and keeps an offer until the user is free", async () => {
    jest.useFakeTimers();

    try {
      const { updater, said, state } = setupUpdater(async () => found);
      const pass = async (minutes: number) => {
        for (let i = 0; i < minutes / 10; i += 1) {
          jest.advanceTimersByTime(10 * 60_000);
          await turns();
        }
      };
      state.free = false;
      updater.start();
      await pass(60);
      expect([state.looks, said.length]).toEqual([1, 0]);
      state.free = true;
      await pass(10);
      expect(said).toHaveLength(1);
      await pass(12 * 60);
      expect([state.looks, said.length]).toEqual([1, 1]);
      await pass(13 * 60);
      expect(state.looks).toBe(2);
      state.enabled = false;
      await pass(48 * 60);
      expect(state.looks).toBe(2);
      updater.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});
