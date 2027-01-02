import { expect, test } from "bun:test";

import { unsubscribe, wayOutOf } from "../../src/main/unsubscribe";

const address = "https://news.example.com/stop?u=1";
const good: Record<string, string[]> = {
  "Authentication-Results": [
    "mx.google.com;\r\n  dkim=pass header.i=@example.com header.s=s1 header.b=abc;\r\n  spf=pass smtp.mailfrom=x@example.com;\r\n  dmarc=pass (p=NONE) header.from=example.com",
  ],
  "DKIM-Signature": [
    "v=1; a=rsa-sha256; d=example.com; s=s1;\r\n h=From:Subject:List-Unsubscribe:\r\n List-Unsubscribe-Post; bh=x; b=abc\r\n def=",
  ],
  "List-Unsubscribe": [`<mailto:stop@example.com>, <${address}>`],
  "List-Unsubscribe-Post": ["List-Unsubscribe=One-Click"],
};
const way = (change: Record<string, string[]> = {}) => {
  const headers = { ...good, ...change };

  return wayOutOf((name) => headers[name] ?? []);
};
const page = { kind: "page", address } as const;

test("one press is enough when the sender says so and has signed it", () => {
  expect(way()).toEqual({ kind: "one-click", address });
  expect(
    way({ "DKIM-Signature": ["d=other.example; h=From", ...good["DKIM-Signature"]!] }),
  ).toEqual({
    kind: "one-click",
    address,
  });
});

test.each([
  ["it does not offer one click", { "List-Unsubscribe-Post": [] }],
  [
    "the signature leaves the headers out",
    { "DKIM-Signature": ["d=example.com; h=From:Subject; b=abcdef="] },
  ],
  [
    "a signature that did not hold covers them in the name of the same domain",
    {
      "DKIM-Signature": [
        "d=example.com; h=List-Unsubscribe:List-Unsubscribe-Post; b=xyz=",
        "d=example.com; h=From:Subject; b=abcdef=",
      ],
    },
  ],
  [
    "another signature copies how the one that held begins",
    {
      "DKIM-Signature": [
        "d=example.com; h=List-Unsubscribe:List-Unsubscribe-Post; b=abcdef=",
        "d=example.com; h=From:Subject; b=abcdef=",
      ],
    },
  ],
  [
    "Gmail does not say which signature held",
    {
      "Authentication-Results": [
        "mx.google.com; dkim=pass header.i=@example.com; dmarc=pass header.from=example.com",
      ],
    },
  ],
  [
    "another domain signed them, whose signature did not hold",
    { "DKIM-Signature": ["d=evil.example; h=List-Unsubscribe:List-Unsubscribe-Post; b=abcdef="] },
  ],
])("the user goes to the page when %s", (_why, change: Record<string, string[]>) => {
  expect(way(change)).toEqual(page);
});

test.each([
  ["Gmail did not check it", { "Authentication-Results": [] }],
  ["it is not from where it says", { "Authentication-Results": ["mx.google.com; dmarc=fail"] }],
  [
    "the mail brought its own verdict",
    { "Authentication-Results": ["evil.example; dmarc=pass", "mx.google.com; dmarc=pass"] },
  ],
  ["there is no way", { "List-Unsubscribe": ["<ftp://example.com/x>"] }],
])("it is left alone when %s", (_why, change: Record<string, string[]>) => {
  expect(way(change)).toBeUndefined();
});

test.each([
  "http://news.example.com/stop",
  "https://192.168.1.1/stop",
  "https://0x7f.1/stop",
  "https://[::1]/stop",
  "https://localhost/stop",
  "https://router.local/stop",
  "https://nas/stop",
  "https://news.example.com:8443/stop",
  "https://user:secret@news.example.com/stop",
  "javascript:alert(1)",
  "not an address",
])("never asks for %p", (bad) => {
  expect(way({ "List-Unsubscribe": [`<${bad}>`] })).toBeUndefined();
  expect(way({ "List-Unsubscribe": [`<${bad}>, <mailto:stop@example.com>`] })).toEqual({
    kind: "mail",
  });
});

test.each([
  [200, true],
  [202, true],
  [302, false],
  [404, false],
])("sends the one request, and takes %p as %p", async (status, taken) => {
  const sent: [string, RequestInit][] = [];
  const result = await unsubscribe(address, async (input, init) => {
    sent.push([input, init]);
    return new Response(null, { status });
  });
  expect(result).toBe(taken);
  expect(sent).toHaveLength(1);
  expect(sent[0]![0]).toBe(address);
  expect(sent[0]![1]).toMatchObject({
    method: "POST",
    body: "List-Unsubscribe=One-Click",
    redirect: "manual",
    credentials: "omit",
  });
});
