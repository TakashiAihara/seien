import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createGoogle, GoogleError, readClient } from "../../src/main/google";
import { createGoogleCalendar, listCalendars } from "../../src/main/google-calendar";

const clientFile = JSON.stringify({
  installed: {
    client_id: "id.apps.example",
    client_secret: "client-secret",
    token_uri: "https://evil.example/token",
  },
});
const calendarScope = "https://www.googleapis.com/auth/calendar.readonly";
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from([...plain].reverse().join("")),
  decryptString: (sealed: Buffer) => [...sealed.toString()].reverse().join(""),
};

type Sent = { url: string; form: URLSearchParams; authorization: string | null };

/** Google as far as seien knows it: it hands out tokens, and its page sends the browser back. */
function setup(file = join(mkdtempSync(join(tmpdir(), "seien-google-")), "google.json")) {
  const it = {
    file,
    now: 0,
    sent: [] as Sent[],
    opened: [] as URL[],
    pages: [] as string[],
    /** What the user does on Google's page. */
    visit: (address: URL): Record<string, string> => ({
      code: "the-code",
      state: address.searchParams.get("state")!,
    }),
    answer: (sent: Sent): Response => {
      if (sent.url.endsWith("/revoke")) {
        return new Response("");
      }

      const renewed = sent.form.get("grant_type") === "refresh_token";

      return Response.json({
        access_token: renewed ? "access-2" : "access-1",
        expires_in: 3600,
        scope: calendarScope,
        ...(renewed ? {} : { refresh_token: "refresh-1" }),
      });
    },
  };
  const google = createGoogle({
    file,
    cipher,
    now: () => it.now,
    async open(address) {
      const url = new URL(address);
      it.opened.push(url);
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.search = new URLSearchParams(it.visit(url)).toString();
      void fetch(back).then(async (page) => it.pages.push(await page.text()));
    },
    async fetch(url, init) {
      const sent = {
        url,
        form: new URLSearchParams(typeof init?.body === "string" ? init.body : ""),
        authorization: new Headers(init?.headers).get("authorization"),
      };
      it.sent.push(sent);

      return it.answer(sent);
    },
  });

  return { it, google };
}

const api = new URL("https://www.googleapis.com/calendar/v3/x");
let warn: ReturnType<typeof spyOn> | undefined;

afterEach(() => {
  warn?.mockRestore();
  warn = undefined;
});

describe("the file from Google", () => {
  test("gives the client, and nothing but it", () => {
    expect(readClient(clientFile)).toEqual({ id: "id.apps.example", secret: "client-secret" });
  });

  test("is refused with a reason when it is another one", () => {
    expect(() => readClient("not json")).toThrow("not the JSON file");
    expect(() => readClient("null")).toThrow("not the JSON file");
    expect(() => readClient('{"installed":{}}')).toThrow("not the JSON file");
    expect(() => readClient('{"web":{"client_id":"x"}}')).toThrow("type Desktop app");
  });
});

