import { statSync } from "node:fs";
import { isAbsolute } from "node:path";

import { plainName } from "./identity";
import {
  type ConnectionUpdate,
  maxInstructionsLength,
  maxNameLength,
} from "../shared/settings-api";
import { isClock } from "./diary";
import { endpointProblem } from "./endpoint";
import { inHours } from "./quiet";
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

  if ([...plainName(update.name)].length > maxNameLength) {
    return `The avatar's name can have at most ${maxNameLength} characters.`;
  }

  if (update.instructions.trim().length > maxInstructionsLength) {
    return `The instructions can have at most ${maxInstructionsLength} characters.`;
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

  if (!isClock(update.diaryAt)) {
    return "Enter the time for the diary, such as 21:00.";
  }

  const { quietFrom: from, quietTo: to } = update;

  if (from !== "" || to !== "") {
    if (!isClock(from) || !isClock(to) || from === to) {
      return "Enter when the quiet hours begin and end, or leave both empty.";
    }

    if (update.diary && inHours({ from, to }, update.diaryAt)) {
      return "The time for the diary is within the quiet hours, so seien would never offer it.";
    }
  }

  const folder = update.diaryFolder.trim();

  if (folder !== "" && !isFolder(folder)) {
    return "The folder for the diary does not exist.";
  }

  return undefined;
}

function isFolder(path: string): boolean {
  return isAbsolute(path) && statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}
