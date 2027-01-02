import { expect, test } from "bun:test";

import { GoogleError } from "../../src/main/google";
import { createGmail, decodeWords, peopleIn } from "../../src/main/google-mail";

test.each([
  ["Hanako <Hanako@Example.com>", [["Hanako", "hanako@example.com"]]],
  [
    '"Sato, \\"Hana\\"" <h@example.com>, t@example.com',
    [
      ['Sato, "Hana"', "h@example.com"],
      ["", "t@example.com"],
    ],
  ],
  [
    "t@example.com (Taro, at work), <u@example.com>",
    [
      ["", "t@example.com"],
      ["", "u@example.com"],
    ],
  ],
  ["=?UTF-8?B?5L2Q6Jek?= <h@example.com>", [["佐藤", "h@example.com"]]],
  ["undisclosed-recipients:;", []],
  ["", []],
  ['(((((<<<"', []],
] as [string, [string, string][]][])("finds the people in %p", (header, people) => {
  expect(peopleIn(header).map(({ name, address }) => [name, address])).toEqual(people);
});

test.each(["<", '"', "(", '\\"', "a <"])("is not kept busy by many %p", (piece) => {
  const started = performance.now();
  peopleIn(piece.repeat(100_000));
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("reads words that mail has packed, and leaves the others", () => {
  expect(decodeWords("=?utf-8?q?caf=C3=A9_au?= =?utf-8?q?_lait?=")).toBe("café au lait");
  expect(decodeWords("=?iso-2022-jp?B?GyRCJDMkcyRLJEEkTxsoQg==?=")).toBe("こんにちは");
  expect(decodeWords("=?nonsense?B?AAAA?= plain")).toBe("=?nonsense?B?AAAA?= plain");
});

type Message = { labels: string[]; at?: number; headers: Record<string, string> };

/** A mailbox at Google, which counts what it is asked for. */
function gmail(messages: Record<string, Message>) {
  const asked: URL[] = [];
  const it = { fail: undefined as Error | undefined, messages, asked };
  const source = createGmail({
    async read(address) {
      asked.push(address);
      const { pathname, searchParams } = address;

      if (pathname.endsWith("/profile")) {
        return { emailAddress: "Me@example.com" };
      }

      if (pathname.endsWith("/messages")) {
        const wanted = searchParams.getAll("labelIds");
        const listed = Object.entries(it.messages).filter(([, { labels }]) =>
          wanted.every((label) => labels.includes(label)),
        );
        return listed.length === 0
          ? {}
          : { messages: listed.map(([id]) => ({ id, threadId: `t-${id}` })) };
      }

      if (it.fail) {
        throw it.fail;
      }

      const { labels, at = 0, headers } = it.messages[pathname.split("/").at(-1)!]!;

      return {
        labelIds: labels,
        internalDate: String(at),
        payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
      };
    },
  });
  const gets = () => asked.filter(({ pathname }) => /\/messages\/./.test(pathname)).length;

  return { it, source, gets };
}

test("asks for the headers alone, and for each mail once", async () => {
  const { it, source, gets } = gmail({
    a: {
      labels: ["INBOX"],
      at: 5,
      headers: { from: "Hanako <h@example.com>", to: "me@example.com", subject: "Lunch" },
    },
    b: { labels: ["SENT"], headers: { From: "alias@example.com", To: "h@example.com" } },
  });
  const read = await source.read();
  expect(read).toMatchObject({ own: ["me@example.com", "alias@example.com"], complete: true });
  expect(read.mails.find(({ id }) => id === "a")).toEqual({
    id: "a",
    thread: "t-a",
    at: new Date(5),
    from: { name: "Hanako", address: "h@example.com" },
    to: ["me@example.com"],
    cc: [],
    subject: "Lunch",
    own: false,
    machine: false,
    unread: false,
    starred: false,
    newsletter: false,
    link: "https://mail.google.com/mail/?authuser=me%40example.com#all/t-a",
  });

  for (const { pathname, searchParams } of it.asked.filter(({ pathname }) =>
    /\/messages\/./.test(pathname),
  )) {
    expect(pathname).toStartWith("/gmail/v1/users/me/messages/");
    expect(searchParams.get("format")).toBe("metadata");
    expect(searchParams.get("fields")).not.toContain("snippet");
  }

  // Archived since, and not looked up again.
  it.messages.a!.labels = [];
  expect((await source.read()).mails.map(({ id }) => id)).toEqual(["b"]);
  expect(gets()).toBe(2);
  source.forget();
  await source.read();
  expect(gets()).toBe(3);
});

test.each([
  [{ "List-Id": "<news.example.com>" }, [], true],
  [{ "List-Unsubscribe": "<https://example.com/u>" }, [], true],
  [{ Precedence: "bulk" }, [], true],
  [{ "Auto-Submitted": "auto-replied" }, [], true],
  [{ "Auto-Submitted": "no" }, [], false],
  [{ From: "No-Reply <no-reply@example.com>" }, [], true],
  [{ From: "Norep Lyon <noreplyon@example.com>" }, [], false],
  [{}, ["CATEGORY_UPDATES"], true],
  [{}, ["CATEGORY_PERSONAL", "IMPORTANT"], false],
] as [Record<string, string>, string[], boolean][])(
  "tells a program from a person: %p %p",
  async (headers, labels, machine) => {
    const { source } = gmail({
      a: { labels: ["INBOX", ...labels], headers: { From: "h@example.com", ...headers } },
    });
    expect((await source.read()).mails[0]!.machine).toBe(machine);
  },
);

test("looks at a full mailbox in several rounds, what the user sent lately first", async () => {
  const many = (label: string, count: number) =>
    Array.from({ length: count }, (_, index) => [
      `${label}${index}`,
      { labels: [label], headers: { From: "x@example.com" } },
    ]);
  const { source, gets } = gmail(Object.fromEntries([...many("INBOX", 120), ...many("SENT", 120)]));
  const first = await source.read();
  expect(first.complete).toBe(false);
  expect(first.mails.filter(({ own }) => own)).toHaveLength(100);
  expect(first.unsure).toHaveLength(20);
  expect(gets()).toBe(150);
  expect(await source.read()).toMatchObject({ complete: true, unsure: [] });
  expect(gets()).toBe(240);
});

test("knows at each look what was opened since", async () => {
  const headers = { From: "news@example.com", "List-Unsubscribe": "<mailto:stop@example.com>" };
  const { it, source, gets } = gmail({ a: { labels: ["INBOX", "UNREAD", "STARRED"], headers } });
  const [mail] = (await source.read()).mails;
  expect(mail).toMatchObject({ unread: true, starred: true, newsletter: true, machine: true });
  it.messages.a!.labels = ["INBOX"];
  expect((await source.read()).mails[0]).toMatchObject({ unread: false, starred: false });
  expect(gets()).toBe(1);

  // No word from Gmail on where it is from.
  expect(await source.wayOut(mail!)).toBeUndefined();
  headers["Authentication-Results" as keyof typeof headers] = "mx.google.com; dmarc=pass";
  expect(await source.wayOut(mail!)).toEqual({ kind: "mail" });
  expect(it.asked.at(-1)!.searchParams.getAll("metadataHeaders")).toContain("DKIM-Signature");
});

test("passes over a mail that is gone, and keeps what it has when Google says stop", async () => {
  const { it, source } = gmail({ a: { labels: ["INBOX"], headers: {} } });
  it.fail = new GoogleError("gone", 404);
  expect(await source.read()).toMatchObject({ mails: [], complete: true });
  it.fail = new GoogleError("too much", 429);
  await expect(source.read()).rejects.toThrow("too much");
});
