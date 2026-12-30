import {
  type Emotion,
  type Gesture,
  type Performance,
  emotions,
  gestures,
  isEmotion,
  isGesture,
} from "../shared/performance";
import type { CoachEvent, Locale } from "./coach";
import { endpointProblem } from "./endpoint";
import type { CoachTask } from "./tasks";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** TypeSafe's hosted endpoint. Any server with the same /v1/systemone API can stand in for it. */
export const defaultDeciderUrl = "https://api.typesafe.ai/v1/systemone";
export const defaultDeciderModel = "jev-latest";

const eventMeaning: Record<CoachEvent, string> = {
  ask: "The avatar is asking the user to do the task now.",
  done: "The user just said they finished the task.",
  later: "The user said they will do the task later.",
  nothing: "There is no task to ask for right now.",
  error: "Something went wrong, and the avatar is telling the user so.",
  talk: "The avatar is answering the user in a conversation.",
};

const emotionCriteria: Record<Emotion, string> = {
  neutral: "A calm, plain face",
  happy: "A bright smile: joy, pride in the user, warm encouragement",
  relaxed: "A soft, gentle smile: reassurance, patience, no pressure",
  surprised: "Wide eyes: being impressed or caught off guard",
  sad: "A sorry face: something went wrong",
};

const gestureCriteria: Record<Gesture, string> = {
  none: "Stay still",
  wave: "Wave a hand to get the user's attention in a friendly way",
  nod: "Nod to show understanding and acceptance",
  cheer: "Pump a fist to fire the user up and push them to start",
  celebrate: "Raise both arms and bounce to celebrate a finished task",
  bow: "Bow politely",
};

export const performanceQuestions = {
  emotion: {
    type: "choice",
    instructions:
      "A desktop avatar asks its user to do tasks and cheers them on. Given what just happened, pick the facial expression the avatar should show.",
    criteria: Object.fromEntries(emotions.map((e) => [e, emotionCriteria[e]])),
  },
  gesture: {
    type: "choice",
    instructions:
      "A desktop avatar asks its user to do tasks and cheers them on. Given what just happened, pick the one body motion the avatar should play.",
    criteria: Object.fromEntries(gestures.map((g) => [g, gestureCriteria[g]])),
  },
} as const;

export class DeciderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeciderError";
  }
}

export function performanceState(
  event: CoachEvent,
  task: CoachTask | undefined,
  line: string,
  locale: Locale,
): string {
  return JSON.stringify({
    event,
    meaning: eventMeaning[event],
    language: locale,
    avatar_says: line,
    task: task ? { title: task.title, priority: task.priority, dueDate: task.dueDate } : null,
  });
}

function choiceOf(answers: unknown, name: string): unknown {
  if (typeof answers !== "object" || answers === null) {
    return undefined;
  }

  const answer = (answers as Record<string, unknown>)[name];

  return typeof answer === "object" && answer !== null
    ? (answer as { choice?: unknown }).choice
    : undefined;
}

/** Asks a decision model (POST /v1/systemone) which expression and motion fit the moment. */
export async function decidePerformance(options: {
  url: string;
  model: string;
  apiKey: string | undefined;
  event: CoachEvent;
  task: CoachTask | undefined;
  line: string;
  locale: Locale;
  fetch?: Fetch;
}): Promise<Performance> {
  if (endpointProblem(options.url) !== undefined) {
    throw new DeciderError("The decision model address must be https, or http on your own network");
  }

  const headers: Record<string, string> = { "content-type": "application/json" };

  // A local server such as Wald needs no key.
  if (options.apiKey) {
    headers.authorization = `Bearer ${options.apiKey}`;
  }

  const response = await (options.fetch ?? fetch)(options.url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      state: performanceState(options.event, options.task, options.line, options.locale),
      model: options.model,
      questions: performanceQuestions,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });

  if (!response.ok) {
    throw new DeciderError(`The decision model answered ${response.status}`);
  }

  const body = (await response.json()) as { answers?: unknown };
  const emotion = choiceOf(body.answers, "emotion");
  const gesture = choiceOf(body.answers, "gesture");

  if (!isEmotion(emotion) || !isGesture(gesture)) {
    throw new DeciderError("The decision model answered outside the choices");
  }

  return { emotion, gesture };
}
