import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Everything seien did for one question: from what set it off to how the user's answer ended. */
export type Episode = {
  record(type: string, data?: Record<string, unknown>): void;
  /**
   * A fetch that records each request and its answer in full, except for headers, which carry keys.
   * With `omitReads`, the body of a successful GET is left out and only its size is recorded.
   */
  fetch(service: string, options?: { omitReads?: boolean }): Fetch;
};

export type ActivityLog = {
  /** Records something that belongs to no question, such as the app starting. */
  record(type: string, data?: Record<string, unknown>): void;
  episode(): Episode;
};

/** Where finished lines go. */
export type LogSink = (line: string, now: Date) => void;

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

/** The user's local date, which names the file of the day. */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The user's local time with its offset, so that the log reads like their clock. */
export function localTime(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const zone = `${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

  return `${localDay(date)}T${time}.${pad(date.getMilliseconds(), 3)}${zone}`;
}

/** The parts of an error worth reading later. Other fields may hold request headers. */
function describeError(error: unknown, depth = 0): unknown {
  if (!(error instanceof Error)) {
    return String(error);
  }

  const { status, code } = error as { status?: unknown; code?: unknown };

  return {
    name: error.name,
    message: error.message,
    ...(typeof status === "number" ? { status } : {}),
    ...(typeof code === "string" ? { code } : {}),
    ...(error.stack === undefined ? {} : { stack: error.stack }),
    ...(error.cause === undefined || depth >= 3
      ? {}
      : { cause: describeError(error.cause, depth + 1) }),
  };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Keeps a full record of what seien did, one JSON object per line. `secrets` are the keys in use:
 * wherever one turns up, also inside an error or an echoed answer, `[key]` is written instead.
 * Recording never fails the work it describes.
 */
export function createActivityLog(options: {
  sink: LogSink;
  secrets: () => (string | undefined)[];
  now?: () => Date;
}): ActivityLog {
  const now = options.now ?? (() => new Date());
  /** Also holds keys that were replaced since, because a request that used one may still end. */
  const known = new Set<string>();
  // Tells the episodes of two runs on the same day apart.
  const run = Date.now().toString(36);
  let episodes = 0;

  function learnSecrets(): void {
    for (const secret of options.secrets()) {
      if (secret) {
        known.add(secret);
      }
    }
  }

  function redact(text: string): string {
    // An address can carry a user name and password in front of its host.
    let clean = text.replace(/\/\/[^\s/@"]+@/g, "//[key]@");

    // The longest first, in case one key contains another.
    for (const secret of [...known].sort((a, b) => b.length - a.length)) {
      clean = clean.replaceAll(secret, "[key]");
    }

    return clean;
  }

  function write(episode: string | undefined, type: string, data: Record<string, unknown>): void {
    try {
      learnSecrets();
      const at = now();
      const line = JSON.stringify(
        { at: localTime(at), ...(episode === undefined ? {} : { episode }), type, ...data },
        (_key, value: unknown) => {
          if (typeof value === "string") {
            return redact(value);
          }

          // What this returns is visited in turn, so the texts inside are redacted too.
          return value instanceof Error ? describeError(value) : value;
        },
      );
      options.sink(line, at);
    } catch (error) {
      console.warn("Failed to write the activity log", error);
    }
  }

  return {
    record: (type, data = {}) => write(undefined, type, data),

    episode() {
      const id = `${run}-${++episodes}`;
      // The keys this episode may use, even if the user replaces them before it ends.
      learnSecrets();

      const record: Episode["record"] = (type, data = {}) => write(id, type, data);

      return {
        record,

        fetch(service, { omitReads = false } = {}) {
          return async (input, init) => {
            const started = Date.now();
            const method = init?.method ?? "GET";
            const request = {
              service,
              method,
              url: String(input),
              ...(typeof init?.body === "string" ? { request: parsed(init.body) } : {}),
            };
            let response: Response;

            try {
              response = await fetch(input, init);
            } catch (error) {
              record("exchange", { ...request, ms: Date.now() - started, error });
              throw error;
            }

            try {
              const text = await response.clone().text();
              record("exchange", {
                ...request,
                ms: Date.now() - started,
                status: response.status,
                ...(omitReads && method === "GET" && response.ok
                  ? { responseBytes: Buffer.byteLength(text) }
                  : { response: parsed(text) }),
              });
            } catch (error) {
              // The caller meets the same failure when it reads the answer.
              record("exchange", {
                ...request,
                ms: Date.now() - started,
                status: response.status,
                error,
              });
            }

            return response;
          };
        },
      };
    },
  };
}

const dayFile = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

/** Deletes the oldest days until the rest fits in `maxBytes`. The newest day always stays. */
function prune(directory: string, maxBytes: number): void {
  const newestFirst = readdirSync(directory)
    .filter((name) => dayFile.test(name))
    .sort()
    .reverse();
  let total = 0;

  for (const [index, name] of newestFirst.entries()) {
    const file = join(directory, name);
    total += statSync(file).size;

    if (index > 0 && total > maxBytes) {
      rmSync(file, { force: true });
    }
  }
}

/** Writes lines to one file per local day in `directory`, readable only by the user. */
export function createDailyFiles(directory: string, maxBytes: number): LogSink {
  let day: string | undefined;

  return (line, now) => {
    const today = localDay(now);

    if (today !== day) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    }

    appendFileSync(join(directory, `${today}.jsonl`), `${line}\n`, { mode: 0o600 });

    if (today !== day) {
      day = today;
      prune(directory, maxBytes);
    }
  };
}
