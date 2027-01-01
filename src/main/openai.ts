import type Anthropic from "@anthropic-ai/sdk";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What the server said instead of an answer. */
export class ServerError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ServerError";
  }
}

/**
 * The part of the address in front of `/chat/completions`. Services keep it under different paths,
 * so only an address without any path gets the usual `/v1`.
 */
export function openaiAddress(url: string): string {
  const base = url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/, "");

  return /^https?:\/\/[^/]+$/i.test(base) ? `${base}/v1` : base;
}

type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type Message =
  | { role: "system" | "user"; content: string | Part[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** One message of the Messages API as the messages chat completions have for the same. */
function toChat({ role, content }: Anthropic.Beta.BetaMessageParam): Message[] {
  const assistant = role === "assistant";

  if (typeof content === "string") {
    return [{ role: assistant ? "assistant" : "user", content }];
  }

  let text = "";
  const calls: ToolCall[] = [];
  const results: Message[] = [];
  const pictures: Part[] = [];

  const picture = (block: Anthropic.Beta.BetaImageBlockParam) => {
    if (block.source.type === "base64") {
      const url = `data:${block.source.media_type};base64,${block.source.data}`;
      pictures.push({ type: "image_url", image_url: { url } });
    }
  };

  for (const block of content ?? []) {
    if (block.type === "text") {
      text += block.text;
    } else if (block.type === "tool_use") {
      const { id, name, input } = block;
      calls.push({ id, type: "function", function: { name, arguments: JSON.stringify(input) } });
    } else if (block.type === "tool_result") {
      let result = typeof block.content === "string" ? block.content : "";

      // The answer to a tool can only be text there, so its picture follows as the user's.
      for (const part of Array.isArray(block.content) ? block.content : []) {
        if (part.type === "text") {
          result += part.text;
        } else if (part.type === "image") {
          picture(part);
        }
      }

      results.push({ role: "tool", tool_call_id: block.tool_use_id, content: result });
    } else if (block.type === "image") {
      picture(block);
    }
  }

  if (assistant) {
    return [
      {
        role: "assistant",
        content: text || null,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      },
    ];
  }

  if (pictures.length > 0) {
    const words: Part[] = text ? [{ type: "text", text }] : [];

    return [...results, { role: "user", content: [...pictures, ...words] }];
  }

  return [...results, ...(text ? [{ role: "user" as const, content: text }] : [])];
}

function inputOf(written: unknown): unknown {
  if (typeof written !== "string") {
    return written ?? {};
  }

  try {
    return JSON.parse(written);
  } catch {
    return {};
  }
}

/** An answer in the shape of the Messages API, as far as seien reads it. */
export type Answer = {
  content: (Anthropic.Beta.BetaTextBlock | Anthropic.Beta.BetaToolUseBlock)[];
  stop_reason: "end_turn" | "tool_use" | "refusal";
};

function toAnswer(body: unknown): Answer {
  const choice = (body as { choices?: unknown[] } | null)?.choices?.[0] as
    | {
        finish_reason?: unknown;
        message?: { content?: unknown; refusal?: unknown; tool_calls?: unknown };
      }
    | undefined;
  const message = choice?.message;

  if (!message) {
    throw new ServerError(200, "The server answered without a message");
  }

  const text =
    typeof message.content === "string"
      ? message.content
      : Array.isArray(message.content)
        ? message.content.map((part: { text?: unknown } | null) => part?.text ?? "").join("")
        : "";
  const calls = (Array.isArray(message.tool_calls) ? message.tool_calls : []) as {
    id?: unknown;
    function?: { name?: unknown; arguments?: unknown };
  }[];
  const refused =
    choice.finish_reason === "content_filter" ||
    (typeof message.refusal === "string" && message.refusal !== "");

  return {
    content: [
      ...(text ? [{ type: "text" as const, text, citations: null }] : []),
      ...calls.map((call, index) => ({
        type: "tool_use" as const,
        // Some servers leave it out; it only has to match the result sent back.
        id: typeof call.id === "string" && call.id !== "" ? call.id : `call_${index}`,
        name: String(call.function?.name ?? ""),
        input: inputOf(call.function?.arguments),
      })),
    ],
    stop_reason: refused ? "refusal" : calls.length > 0 ? "tool_use" : "end_turn",
  };
}

/** Sends a prompt to a server with the chat completions API that OpenAI's service has. */
export async function complete(options: {
  url: string;
  apiKey: string | undefined;
  model: string;
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  tools?: Anthropic.Beta.BetaTool[] | undefined;
  timeout: number;
  fetch?: Fetch | undefined;
}): Promise<Answer> {
  const { url, apiKey, model, system, messages, tools } = options;
  const response = await (options.fetch ?? fetch)(`${url}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    // No limit on the length: servers disagree on its name, and some refuse the other one.
    body: JSON.stringify({
      model,
      // The default of the API, but some servers stream unless they are told not to.
      stream: false,
      messages: [{ role: "system", content: system }, ...messages.flatMap(toChat)],
      ...(tools
        ? {
            tools: tools.map(({ name, description, input_schema: parameters }) => ({
              type: "function",
              function: { name, description, parameters },
            })),
          }
        : {}),
    }),
    redirect: "error",
    signal: AbortSignal.timeout(options.timeout),
  });
  const text = await response.text();
  let body: unknown;

  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }

  // OpenRouter reports some failures of the model behind it with status 200.
  const error = (body as { error?: unknown } | null | undefined)?.error;

  if (!response.ok || error) {
    const { message, code } = (typeof error === "object" && error !== null ? error : {}) as {
      message?: unknown;
      code?: unknown;
    };

    throw new ServerError(
      response.ok ? (typeof code === "number" ? code : 500) : response.status,
      typeof message === "string"
        ? message
        : typeof error === "string"
          ? error
          : text.slice(0, 300) || `The server answered ${response.status}`,
      typeof code === "string" ? code : undefined,
    );
  }

  return toAnswer(body);
}
