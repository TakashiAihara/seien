import { complete } from "../../src/main/openai";
import { describe, expect, test } from "bun:test";
import { readMoment } from "../../src/main/decider";
import { failureOf, pickMoment, serverAddress, writeAsk, writeReply } from "../../src/main/llm";

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

/** A server that gives these answers in order, and what it was sent. */
function server(...answers: (object | Response)[]) {
  const sent: Sent[] = [];

  return {
    sent,
    fetch: async (url: string, init?: RequestInit) => {
      sent.push({
        url,
        headers: init?.headers as Record<string, string>,
        body: JSON.parse(String(init?.body)),
      });
      const answer = answers.shift()!;

      return answer instanceof Response ? answer : Response.json(answer);
    },
  };
}

const says = (content: string) => ({ choices: [{ finish_reason: "stop", message: { content } }] });
const calls = (...uses: [name: string, args: string, id?: string][]) => ({
  choices: [
    {
      finish_reason: "tool_calls",
      message: {
        content: null,
        tool_calls: uses.map(([name, args, id]) => ({
          ...(id ? { id } : {}),
          type: "function",
          function: { name, arguments: args },
        })),
      },
    },
  ],
});
const base = { api: "openai" as const, url: "https://own/v1", model: "m" };
const talk = { ...base, history: [], text: "hi", context: "ctx" };

test("serverAddress keeps the path a service has, and adds /v1 to a bare address", () => {
  for (const [given, expected] of [
    ["http://localhost:11434", "http://localhost:11434/v1"],
    ["http://localhost:11434/", "http://localhost:11434/v1"],
    ["https://api.openai.com/v1/", "https://api.openai.com/v1"],
    ["https://openrouter.ai/api/v1/chat/completions", "https://openrouter.ai/api/v1"],
    ["https://g.example/v1beta/openai", "https://g.example/v1beta/openai"],
    ["", ""],
  ] as const) {
    expect(serverAddress(given, "openai")).toBe(expected);
  }
});

test("asks for the line with the instructions first, and drops a model's thinking", async () => {
  const { sent, fetch } = server(says("<think>hm</think> Go!"));
  const task = {
    id: "t",
    title: "Taxes",
    description: null,
    priority: "none" as const,
    dueDate: null,
    order: 0,
  };
  const line = await writeAsk({
    ...base,
    apiKey: "k",
    instructions: "Be a pirate",
    fetch,
    task,
    locale: "en",
    now: new Date(),
  });

  expect(line).toBe("Go!");
  expect(sent[0]!.url).toBe("https://own/v1/chat/completions");
  expect(sent[0]!.headers.authorization).toBe("Bearer k");
  const messages = sent[0]!.body.messages as { role: string; content: string }[];
  expect(messages.map((message) => message.role)).toEqual(["system", "user"]);
  expect(messages[0]!.content).toContain("Be a pirate");
  expect(messages[1]!.content).toContain("Taxes");
});

test("sends no key when there is none", async () => {
  const { sent, fetch } = server(says("hello"));
  await writeReply({ ...talk, fetch, notes: undefined });
  expect(sent[0]!.headers).not.toHaveProperty("authorization");
  expect(sent[0]!.body).not.toHaveProperty("tools");
});

test("lets the model change the memory with its tools, and answers each call", async () => {
  const { sent, fetch } = server(
    calls(["remember", '{"fact":"Likes tea"}', "c1"], ["forget", "not json"]),
    says("Noted!"),
  );
  const answer = await writeReply({
    ...talk,
    fetch,
    notes: { user: "- Likes coffee", self: "", days: "" },
  });

  expect(answer).toMatchObject({
    line: "Noted!",
    memory: [{ about: "user", add: ["Likes tea"], remove: [] }],
    tasks: [],
  });
  expect(sent[0]!.body.tools).toMatchObject([
    { type: "function", function: { name: "show_help" } },
    { type: "function", function: { name: "remember", parameters: { type: "object" } } },
    { type: "function", function: { name: "forget" } },
  ]);
  expect((sent[1]!.body.messages as object[]).slice(2)).toMatchObject([
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "c1", function: { name: "remember", arguments: '{"fact":"Likes tea"}' } },
        { id: "call_1", function: { name: "forget", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: "c1", content: "Remembered." },
    { role: "tool", tool_call_id: "call_1" },
  ]);
});

test("talks without the memory tools when the model cannot call any", async () => {
  const { sent, fetch } = server(
    Response.json({ error: { message: "m does not support tools" } }, { status: 400 }),
    says("Hi!"),
  );
  const answer = await writeReply({ ...talk, fetch, notes: { user: "", self: "", days: "" } });
  expect(answer.line).toBe("Hi!");
  expect(sent[1]!.body).not.toHaveProperty("tools");
  expect(JSON.stringify(sent[1]!.body)).not.toContain("Call remember");
});

describe("failures", () => {
  const failing = async (answer: object | Response) => {
    try {
      await writeReply({ ...talk, fetch: server(answer).fetch, notes: undefined });
    } catch (error) {
      return failureOf(error).reason;
    }

    return "none";
  };
  const status = (code: number, error: object = { message: "no" }) =>
    Response.json({ error }, { status: code });

  test("are told apart as far as the user can do something about them", async () => {
    expect(await failing(status(401))).toBe("key");
    expect(await failing(status(404))).toBe("model");
    expect(await failing(status(429))).toBe("busy");
    expect(await failing(status(429, { message: "q", code: "insufficient_quota" }))).toBe("limit");
    expect(await failing(status(402))).toBe("limit");
    expect(await failing(new Response("<html>", { status: 502 }))).toBe("busy");
    expect(await failing(new Response("<html>"))).toBe("other");
    expect(await failing({ error: { message: "no credits", code: 402 } })).toBe("limit");
    expect(await failing({ choices: [{ message: { refusal: "I can't" } }] })).toBe("other");
    expect(await failing(says(""))).toBe("other");
  });

  test("include a server that is not there or does not answer in time", () => {
    expect(failureOf(new TypeError("fetch failed")).reason).toBe("unreachable");
    expect(failureOf(new DOMException("t", "TimeoutError")).reason).toBe("slow");
  });
});

test("reads the moment from what a model wrote", async () => {
  expect(readMoment('Not {"moment":"ask"}... so {"moment": "wait"}').ask).toBe(false);
  expect(() => readMoment("maybe")).toThrow();

  const { sent, fetch } = server(says('```json\n{"moment":"ask"}\n```'));
  const verdict = await pickMoment({
    ...base,
    fetch,
    instructions: "Be a pirate",
    moment: { openTasks: 1 } as never,
  });
  expect(verdict).toEqual({ ask: true, choice: "ask", confidence: null });
  expect(JSON.stringify(sent[0]!.body)).not.toContain("pirate");
});

test("asks for one whole answer, because some servers stream when nothing is said about it", async () => {
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    const { stream } = JSON.parse(String(init?.body));

    return stream === false
      ? Response.json({ choices: [{ message: { content: "Go!" }, finish_reason: "stop" }] })
      : new Response('data: {"choices":[{"delta":{"content":"Go!"}}]}\n\ndata: [DONE]\n\n', {
          headers: { "content-type": "text/event-stream" },
        });
  }) as unknown as typeof globalThis.fetch;
  const answer = await complete({
    url: "https://own/v1",
    apiKey: undefined,
    model: "m",
    system: "s",
    messages: [{ role: "user", content: "hi" }],
    timeout: 1000,
    fetch,
  });
  expect(answer.content).toMatchObject([{ type: "text", text: "Go!" }]);
});
