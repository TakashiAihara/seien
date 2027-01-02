import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { GoogleStatus } from "../shared/settings-api";
import type { Cipher } from "./secrets";
import { readSealed, writeSealed } from "./sealed-file";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Google's page that makes a project and a client for one person in one step. Only that person can
 * sign in with it, so Google asks for no review. `ws` turns on the APIs of Calendar and Gmail.
 */
export const setupPage =
  "https://console.cloud.google.com/auth/overview/personal?apis=ws&clientType=desktop";

const signInPage = "https://accounts.google.com/o/oauth2/v2/auth";
const tokenAddress = "https://oauth2.googleapis.com/token";
const revokeAddress = "https://oauth2.googleapis.com/revoke";
const signInMs = 10 * 60_000;

/** What the user can let seien read. Each is asked for and given by itself. */
export type GoogleService = "calendar" | "mail";

const scopes: Record<GoogleService, string> = {
  // One scope for the calendars and their events: for two, Google shows boxes that start unticked.
  calendar: "https://www.googleapis.com/auth/calendar.readonly",
  // With this one, Google hands out no mail's text and no attachment.
  mail: "https://www.googleapis.com/auth/gmail.metadata",
};

/** What makes Google recognize this copy of seien. The user gets it from Google as a file. */
type Client = { id: string; secret?: string };
type Stored = {
  client?: Client;
  refreshToken?: string;
  services: GoogleService[];
  /** Google took the access back, so the user has to sign in again. */
  expired?: boolean;
};

/** What the avatar says once when Google took the access back. */
export const expiredWords = {
  ja: {
    line: "Google につながらなくなりました。もう一度つないでもらえますか？",
    button: "設定を開く",
  },
  en: {
    line: "I lost the connection to Google. Could you connect it again?",
    button: "Open settings",
  },
};

/** A failure in words for the user. */
export class GoogleError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** Google's own word for it, such as invalid_grant. */
    readonly reason?: string,
  ) {
    super(message);
    this.name = "GoogleError";
  }
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** Reads the file that Google offers for download. Its addresses are ignored, as the real ones are known. */
export function readClient(text: string): Client {
  let file: Record<string, Record<string, unknown> | undefined>;

  try {
    file = (JSON.parse(text) ?? {}) as typeof file;
  } catch {
    throw new GoogleError("This is not the JSON file that Google offers for download.");
  }

  const { installed, web } = file;

  if (installed && isText(installed.client_id)) {
    return {
      id: installed.client_id,
      ...(isText(installed.client_secret) ? { secret: installed.client_secret } : {}),
    };
  }

  throw new GoogleError(
    web
      ? "This file is for a web application. Make a client of the type Desktop app at Google."
      : "This is not the JSON file that Google offers for download.",
  );
}

/** What the file holds, as far as it can be used. */
function readStored(text: string): Stored {
  const { client, refreshToken, services, expired } = (JSON.parse(text) ?? {}) as Record<
    string,
    unknown
  >;
  const { id, secret } = (client ?? {}) as Record<string, unknown>;

  return {
    ...(isText(id) ? { client: { id, ...(isText(secret) ? { secret } : {}) } } : {}),
    ...(isText(refreshToken) ? { refreshToken } : {}),
    services: (Object.keys(scopes) as GoogleService[]).filter(
      (service) => Array.isArray(services) && services.includes(service),
    ),
    ...(expired === true ? { expired } : {}),
  };
}

export type Google = {
  status(): GoogleStatus;
  /** Whether the user lets seien read this. */
  allows(service: GoogleService): boolean;
  /** What to ask for when the user connects again: the same as before. */
  usual(): GoogleService[];
  /** Everything that must not appear in the log. */
  secrets(): string[];
  /** Takes the file from Google, and ends an earlier connection. */
  setClient(text: string): void;
  /** Has the user sign in and agree in their browser. A second call gives up the first. */
  connect(services: GoogleService[]): Promise<void>;
  /** Gives the access back. The client stays, because Google shows its secret only once. */
  disconnect(): Promise<void>;
  /** Reads JSON from one of Google's APIs. */
  read(address: URL): Promise<unknown>;
};

