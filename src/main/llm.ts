import Anthropic from "@anthropic-ai/sdk";

import type { Locale } from "./coach";
import type { CoachTask } from "./tasks";

export const defaultLlmModel = "claude-opus-5-5";

const system = `You are seien, a small avatar that lives on the user's desktop. You never do tasks yourself. Your one job is to ask the user to do one task now and to cheer them on warmly and strongly, like a friend who believes in them.

Write one short message, at most two sentences, that names the task and encourages the user to start it now. Speak directly to the user. When the task has a due date, you may mention it. Do not offer help, steps, or advice, and do not use emoji or markdown. Output only the message.`;

const languages: Record<Locale, string> = {
  ja: "Write the message in natural, friendly Japanese, at most 80 characters.",
  en: "Write the message in natural, friendly English, at most 160 characters.",
};

export class LlmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmError";
  }
}

/** Builds the request content the model sees for one task. */
export function askPrompt(task: CoachTask, locale: Locale, now: Date): string {
  return JSON.stringify({
    instruction: languages[locale],
    now: now.toISOString(),
    task: {
      title: task.title,
      // Long descriptions add cost without changing the line much.
      description: task.description?.slice(0, 1000) ?? null,
      priority: task.priority,
      dueDate: task.dueDate,
    },
  });
}

/** Asks Claude for the line the avatar says when it asks for the task. */
export async function writeAsk(options: {
  apiKey: string;
  model: string;
  task: CoachTask;
  locale: Locale;
  now: Date;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
}): Promise<string> {
  const send = options.fetch;
  const client = new Anthropic({
    apiKey: options.apiKey,
    timeout: 60_000,
    maxRetries: 1,
    ...(send
      ? { fetch: (input, init) => send(input instanceof Request ? input.url : String(input), init) }
      : {}),
  });
  const response = await client.beta.messages.create({
    model: options.model,
    max_tokens: 16000,
    system,
    output_config: { effort: "low" },
    // When a safety check declines the request, the API retries it on another model instead of failing.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages: [{ role: "user", content: askPrompt(options.task, options.locale, options.now) }],
  });

  if (response.stop_reason === "refusal") {
    throw new LlmError("The model declined to write the line");
  }

  const text = response.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();

  if (text.length === 0) {
    throw new LlmError("The model returned no text");
  }

  return text.slice(0, 300);
}
