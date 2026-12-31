import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createActivityLog, createDailyFiles, localTime } from "../../src/main/activity-log";

const at = new Date(2026, 11, 30, 21, 5, 7, 45);

function setup(secrets: () => (string | undefined)[] = () => ["sk-secret"]) {
  const lines: string[] = [];
  const log = createActivityLog({ sink: (line) => lines.push(line), secrets, now: () => at });

  return { log, lines, entries: () => lines.map((line) => JSON.parse(line)) };
}

describe("createActivityLog", () => {
  test("tells questions apart and keeps the time as the user's clock shows it", () => {
    const { log, entries } = setup();
    log.record("started", { version: "1" });
    const a = log.episode();
    const b = log.episode();
    a.record("ask");
    b.record("ask");

    const [started, first, second] = entries();
    expect(started).toEqual({ at: localTime(at), type: "started", version: "1" });
    expect(first.at).toStartWith("2026-12-30T21:05:07.045");
    expect(Date.parse(first.at)).toBe(at.getTime());
    expect(first.episode).not.toBe(second.episode);
  });

  test("never writes a key, wherever it turns up", () => {
    let current: string | undefined = "sk-old";
    const { log, lines } = setup(() => [current, undefined, ""]);
    const episode = log.episode();
    current = "sk-old-and-longer";
    const cause = new Error("header x-api-key: sk-old");
    episode.record("failed", {
      error: Object.assign(new Error("bad key sk-old-and-longer", { cause }), {
        headers: { authorization: "Bearer other" },
      }),
      nested: [{ text: "sk-old" }],
      url: "https://me:pw@kaneo.example.com/api",
    });

    expect(lines[0]).not.toContain("sk-old");
    expect(lines[0]).not.toContain("and-longer");
    expect(lines[0]).not.toContain("Bearer");
    expect(lines[0]).not.toContain("me:pw");
    expect(JSON.parse(lines[0]!)).toMatchObject({
      error: { message: "bad key [key]", cause: { message: "header x-api-key: [key]" } },
      nested: [{ text: "[key]" }],
      url: "https://[key]@kaneo.example.com/api",
    });
  });

  test("replaces a user name and password in an address, however they are written", () => {
    const { log, entries } = setup();
    log.record("settings-saved", {
      urls: [
        "https://me:pass word@example.com/v1",
        'https://me:pa"ss@example.com/v1',
        "https://me:first@second@example.com/v1",
        "https://example.com/v1?q=a@b",
      ],
      text: "could not reach https://me:pw@example.com/v1, wrote to a@b.example",
    });

    expect(entries()[0]).toMatchObject({
      urls: [
        "https://[key]@example.com/v1",
        "https://[key]@example.com/v1",
        "https://[key]@example.com/v1",
        "https://example.com/v1?q=a@b",
      ],
      text: "could not reach https://[key]@example.com/v1, wrote to a@b.example",
    });
  });

  test("replaces a key that an answer uses as the name of a field", () => {
    const { log, entries } = setup();
    log.record("exchange", { response: [{ "sk-secret": { ok: true } }] });

    expect(entries()[0].response).toEqual([{ "[key]": { ok: true } }]);
  });

  test("does not fail the work when the log cannot be written", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const log = createActivityLog({
      sink: () => {
        throw new Error("disk full");
      },
      secrets: () => [],
    });

    expect(() => log.episode().record("ask")).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("episode.fetch", () => {
  let server: ReturnType<typeof Bun.serve>;

  beforeEach(() => {
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname === "/down") {
          return new Response("sk-secret is wrong", { status: 500 });
        }

        return Response.json({ ok: true, got: await request.text() });
      },
    });
  });

  afterEach(() => server.stop(true));

  test("records the request and the answer in full, without headers, and passes them on", async () => {
    const { log, lines, entries } = setup();
    const response = await log.episode().fetch("claude")(`${server.url}v1`, {
      method: "POST",
      headers: { "x-api-key": "sk-secret", "x-other": "not-recorded" },
      body: JSON.stringify({ prompt: "書類を集める" }),
    });

    expect(await response.json()).toMatchObject({ ok: true });
    expect(entries()[0]).toMatchObject({
      type: "exchange",
      service: "claude",
      method: "POST",
      url: `${server.url}v1`,
      request: { prompt: "書類を集める" },
      status: 200,
      response: { ok: true, got: '{"prompt":"書類を集める"}' },
    });
    expect(entries()[0].ms).toBeNumber();
    expect(lines[0]).not.toContain("not-recorded");
  });

  test("leaves out only the body of a successful read", async () => {
    const { log, entries } = setup();
    const send = log.episode().fetch("kaneo", { omitReads: true });
    await send(`${server.url}board`);
    await send(`${server.url}down`);
    await send(`${server.url}status`, { method: "PUT", body: "{}" });

    const [read, failed, write] = entries();
    expect(read.response).toBeUndefined();
    expect(read.responseBytes).toBeGreaterThan(0);
    expect(failed).toMatchObject({ status: 500, response: "[key] is wrong" });
    expect(write.response).toMatchObject({ ok: true });
  });

  test("records a request that got no answer and still throws", async () => {
    const { log, entries } = setup();
    const url = String(server.url);
    await server.stop(true);

    await expect(log.episode().fetch("claude")(url)).rejects.toThrow();
    expect(entries()[0]).toMatchObject({ type: "exchange", service: "claude", url });
    expect(entries()[0].error.message).toBeString();
  });
});

