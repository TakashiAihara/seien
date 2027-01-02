import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Recorded = {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: unknown;
};

export type Fake = {
  url: string;
  requests: Recorded[];
  close(): Promise<void>;
};

type Handler = (request: Recorded) => { status: number; body: unknown };

async function start(handler: Handler): Promise<Fake> {
  const requests: Recorded[] = [];
  const server: Server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      let body: unknown = undefined;

      try {
        body = text === "" ? undefined : JSON.parse(text);
      } catch {
        body = text;
      }

      const request = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body };
      requests.push(request);
      const answer = handler(request);
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export type BoardTask = {
  id: string;
  title: string;
  priority: string;
  dueDate?: string | null;
  description?: string | null;
};

/** A kaneo API with one project: open tasks in "to-do" and a final "done" column. */
export function fakeKaneo(options: {
  apiKey: string;
  tasks: BoardTask[];
  failing?: boolean;
}): Promise<Fake> {
  return start((request) => {
    if (options.failing) {
      return { status: 500, body: { message: "down" } };
    }

    if (request.headers["x-api-key"] !== options.apiKey) {
      return { status: 401, body: { message: "bad key" } };
    }

    if (request.method === "GET" && request.path.startsWith("/api/task/tasks/p1")) {
      return {
        status: 200,
        body: {
          data: {
            columns: [
              {
                id: "to-do",
                slug: "to-do",
                name: "To Do",
                isFinal: false,
                position: 0,
                tasks: options.tasks.map((task) => ({
                  description: null,
                  dueDate: null,
                  ...task,
                  status: "to-do",
                })),
              },
              { id: "done", slug: "done", name: "Done", isFinal: true, position: 3, tasks: [] },
            ],
          },
          pagination: { total: options.tasks.length, page: 1, pageSize: 100, totalPages: 1 },
        },
      };
    }

    if (request.method === "PUT" && request.path.startsWith("/api/task/status/")) {
      return { status: 200, body: {} };
    }

    if (request.method === "POST" && request.path.startsWith("/api/comment/")) {
      return { status: 200, body: {} };
    }

    return { status: 404, body: { message: "not found" } };
  });
}

/**
 * The Messages endpoint of the Claude API, answering every request with the same line. When the user
 * says something with `told` of a call in it, it first makes that call.
 */
export function fakeClaude(
  line: string,
  ...known: { told: string; name: string; input: unknown }[]
): Promise<Fake> {
  return start((request) => {
    if (request.method !== "POST" || !request.path.startsWith("/v1/messages")) {
      return { status: 404, body: {} };
    }

    const { messages } = request.body as { messages: { content: unknown }[] };
    const told = messages.at(-1)?.content;
    const call = known.find((one) => typeof told === "string" && told.includes(one.told));

    return {
      status: 200,
      body: {
        id: "msg_fake",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: call
          ? [{ type: "tool_use", id: "toolu_fake", name: call.name, input: call.input }]
          : [{ type: "text", text: line }],
        stop_reason: call ? "tool_use" : "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    };
  });
}

/**
 * A /v1/systemone decision API that always answers its questions the same way. `mail` answers the
 * question about a mail by its subject.
 */
export function fakeDecider(
  choices: Record<string, string>,
  mail?: Record<string, string>,
): Promise<Fake> {
  return start(({ body }) => {
    const { state, questions } = body as { state: string; questions: object };
    const all =
      mail && "mail" in questions
        ? { mail: mail[(JSON.parse(state) as { mail: { subject: string } }).mail.subject]! }
        : choices;

    return {
      status: 200,
      body: {
        answers: Object.fromEntries(
          Object.entries(all).map(([name, choice]) => [name, { choice, confidence: 0.9 }]),
        ),
      },
    };
  });
}

/** Google's token and calendar addresses, for a user with these appointments. */
export type FakeMail = { labels: string[]; at: Date; headers: Record<string, string> };

export function fakeGoogle({
  appointments = [],
  mails = {},
}: {
  appointments?: { title?: string; start: Date; end: Date }[];
  /** By their ids. Two mails whose ids start alike, up to a dash, are of one thread. */
  mails?: Record<string, FakeMail>;
}): Promise<Fake> {
  return start(({ path }) => {
    if (path.startsWith("/token")) {
      return {
        status: 200,
        body: {
          access_token: "google-access",
          refresh_token: "google-refresh",
          expires_in: 3600,
          scope:
            "https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/gmail.metadata",
        },
      };
    }

    if (path.startsWith("/calendar/v3/users/me/calendarList")) {
      return {
        status: 200,
        body: {
          items: [
            { id: "team@example.com", summary: "Team" },
            { id: "me@example.com", summary: "My calendar", primary: true },
          ],
        },
      };
    }

    if (path.startsWith("/gmail/")) {
      const { pathname, searchParams } = new URL(path, "http://localhost");

      if (pathname.endsWith("/profile")) {
        return { status: 200, body: { emailAddress: "me@example.com" } };
      }

      if (pathname.endsWith("/messages")) {
        const wanted = searchParams.getAll("labelIds");
        const messages = Object.entries(mails)
          .filter(([, { labels }]) => wanted.every((label) => labels.includes(label)))
          .map(([id]) => ({ id, threadId: id.split("-")[0] }));
        return { status: 200, body: { messages } };
      }

      const mail = mails[pathname.split("/").at(-1)!];
      return mail
        ? {
            status: 200,
            body: {
              labelIds: mail.labels,
              internalDate: String(mail.at.getTime()),
              payload: {
                headers: Object.entries(mail.headers).map(([name, value]) => ({ name, value })),
              },
            },
          }
        : { status: 404, body: {} };
    }

    const time = (at: Date) => ({ dateTime: at.toISOString() });
    return {
      status: 200,
      body: {
        items: appointments.map(({ title, start, end }) => ({
          summary: title,
          start: time(start),
          end: time(end),
        })),
      },
    };
  });
}