const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>seien</title><body style="font:16px system-ui;margin:4em auto;max-width:30em"><h1>${title}</h1><p>${text}</p>`;

function answer(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    "cache-control": "no-store",
    connection: "close",
  });
  response.end(body);
}

export function createGoogle(options: {
  /** Holds the client and the access. Encrypted where the system allows it. */
  file: string;
  cipher: Cipher;
  /** Opens the user's browser. */
  open: (address: string) => Promise<void>;
  fetch?: Fetch;
  now?: () => number;
}): Google {
  const send: Fetch = (input, init) => (options.fetch ?? fetch)(input, init);
  const now = options.now ?? Date.now;
  let stored: Stored = { services: [] };
  let unreadable = false;
  let access: { token: string; until: number } | undefined;
  let renewing: Promise<string> | undefined;
  let giveUp: (() => void) | undefined;
  /** Counts the changes of mind, so that a sign-in that was given up connects nothing. */
  let attempt = 0;
  /** The one that was a disconnect. */
  let left: number | undefined;

  try {
    const text = readSealed(options.file, options.cipher);

    if (text !== undefined) {
      stored = readStored(text);
    }
  } catch (error) {
    // Left as it is: a keyring that is only locked right now must not cost the user the connection.
    unreadable = true;
    console.warn("Failed to read the connection to Google", error);
  }

  function save(next: Stored): void {
    writeSealed(options.file, options.cipher, JSON.stringify(next));
    stored = next;
    unreadable = false;
    access = undefined;
    renewing = undefined;
  }

  async function post(address: string, form: Record<string, string>): Promise<Response> {
    try {
      return await send(address, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
        // What is sent here must not follow a redirect to another host.
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      console.warn("Failed to reach Google", error);
      throw new GoogleError("Google could not be reached. Check your connection and try again.");
    }
  }

  /** Ends access at Google. False, and a line in the console, when Google could not be told. */
  async function giveBack(refreshToken: string): Promise<boolean> {
    const response = await post(revokeAddress, { token: refreshToken }).catch(() => undefined);

    if (response && !response.ok) {
      console.warn(`Google answered ${response.status} when seien gave its access back`);
    }

    return response?.ok === true;
  }

  async function token(client: Client, form: Record<string, string>) {
    const response = await post(tokenAddress, {
      client_id: client.id,
      ...(client.secret ? { client_secret: client.secret } : {}),
      ...form,
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;

    if (!response.ok || !isText(body.access_token)) {
      const reason = isText(body.error) ? body.error : undefined;
      throw new GoogleError(
        `Google did not give access${reason ? ` (${reason})` : ""}.`,
        response.status,
        reason,
      );
    }

    const seconds = typeof body.expires_in === "number" ? body.expires_in : 0;

    return {
      // A minute less, so that it does not run out on the way.
      access: { token: body.access_token, until: now() + (seconds - 60) * 1000 },
      refreshToken: isText(body.refresh_token) ? body.refresh_token : undefined,
      scope: isText(body.scope) ? body.scope.split(" ") : [],
    };
  }

  async function renew(): Promise<string> {
    const held = stored;

    if (!held.client || !held.refreshToken) {
      throw new GoogleError("Google is not connected.");
    }

    try {
      const given = await token(held.client, {
        grant_type: "refresh_token",
        refresh_token: held.refreshToken,
      });

      if (held === stored) {
        access = given.access;
      }

      return given.access.token;
    } catch (error) {
      const reason = error instanceof GoogleError ? error.reason : undefined;

      // The user took the access back, or the client is gone. Asking again would not help.
      if (held === stored && (reason === "invalid_grant" || reason === "invalid_client")) {
        save({ client: held.client, services: held.services, expired: true });
      }

      throw error;
    }
  }

  function accessToken(): Promise<string> {
    if (access && access.until > now()) {
      return Promise.resolve(access.token);
    }

    if (!renewing) {
      const current = renew().finally(() => {
        if (renewing === current) {
          renewing = undefined;
        }
      });
      renewing = current;
    }

    return renewing;
  }

  /** Waits for the browser to come back from Google with a code, and has `take` use it. */
  async function signIn(
    client: Client,
    wanted: GoogleService[],
    take: (code: string, verifier: string, redirect: string) => Promise<void>,
  ): Promise<void> {
    const state = randomBytes(24).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    let redirect = "";
    let taken = false;

    const server: Server = createServer((request, response) => {
      const url = URL.parse(request.url ?? "/", "http://127.0.0.1");
      const code = url?.searchParams.get("code");

      // Anything else on this computer can knock here too, but it does not know the state.
      if (request.method !== "GET" || url?.pathname !== "/" || taken) {
        answer(response, 404, page("Nothing here", ""));
        return;
      }

      if (url.searchParams.get("state") !== state) {
        answer(response, 400, page("Not connected", "Start again from seien's settings."));
        return;
      }

      taken = true;

      if (!code) {
        const denied = url.searchParams.get("error") === "access_denied";
        const problem = denied
          ? "You did not agree at Google, so nothing was connected."
          : "Google did not let you sign in. Try again.";
        answer(response, 200, page("Not connected", problem));
        reject(new GoogleError(problem));
        return;
      }

      take(code, verifier, redirect).then(
        () => {
          answer(response, 200, page("Connected", "You can close this tab and go back to seien."));
          resolve();
        },
        (error: unknown) => {
          answer(response, 200, page("Not connected", "seien's settings tell you why."));
          reject(error);
        },
      );
    });
    const timer = setTimeout(
      () => reject(new GoogleError("You did not finish at Google in time. Try again.")),
      signInMs,
    );
    giveUp = () => reject(new GoogleError("You started again."));

    try {
      await new Promise<void>((listening, failed) => {
        server.once("error", failed);
        server.listen(0, "127.0.0.1", listening);
      });
      redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const address = new URL(signInPage);
      address.search = new URLSearchParams({
        client_id: client.id,
        redirect_uri: redirect,
        response_type: "code",
        scope: wanted.map((service) => scopes[service]).join(" "),
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        // Without these, Google may leave out the lasting access when the user has agreed before.
        access_type: "offline",
        prompt: "consent",
        state,
      }).toString();
      // Kept from counting as unhandled while the browser opens.
      promise.catch(() => {});
      await options.open(address.href);
      await promise;
    } finally {
      clearTimeout(timer);
      server.close();
    }
  }

  return {
    status() {
      if (unreadable) {
        return "unreadable";
      }

      if (!stored.client) {
        return "none";
      }

      return stored.refreshToken ? "connected" : stored.expired ? "expired" : "ready";
    },

    allows: (service) => stored.refreshToken !== undefined && stored.services.includes(service),

    usual: () => (stored.services.length > 0 ? [...stored.services] : ["calendar"]),

    secrets: () =>
      [stored.client?.secret, stored.refreshToken, access?.token].filter(
        (secret) => secret !== undefined,
      ),

    setClient(text) {
      const client = readClient(text);
      attempt += 1;
      giveUp?.();
      const former = stored;
      save({ client, services: [] });

      // Nothing here uses it any more. The same client gets new access instead, which giving this back
      // would end.
      if (former.refreshToken && former.client?.id !== client.id) {
        void giveBack(former.refreshToken);
      }
    },

    async connect(services) {
      const { client } = stored;

      if (!client) {
        throw new GoogleError("Choose the file from Google first.");
      }

      attempt += 1;
      const mine = attempt;
      giveUp?.();

      await signIn(client, services, async (code, verifier, redirect) => {
        const given = await token(client, {
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: redirect,
        });
        const allowed = services.filter((service) => given.scope.includes(scopes[service]));

        if (allowed.length === 0 || !given.refreshToken) {
          throw new GoogleError(
            "Google did not let seien read anything. Connect again, and tick the boxes at Google.",
          );
        }

        if (mine !== attempt) {
          // Giving it back ends all access of this client, so not while it is merely connecting anew.
          if (left === attempt || stored.client?.id !== client.id) {
            await giveBack(given.refreshToken);
          }

          throw new GoogleError("You changed the connection meanwhile. Connect again.");
        }

        save({ client, refreshToken: given.refreshToken, services: allowed });
        access = given.access;
      });
    },

    async disconnect() {
      attempt += 1;
      left = attempt;
      giveUp?.();
      const { client, refreshToken } = stored;
      save({ ...(client ? { client } : {}), services: [] });

      // seien has already forgotten it. Google forgets it too, if it can be reached.
      if (refreshToken) {
        if (!(await giveBack(refreshToken))) {
          throw new GoogleError(
            "Disconnected here, but Google could not be told. Remove seien in your Google account too.",
          );
        }
      }
    },

    async read(address) {
      const ask = async () =>
        send(address.href, {
          headers: { authorization: `Bearer ${await accessToken()}` },
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
      let response = await ask();

      // Taken back or run out early. Once more with a new one tells which.
      if (response.status === 401) {
        access = undefined;
        response = await ask();
      }

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new GoogleError(
          /SERVICE_DISABLED|accessNotConfigured/.test(body)
            ? `The ${address.hostname.startsWith("gmail.") ? "Gmail" : "Google Calendar"} API is off in your Google project. Turn it on there.`
            : `Google answered ${response.status}.`,
          response.status,
        );
      }

      return response.json();
    },
  };
}