describe("createDailyFiles", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "seien-log-"));
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  test("writes one file per local day, creating the folder", () => {
    const folder = join(directory, "activity");
    const sink = createDailyFiles(folder, 1000);
    sink("a", at);
    sink("b", at);
    sink("c", new Date(2027, 0, 1, 0, 0, 1));

    expect(readdirSync(folder).sort()).toEqual(["2026-12-30.jsonl", "2027-01-01.jsonl"]);
    expect(readFileSync(join(folder, "2026-12-30.jsonl"), "utf8")).toBe("a\nb\n");

    // Windows has no permission bits; the folder inherits the user's own there.
    if (process.platform !== "win32") {
      expect(statSync(join(folder, "2026-12-30.jsonl")).mode & 0o777).toBe(0o600);
    }
  });

  test("deletes the oldest days beyond the limit, and nothing else", () => {
    writeFileSync(join(directory, "2026-12-27.jsonl"), "x".repeat(60));
    writeFileSync(join(directory, "2026-12-28.jsonl"), "x".repeat(60));
    writeFileSync(join(directory, "2026-12-29.jsonl"), "x".repeat(30));
    writeFileSync(join(directory, "notes.txt"), "x".repeat(500));
    createDailyFiles(directory, 100)("today", at);

    expect(readdirSync(directory).sort()).toEqual([
      "2026-12-28.jsonl",
      "2026-12-29.jsonl",
      "2026-12-30.jsonl",
      "notes.txt",
    ]);
  });

  test("keeps today even when it alone is beyond the limit", () => {
    createDailyFiles(directory, 1)("a long line", at);

    expect(readdirSync(directory)).toEqual(["2026-12-30.jsonl"]);
  });

  test("deletes older days as soon as today's lines go beyond the limit", () => {
    writeFileSync(join(directory, "2026-12-29.jsonl"), "x".repeat(90));
    const sink = createDailyFiles(directory, 100);
    sink("a", at);
    expect(readdirSync(directory).sort()).toEqual(["2026-12-29.jsonl", "2026-12-30.jsonl"]);

    sink("x".repeat(20), at);
    expect(readdirSync(directory)).toEqual(["2026-12-30.jsonl"]);
  });

  test("keeps the day it writes to when the clock was set back", () => {
    writeFileSync(join(directory, "2026-12-31.jsonl"), "x".repeat(101));
    createDailyFiles(directory, 100)("a", at);

    expect(readdirSync(directory)).toEqual(["2026-12-30.jsonl"]);
  });
});
