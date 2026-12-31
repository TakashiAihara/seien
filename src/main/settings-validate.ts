import {
  type ConnectionUpdate,
  maxFactLength,
  maxInstructionsLength,
} from "../shared/settings-api";
import { endpointProblem } from "./endpoint";
import { defaultLlmModel, defaultLlmUrl, serverAddress } from "./llm";

function describe(what: string, url: string): string | undefined {
  switch (endpointProblem(url)) {
    case "invalid":
      return `The ${what} address is not a valid URL.`;
    case "scheme":
      return `The ${what} address must start with https:// or http://.`;
    case "insecure":
      return `The ${what} address must start with https:// outside your own network.`;
    case undefined:
      return undefined;
  }
}

/** Checks what the user typed; returns a message for the first problem, or undefined. */
export function validateUpdate(update: ConnectionUpdate): string | undefined {
  const kaneoUrl = update.kaneoUrl.trim();

  if (kaneoUrl === "") {
    if ((update.keys.kaneo ?? "").trim() !== "") {
      return "Enter the kaneo address.";
    }
  } else {
    const problem = describe("kaneo", kaneoUrl);

    if (problem !== undefined) {
      return problem;
    }

    if (update.kaneoProjectId.trim() === "") {
      return "Enter the kaneo project ID.";
    }
  }

  const llmUrl = serverAddress(update.llmUrl, update.llmApi);

  if (update.llmApi === "openai" && ["", serverAddress(defaultLlmUrl, "openai")].includes(llmUrl)) {
    return "Enter the address of the server with the OpenAI-compatible API.";
  }

  const llmProblem = describe("model server's", llmUrl);

  if (llmProblem !== undefined) {
    return llmProblem;
  }

  if (llmUrl !== defaultLlmUrl && ["", defaultLlmModel].includes(update.llmModel.trim())) {
    return "Enter the name of the model on your server.";
  }

  if (update.instructions.trim().length > maxInstructionsLength) {
    return `The instructions can have at most ${maxInstructionsLength} characters.`;
  }

  if (update.memory.add.some((fact) => fact.trim().length > maxFactLength)) {
    return `Each thing to remember can have at most ${maxFactLength} characters.`;
  }

  if (update.looks && update.looksAt.every((app) => app.trim() === "")) {
    return "Enter the apps seien may look at, one per line.";
  }

  const problem = describe("decision model", update.deciderUrl.trim());

  if (problem !== undefined) {
    return problem;
  }

  if (
    !Number.isInteger(update.intervalMinutes) ||
    update.intervalMinutes < 1 ||
    update.intervalMinutes > 24 * 60
  ) {
    return "The interval must be a whole number of minutes from 1 to 1440.";
  }

  if (
    !Number.isInteger(update.togetherMinutes) ||
    update.togetherMinutes < 1 ||
    update.togetherMinutes > 240
  ) {
    return "The time to work together must be a whole number of minutes from 1 to 240.";
  }

  return undefined;
}
