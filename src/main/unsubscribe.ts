/** How a newsletter can be stopped, as its sender says in the headers of each issue. */
export type WayOut =
  /** One request, which nobody has to confirm (RFC 8058). */
  | { kind: "one-click"; address: string }
  /** A page on which the user goes on. */
  | { kind: "page"; address: string }
  /** Only by writing a mail. Gmail has a button of its own for that. */
  | { kind: "mail" };

type Headers = (name: string) => string[];

/** Gmail writes what it checked into a header of its own, above any that came with the mail. */
function checkedByGmail(headers: Headers): string | undefined {
  const [first] = headers("Authentication-Results");

  return first && /^\s*mx\.google\.com\s*;/i.test(first) ? first : undefined;
}

/** Whether Gmail confirmed that the mail comes from the domain it names. */
export const isGenuine = (headers: Headers): boolean =>
  /\bdmarc=pass\b/i.test(checkedByGmail(headers) ?? "");

/** The domains whose signature holds. */
const signers = (checked: string): string[] =>
  [...checked.matchAll(/\bdkim=pass\b[^;]*?\bheader\.(?:i=[^@\s;]*@|d=)([\w.-]+)/gi)].map(
    ([, domain]) => domain!.toLowerCase(),
  );

/** Whether one of the signatures that hold covers both headers, so that nobody else added them. */
function isSigned(headers: Headers, domains: string[]): boolean {
  return headers("DKIM-Signature").some((signature) => {
    const tags = new Map(
      signature.split(";").map((tag): [string, string] => {
        const at = tag.indexOf("=");

        return [tag.slice(0, at).trim().toLowerCase(), tag.slice(at + 1).replaceAll(/\s+/g, "")];
      }),
    );
    const covered = (tags.get("h") ?? "").toLowerCase().split(":");

    return (
      domains.includes((tags.get("d") ?? "").toLowerCase()) &&
      covered.includes("list-unsubscribe") &&
      covered.includes("list-unsubscribe-post")
    );
  });
}

/**
 * An address on the open web, going by its name. What a mail says must not reach into the user's own
 * network. A public name can still lead there, and then only a server with a certificate for that
 * name would be heard.
 */
function onTheWeb(text: string): string | undefined {
  const url = URL.parse(text);

  return url &&
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    // A name with a dot that is no number: neither this computer nor an address in a network.
    /^(?:[a-z\d_-]+\.)+[a-z][a-z\d-]+$/i.test(url.hostname) &&
    !/\.(?:local|localhost|internal|lan|home|arpa|test|invalid)$/i.test(url.hostname)
    ? url.href
    : undefined;
}

/**
 * Undefined when there is none, and when Gmail could not confirm that the mail comes from the domain
 * it names: to answer such a mail in any way only tells its sender that somebody is there.
 */
export function wayOutOf(headers: Headers): WayOut | undefined {
  const checked = checkedByGmail(headers);

  if (!checked || !isGenuine(headers)) {
    return undefined;
  }

  const ways = [
    ...headers("List-Unsubscribe")
      .join(",")
      .matchAll(/<([^<>]*)>/g),
  ].map(([, way]) => way!.replaceAll(/\s+/g, ""));
  const [address] = ways.map(onTheWeb).filter((way) => way !== undefined);

  if (address) {
    const oneClick = headers("List-Unsubscribe-Post").some((value) =>
      /^\s*List-Unsubscribe=One-Click\s*$/i.test(value),
    );

    return {
      kind: oneClick && isSigned(headers, signers(checked)) ? "one-click" : "page",
      address,
    };
  }

  return ways.some((way) => /^mailto:/i.test(way)) ? { kind: "mail" } : undefined;
}

/** Sends the one request. False when the sender did not take it. */
export async function unsubscribe(
  address: string,
  send: (input: string, init: RequestInit) => Promise<Response> = (input, init) =>
    fetch(input, init),
): Promise<boolean> {
  const response = await send(address, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
    credentials: "omit",
    // The standard forbids one, and it could lead anywhere.
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  await response.body?.cancel();

  return response.ok;
}
