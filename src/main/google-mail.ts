import { type Google, GoogleError } from "./google";
import type { Mail, MailSource, Person } from "./mail";
import { isGenuine, wayOutOf } from "./unsubscribe";

const root = "https://gmail.googleapis.com/gmail/v1/users/me";
/** How far back it looks, in the inbox and in what the user sent. Google lists 500 at most. */
const mostOfInbox = 500;
const mostOfSent = 300;
/** What the user sent lately comes first: it says what is answered already. */
const sentFirst = 100;
/** Looked at in one go. Google allows 300 a minute, and the first look must not fill a slow line. */
const atOnce = 150;
const side = 5;

const wanted = [
  "From",
  "To",
  "Cc",
  "Subject",
  "List-Id",
  "List-Unsubscribe",
  "Precedence",
  "Auto-Submitted",
];

/** Only asked for when a newsletter may be stopped: they are long, and most mails need none. */
const wayOutHeaders = [
  "List-Unsubscribe",
  "List-Unsubscribe-Post",
  "Authentication-Results",
  "DKIM-Signature",
];

type Reader = Pick<Google, "read">;
type Listed = { id: string; threadId: string };

/** Names and subjects may come as "=?utf-8?B?…?=", the way mail carries other letters than ASCII. */
export function decodeWords(text: string): string {
  return text
    .replaceAll(/(\?=)\s+(?==\?)/g, "$1")
    .replaceAll(
      /=\?([\w-]+)(?:\*[\w-]+)?\?([bq])\?([^?]*)\?=/gi,
      (word, charset: string, kind: string, content: string) => {
        try {
          const bytes =
            kind.toLowerCase() === "b"
              ? Buffer.from(content, "base64")
              : Buffer.from(
                  content
                    .replaceAll("_", " ")
                    .replaceAll(/=([\da-f]{2})/gi, (_, hex: string) =>
                      String.fromCharCode(Number.parseInt(hex, 16)),
                    ),
                  "latin1",
                );

          return new TextDecoder(charset).decode(bytes);
        } catch {
          return word;
        }
      },
    );
}

/** Longer ones are cut, so that a mail made for it cannot keep seien busy. */
const longestHeader = 10_000;

/** The people in a header such as `"Sato, Hanako" <hanako@example.com>, taro@example.com`. */
export function peopleIn(header: string): Person[] {
  const parts =
    header.slice(0, longestHeader).match(/(?:"(?:\\.|[^"\\])*"|\([^)]*\)|<[^>]*>|[^,"(<])+/g) ?? [];

  return parts.flatMap((part) => {
    const angled = /<([^<>]*)>\s*$/.exec(part.trim());
    const address = (angled?.[1] ?? part.replaceAll(/\([^)]*\)/g, "")).trim().toLowerCase();

    if (!/^[^\s@]+@[^\s@]+$/.test(address)) {
      return [];
    }

    const name = angled
      ? part
          .slice(0, part.lastIndexOf("<"))
          .trim()
          .replace(/^"(.*)"$/s, "$1")
          .replaceAll(/\\(.)/g, "$1")
      : "";

    return [{ name: decodeWords(name).trim(), address }];
  });
}

/** Gmail's own sorting. What lands there was sent to many, or by a program. */
const sortedAway = [
  "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL",
  "CATEGORY_UPDATES",
  "CATEGORY_FORUMS",
];
const nobody =
  /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|mailer-daemon|postmaster|bounces?)\b/;

/** Finds the values of a header, in the order of the mail. */
function headersOf({ payload }: Record<string, unknown>): (name: string) => string[] {
  const { headers } = (payload ?? {}) as { headers?: unknown };
  const all = (Array.isArray(headers) ? headers : []) as { name?: unknown; value?: unknown }[];

  return (name) =>
    all
      .filter((one) => String(one.name).toLowerCase() === name.toLowerCase())
      .map(({ value }) => String(value));
}

function toMail(
  message: Record<string, unknown>,
  { id, threadId }: Listed,
  own: boolean,
  account: string,
): Mail {
  const { internalDate, labelIds } = message;
  const headers = headersOf(message);
  const header = (name: string) => headers(name).join(", ");
  const labels = Array.isArray(labelIds) ? labelIds : [];
  const from = peopleIn(header("From"))[0] ?? { name: "", address: "" };
  const auto = header("Auto-Submitted").trim().toLowerCase();

  return {
    id,
    thread: threadId,
    at: new Date(Number(internalDate)),
    from,
    to: peopleIn(header("To")).map(({ address }) => address),
    cc: peopleIn(header("Cc")).map(({ address }) => address),
    subject: decodeWords(header("Subject")),
    own,
    machine:
      header("List-Id") !== "" ||
      header("List-Unsubscribe") !== "" ||
      /bulk|list|junk/i.test(header("Precedence")) ||
      (auto !== "" && auto !== "no") ||
      nobody.test(from.address) ||
      labels.some((label) => sortedAway.includes(String(label))),
    unread: labels.includes("UNREAD"),
    starred: labels.includes("STARRED"),
    newsletter: header("List-Unsubscribe") !== "",
    link: `https://mail.google.com/mail/?${new URLSearchParams({ authuser: account })}#all/${encodeURIComponent(threadId)}`,
  };
}