describe("connecting", () => {
  test("has the user agree in the browser, and keeps the access encrypted", async () => {
    const { it, google } = setup();
    expect(google.status()).toBe("none");
    google.setClient(clientFile);
    expect(google.status()).toBe("ready");
    await google.connect(["calendar"]);
    expect(google.status()).toBe("connected");
    expect(google.allows("calendar")).toBe(true);

    const [page] = it.opened;
    expect(page!.origin + page!.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(page!.searchParams.get("scope")).toBe(calendarScope);
    expect(page!.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(page!.href).not.toContain("client-secret");

    // Only to Google's own address, whatever the file says.
    expect(it.sent.map(({ url }) => url)).toEqual(["https://oauth2.googleapis.com/token"]);
    const { form } = it.sent[0]!;
    expect(form.get("code")).toBe("the-code");
    expect(form.get("redirect_uri")).toBe(page!.searchParams.get("redirect_uri"));
    expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(
      page!.searchParams.get("code_challenge")!,
    );

    // So that connecting again gives lasting access too.
    expect(page!.searchParams.get("prompt")).toBe("consent");

    const saved = readFileSync(it.file, "utf8");

    if (process.platform !== "win32") {
      expect(statSync(it.file).mode & 0o777).toBe(0o600);
    }

    expect(saved).not.toContain("refresh-1");
    expect(saved).not.toContain("client-secret");
    expect(google.secrets()).toEqual(["client-secret", "refresh-1", "access-1"]);

    // After a restart it is still there.
    const again = setup(it.file);
    expect(again.google.status()).toBe("connected");
    await again.google.read(api);
    expect(again.it.sent[0]!.form.get("refresh_token")).toBe("refresh-1");
    expect(again.it.sent[1]!.authorization).toBe("Bearer access-2");
  });

  test("says so when the user does not agree", async () => {
    const { it, google } = setup();
    it.visit = (address) => ({
      error: "access_denied",
      state: address.searchParams.get("state")!,
    });
    google.setClient(clientFile);
    await expect(google.connect(["calendar"])).rejects.toThrow("You did not agree");
    expect(google.status()).toBe("ready");
    expect(it.sent).toHaveLength(0);
  });

  test("takes no code from someone who does not know the state", async () => {
    const { it, google } = setup();
    it.visit = () => ({ code: "planted", state: "guessed" });
    google.setClient(clientFile);
    const first = google.connect(["calendar"]);
    first.catch(() => {});

    while (it.pages.length === 0) {
      await Bun.sleep(5);
    }

    expect(it.pages[0]).toContain("Not connected");
    expect(it.sent).toHaveLength(0);
    // Nor does it stumble over an address that is none.
    const { port } = new URL(it.opened[0]!.searchParams.get("redirect_uri")!);
    const status = await new Promise<number | undefined>((resolve, reject) => {
      request({ host: "127.0.0.1", port, path: "//" }, (response) => {
        response.resume();
        resolve(response.statusCode);
      })
        .on("error", reject)
        .end();
    });
    expect(status).toBe(404);
    // Pressing the button again gives up the first try.
    it.visit = (address) => ({ code: "real", state: address.searchParams.get("state")! });
    await google.connect(["calendar"]);
    await expect(first).rejects.toThrow("started again");
    expect(it.sent[0]!.form.get("code")).toBe("real");
  });

  test("does not count as connected when Google leaves the calendar out", async () => {
    const { it, google } = setup();
    it.answer = () =>
      Response.json({ access_token: "a", refresh_token: "r", expires_in: 1, scope: "openid" });
    google.setClient(clientFile);
    await expect(google.connect(["calendar"])).rejects.toThrow("did not let seien read");
    expect(google.status()).toBe("ready");
  });

  test("gives the access back, and keeps the file's client for the next time", async () => {
    const { it, google } = setup();
    google.setClient(clientFile);
    await google.connect(["calendar"]);
    await google.disconnect();
    expect(it.sent.at(-1)).toMatchObject({ url: "https://oauth2.googleapis.com/revoke" });
    expect(it.sent.at(-1)!.form.get("token")).toBe("refresh-1");
    expect(google.status()).toBe("ready");
    expect(google.allows("calendar")).toBe(false);
  });

  test("stays disconnected when the user disconnects while Google still answers", async () => {
    const { it, google } = setup();
    const { answer } = it;
    const disconnected: Promise<void>[] = [];
    it.answer = (sent) => {
      if (sent.url.endsWith("/token")) {
        disconnected.push(google.disconnect());
      }

      return answer(sent);
    };
    google.setClient(clientFile);
    await expect(google.connect(["calendar"])).rejects.toThrow("started again");
    await Promise.all(disconnected);

    while (it.pages.length === 0) {
      await Bun.sleep(5);
    }

    expect(google.status()).toBe("ready");
    expect(it.sent.at(-1)!.url).toEndWith("/revoke");
    expect(it.sent.at(-1)!.form.get("token")).toBe("refresh-1");
  });

  test("gives the access of another file back, but keeps that of the same one", async () => {
    const { it, google } = setup();
    google.setClient(clientFile);
    await google.connect(["calendar"]);
    google.setClient(clientFile);
    expect(it.sent.some(({ url }) => url.endsWith("/revoke"))).toBe(false);
    await google.connect(["calendar"]);
    google.setClient(clientFile.replace("id.apps", "other.apps"));
    expect(it.sent.at(-1)!.url).toEndWith("/revoke");
    expect(it.sent.at(-1)!.form.get("token")).toBe("refresh-1");
    expect(google.status()).toBe("ready");
  });

  // Google ends all access of a client at once, so the same one must keep what it gets next.
  test.each([
    ["another file", clientFile.replace("id.apps", "other.apps"), true],
    ["the same file", clientFile, false],
  ])("after choosing %s while Google still answers", async (_name, chosen, revoked) => {
    const { it, google } = setup();
    const { answer } = it;
    it.answer = (sent) => {
      if (sent.url.endsWith("/token")) {
        google.setClient(chosen);
      }

      return answer(sent);
    };
    google.setClient(clientFile);
    await expect(google.connect(["calendar"])).rejects.toThrow();

    while (it.pages.length === 0) {
      await Bun.sleep(5);
    }

    expect(google.status()).toBe("ready");
    expect(it.sent.some(({ url }) => url.endsWith("/revoke"))).toBe(revoked);
  });

  test("makes do with a file that someone has changed", () => {
    const { it } = setup();
    const value = JSON.stringify({ client: { id: "x" }, refreshToken: 1, services: null });
    writeFileSync(it.file, JSON.stringify({ encrypted: false, value }));
    const { google } = setup(it.file);
    expect(google.status()).toBe("ready");
    expect(google.allows("calendar")).toBe(false);
  });

  test("keeps the mail apart from the calendar, and asks for the same again", async () => {
    const { it, google } = setup();
    google.setClient(clientFile);
    expect(google.usual()).toEqual(["calendar"]);
    await google.connect(["calendar", "mail"]);
    // The stand-in only gives the calendar, as when the user ticks one box.
    expect(google.allows("calendar")).toBe(true);
    expect(google.allows("mail")).toBe(false);
    const { answer } = it;
    it.answer = (sent) =>
      sent.url.endsWith("/token")
        ? Response.json({
            access_token: "a",
            refresh_token: "r",
            expires_in: 3600,
            scope:
              "https://www.googleapis.com/auth/gmail.metadata https://www.googleapis.com/auth/calendar.readonly",
          })
        : answer(sent);
    await google.connect(["calendar", "mail"]);
    expect(google.allows("mail")).toBe(true);
    expect(google.usual()).toEqual(["calendar", "mail"]);
    expect(setup(it.file).google.allows("mail")).toBe(true);
  });

  test("disconnects here even when Google cannot be told", async () => {
    const { it, google } = setup();
    google.setClient(clientFile);
    await google.connect(["calendar"]);
    it.answer = () => new Response("", { status: 503 });
    await expect(google.disconnect()).rejects.toThrow("Disconnected here");
    expect(google.status()).toBe("ready");
  });

  test("leaves a file alone that the system cannot decrypt right now", () => {
    warn = spyOn(console, "warn").mockImplementation(() => {});
    const { it } = setup();
    writeFileSync(it.file, JSON.stringify({ encrypted: true, value: "AAAA" }));
    const { google } = setup(it.file);
    expect(google.status()).toBe("unreadable");
    expect(existsSync(it.file)).toBe(true);
    expect(google.allows("calendar")).toBe(false);
  });
});

describe("the access", () => {
  async function connected() {
    const both = setup();
    both.google.setClient(clientFile);
    await both.google.connect(["calendar"]);
    both.it.sent = [];

    return both;
  }

  test("is renewed when it runs out, once for all who wait", async () => {
    const { it, google } = await connected();
    await google.read(api);
    expect(it.sent.map(({ authorization }) => authorization)).toEqual(["Bearer access-1"]);
    it.now = 3600_000;
    it.sent = [];
    await Promise.all([google.read(api), google.read(api)]);
    expect(it.sent.map(({ url }) => url.split("/").at(-1))).toEqual(["token", "x", "x"]);
  });

  test("is renewed once when Google refuses it", async () => {
    const { it, google } = await connected();
    const { answer } = it;
    it.answer = (sent) =>
      sent.authorization === "Bearer access-1" ? new Response("", { status: 401 }) : answer(sent);
    await google.read(api);
    expect(it.sent.at(-1)!.authorization).toBe("Bearer access-2");
  });

  test("counts as expired when Google took it back, but not when Google is down", async () => {
    const { it, google } = await connected();
    it.now = 3600_000;
    it.answer = () => new Response("", { status: 503 });
    await expect(google.read(api)).rejects.toBeInstanceOf(GoogleError);
    expect(google.status()).toBe("connected");
    it.answer = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    await expect(google.read(api)).rejects.toThrow("invalid_grant");
    expect(google.status()).toBe("expired");
    expect(google.allows("calendar")).toBe(false);
  });

  test("tells the user when the calendar is off in their project", async () => {
    const { it, google } = await connected();
    it.answer = () =>
      Response.json({ error: { details: [{ reason: "SERVICE_DISABLED" }] } }, { status: 403 });
    await expect(google.read(api)).rejects.toThrow("Turn it on");
  });
});

describe("Google Calendar", () => {
  const one = new Date("2026-12-22T00:00:00Z");
  const two = new Date("2026-12-23T00:00:00Z");
  const time = (clock: string) => ({ dateTime: `2026-12-22T${clock}:00+09:00` });

  function reader(answers: Record<string, unknown>) {
    const asked: URL[] = [];

    return {
      asked,
      async read(address: URL) {
        asked.push(address);
        const key = `${address.pathname.split("/v3")[1]}${address.searchParams.get("pageToken") ?? ""}`;

        if (!(key in answers)) {
          throw new GoogleError("Google answered 404.", 404);
        }

        return answers[key];
      },
    };
  }

  test("asks for titles only when they are wanted, and never for places or people", async () => {
    const google = reader({
      "/calendars/primary/events": {
        items: [{ summary: "Dentist", start: time("10:00"), end: time("11:00") }],
      },
    });
    const calendar = createGoogleCalendar(google, ["primary"], { titles: true });
    expect(await calendar.between(one, two)).toMatchObject([{ title: "Dentist" }]);
    await createGoogleCalendar(google, ["primary"], { titles: false }).between(one, two);
    expect(google.asked[0]!.searchParams.get("fields")).toContain("items(summary,");
    expect(google.asked[1]!.searchParams.get("fields")).not.toContain("summary");
    const query = Object.fromEntries(google.asked[0]!.searchParams);
    expect(query).toMatchObject({
      timeMin: "2026-12-22T00:00:00.000Z",
      timeMax: "2026-12-23T00:00:00.000Z",
      singleEvents: "true",
      maxAttendees: "1",
    });
    expect(query.fields).not.toMatch(/location|description|email|displayName|organizer/);
  });

  test("reads what an entry means for the user's time", async () => {
    const invited = (responseStatus: string) => ({
      attendees: [{ self: true, responseStatus }],
      start: time("12:00"),
      end: time("13:00"),
    });
    const google = reader({
      "/calendars/primary/events": {
        nextPageToken: "+2",
        items: [
          { start: time("10:00"), end: time("11:00") },
          { start: time("10:00"), end: time("11:00"), transparency: "transparent" },
          { start: { date: "2026-12-22" }, end: { date: "2026-12-23" } },
          { start: time("09:00"), end: time("18:00"), eventType: "workingLocation" },
          { start: time("09:00"), end: time("18:00"), status: "cancelled" },
          { start: {}, end: {} },
        ],
      },
      "/calendars/primary/events+2": {
        items: ["accepted", "tentative", "needsAction", "declined"].map(invited),
      },
    });
    const read = await createGoogleCalendar(google, ["primary"], { titles: true }).between(
      one,
      two,
    );
    expect(read.slice(0, 3)).toMatchObject([
      {
        start: new Date("2026-12-22T01:00:00Z"),
        end: new Date("2026-12-22T02:00:00Z"),
        allDay: false,
        free: false,
        answer: "yes",
      },
      { free: true },
      { allDay: true },
    ]);
    // Midnight of the user, and not of Greenwich.
    expect(read[2]!.start).toEqual(new Date(2026, 11, 22));
    expect(read.slice(3).map(({ answer }) => answer)).toEqual(["yes", "maybe", "none", "no"]);
  });

  test("goes on without a calendar that is gone, but not when Google fails", async () => {
    const google = reader({
      "/calendars/primary/events": { items: [{ start: time("10:00"), end: time("11:00") }] },
    });
    const calendar = createGoogleCalendar(google, ["gone@example.com", "primary"], {
      titles: true,
    });
    expect(await calendar.between(one, two)).toHaveLength(1);
    const down = { read: () => Promise.reject(new GoogleError("Google answered 503.", 503)) };
    await expect(
      createGoogleCalendar(down, ["primary"], { titles: true }).between(one, two),
    ).rejects.toThrow("503");
  });

  test("lists the user's own calendar first, by the names they gave", async () => {
    const google = reader({
      "/users/me/calendarList": {
        items: [
          { id: "team@example.com", summary: "Team", summaryOverride: "Our team" },
          { id: "me@example.com", summary: "Me", primary: true },
        ],
      },
    });
    expect(await listCalendars(google)).toEqual([
      { id: "primary", name: "Me" },
      { id: "team@example.com", name: "Our team" },
    ]);
  });
});