/**
 * Mail from Gmail. The access that seien asks for does not let Google hand out what a mail says, and
 * the few words Gmail shows next to a subject are not asked for.
 */
export function createGmail(google: Reader): MailSource {
  let held = new Map<string, Mail>();
  let account: string | undefined;

  async function list(labels: string[], most: number): Promise<Listed[]> {
    const address = new URL(`${root}/messages`);
    address.search = new URLSearchParams([
      ...labels.map((label) => ["labelIds", label]),
      ["maxResults", String(most)],
      ["fields", "messages(id,threadId)"],
    ]).toString();
    const { messages } = ((await google.read(address)) ?? {}) as { messages?: unknown };

    return (Array.isArray(messages) ? messages : []).filter(
      (one): one is Listed => typeof one?.id === "string" && typeof one.threadId === "string",
    );
  }

  /** The headers with these names, and nothing else of the mail; undefined when it is gone. */
  async function get(id: string, names: string[]): Promise<Record<string, unknown> | undefined> {
    const address = new URL(`${root}/messages/${encodeURIComponent(id)}`);
    address.search = new URLSearchParams([
      ["format", "metadata"],
      ...names.map((name) => ["metadataHeaders", name]),
      ["fields", "labelIds,internalDate,payload/headers"],
    ]).toString();

    try {
      return (await google.read(address)) as Record<string, unknown>;
    } catch (error) {
      // Deleted for good since it was listed.
      if (error instanceof GoogleError && error.status === 404) {
        return undefined;
      }

      throw error;
    }
  }

  async function whoAmI(): Promise<string> {
    const address = new URL(`${root}/profile`);
    address.search = new URLSearchParams({ fields: "emailAddress" }).toString();
    const { emailAddress } = ((await google.read(address)) ?? {}) as { emailAddress?: unknown };

    return String(emailAddress ?? "").toLowerCase();
  }

  return {
    async wayOut({ id }) {
      const message = await get(id, wayOutHeaders);

      return message && wayOutOf(headersOf(message));
    },

    async isGenuine({ id }) {
      const message = await get(id, ["Authentication-Results"]);

      return message !== undefined && isGenuine(headersOf(message));
    },

    forget() {
      held = new Map();
      account = undefined;
    },

    async read() {
      const mine = held;
      const me = (account ??= await whoAmI());
      const [sent, inbox, unopened, starred] = await Promise.all([
        list(["SENT"], mostOfSent),
        list(["INBOX"], mostOfInbox),
        list(["INBOX", "UNREAD"], mostOfInbox),
        list(["INBOX", "STARRED"], mostOfInbox),
      ]);
      const unread = new Set(unopened.map(({ id }) => id));
      const stars = new Set(starred.map(({ id }) => id));
      const ofUser = new Set(sent.map(({ id }) => id));
      const inOrder = [...sent.slice(0, sentFirst), ...inbox, ...sent.slice(sentFirst)];
      const listed = new Map(inOrder.map((one) => [one.id, one]));

      for (const id of mine.keys()) {
        if (!listed.has(id)) {
          mine.delete(id);
        }
      }

      const missing = [...listed.values()].filter(({ id }) => !mine.has(id));
      const now = missing.slice(0, atOnce);
      const gone = new Set<string>();

      await Promise.all(
        Array.from({ length: side }, async () => {
          for (let next = now.shift(); next; next = now.shift()) {
            try {
              const message = await get(next.id, wanted);

              if (message) {
                mine.set(next.id, toMail(message, next, ofUser.has(next.id), me));
              } else {
                gone.add(next.id);
              }
            } catch (error) {
              // The others need not go on.
              now.length = 0;
              throw error;
            }
          }
        }),
      );

      // These two change after the mail was looked at.
      const mails = [...mine.values()].map((mail) => ({
        ...mail,
        unread: unread.has(mail.id),
        starred: stars.has(mail.id),
      }));
      const left = missing.filter(({ id }) => !mine.has(id) && !gone.has(id));
      const senders = mails.filter(({ own }) => own).map(({ from }) => from.address);

      return {
        own: [...new Set([me, ...senders])].filter(Boolean),
        mails,
        unsure: left.filter(({ id }) => ofUser.has(id)).map(({ threadId }) => threadId),
        complete: left.length === 0,
      };
    },
  };
}
