import { plainName } from "./identity";
import type { ConnectionUpdate } from "../shared/settings-api";
import { defaultDeciderModel, defaultDeciderUrl } from "./decider";
import { defaultDiaryAt } from "./diary";
import { ownCalendar } from "./google-calendar";
import { defaultLlmModel, defaultLlmUrl, serverAddress } from "./llm";
import { type KeyStore, type SecretName, secretNames } from "./secrets";
import type { CoachSettings } from "./settings";

export type Connections = { coach: CoachSettings; keys: KeyStore };

function hasKey(keys: KeyStore, name: SecretName): boolean {
  return keys.secrets[name] !== undefined || keys.unreadable[name] !== undefined;
}

function removeKey(keys: KeyStore, name: SecretName): void {
  delete keys.secrets[name];
  delete keys.unreadable[name];
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * The connections after the user saved the settings form, without changing the current ones. A saved
 * key belongs to the server it was entered for, so it never follows a change of address: throws with
 * a message for the user when kaneo needs its key again, and forgets the key of a model's server.
 */
export function updateConnections(current: Connections, update: ConnectionUpdate): Connections {
  const coach: CoachSettings = { ...current.coach };
  const keys: KeyStore = {
    secrets: { ...current.keys.secrets },
    unreadable: { ...current.keys.unreadable },
  };
  const kaneoUrl = update.kaneoUrl.trim();
  const deciderUrl = update.deciderUrl.trim();
  const typed = (name: SecretName) => (update.keys[name] ?? "").trim() !== "";

  if (kaneoUrl === "") {
    delete coach.kaneo;
    removeKey(keys, "kaneo");
  } else {
    if (
      coach.kaneo &&
      !sameOrigin(coach.kaneo.url, kaneoUrl) &&
      hasKey(keys, "kaneo") &&
      update.keys.kaneo !== null &&
      !typed("kaneo")
    ) {
      throw new Error("Enter the API key for the new kaneo address.");
    }

    coach.kaneo = { url: kaneoUrl, projectId: update.kaneoProjectId.trim() };
  }

  if (!sameOrigin(coach.decider?.url ?? defaultDeciderUrl, deciderUrl)) {
    removeKey(keys, "decider");
  }

  const llmUrl = serverAddress(update.llmUrl, update.llmApi);

  if (!sameOrigin(coach.llmUrl ?? defaultLlmUrl, llmUrl)) {
    removeKey(keys, "llm");
  }

  delete coach.llmUrl;
  delete coach.llmApi;

  if (update.llmApi === "openai") {
    coach.llmUrl = llmUrl;
    coach.llmApi = "openai";
  } else if (llmUrl !== defaultLlmUrl) {
    coach.llmUrl = llmUrl;
  }

  for (const name of secretNames) {
    const value = update.keys[name];

    if (value === null) {
      removeKey(keys, name);
    } else if (value.trim() !== "") {
      removeKey(keys, name);
      keys.secrets[name] = value.trim();
    }
  }

  coach.llmModel = update.llmModel.trim() || defaultLlmModel;
  const name = plainName(update.name);

  if (name === "") {
    delete coach.name;
  } else {
    coach.name = name;
  }

  const instructions = update.instructions.trim();

  if (instructions === "") {
    delete coach.instructions;
  } else {
    coach.instructions = instructions;
  }

  if (update.remembers) {
    delete coach.remembers;
  } else {
    coach.remembers = false;
  }

  if (update.decidesItself) {
    coach.decidesItself = true;
  } else {
    delete coach.decidesItself;
  }

  coach.decider = { url: deciderUrl, model: update.deciderModel.trim() || defaultDeciderModel };
  coach.intervalMinutes = update.intervalMinutes;

  if (update.strength === "normal") {
    delete coach.strength;
  } else {
    coach.strength = update.strength;
  }

  coach.togetherMinutes = update.togetherMinutes;

  if (update.quietFrom && update.quietTo) {
    coach.quietHours = { from: update.quietFrom, to: update.quietTo };
  } else {
    delete coach.quietHours;
  }

  if (update.looks) {
    coach.looks = true;
  } else {
    delete coach.looks;
  }

  const looksAt = [...new Set(update.looksAt.map((app) => app.trim()).filter(Boolean))];

  if (looksAt.length > 0) {
    coach.looksAt = looksAt;
  } else {
    delete coach.looksAt;
  }

  if (update.quietInCalls) {
    delete coach.quietInCalls;
  } else {
    coach.quietInCalls = false;
  }

  if (update.quietInAppointments) {
    delete coach.quietInAppointments;
  } else {
    coach.quietInAppointments = false;
  }

  if (update.tellsDay) {
    delete coach.tellsDay;
  } else {
    coach.tellsDay = false;
  }

  if (update.tellsNext) {
    delete coach.tellsNext;
  } else {
    coach.tellsNext = false;
  }

  if (update.tellsMail) {
    delete coach.tellsMail;
  } else {
    coach.tellsMail = false;
  }

  if (update.stopsMail) {
    delete coach.stopsMail;
  } else {
    coach.stopsMail = false;
  }

  if (update.sortsMail) {
    coach.sortsMail = true;
  } else {
    delete coach.sortsMail;
  }

  const calendars = [...new Set(update.calendars.filter(Boolean))];

  if (calendars.join() === ownCalendar) {
    delete coach.calendars;
  } else {
    coach.calendars = calendars;
  }

  const notCalls = [...new Set(update.notCalls.map((app) => app.trim()).filter(Boolean))];

  if (notCalls.length > 0) {
    coach.notCalls = notCalls;
  } else {
    delete coach.notCalls;
  }

  if (update.cheers) {
    delete coach.cheers;
  } else {
    coach.cheers = false;
  }

  if (update.picks) {
    delete coach.picks;
  } else {
    coach.picks = false;
  }

  if (update.diary) {
    delete coach.diary;
  } else {
    coach.diary = false;
  }

  if (update.learnsFromDiary) {
    delete coach.learnsFromDiary;
  } else {
    coach.learnsFromDiary = false;
  }

  if (update.diaryAt === defaultDiaryAt) {
    delete coach.diaryAt;
  } else {
    coach.diaryAt = update.diaryAt;
  }

  const diaryFolder = update.diaryFolder.trim();

  if (diaryFolder === "") {
    delete coach.diaryFolder;
  } else {
    coach.diaryFolder = diaryFolder;
  }

  if (update.sharesApp) {
    coach.sharesApp = true;
  } else {
    delete coach.sharesApp;
  }

  if (update.judges) {
    delete coach.judges;
  } else {
    coach.judges = false;
  }

  return { coach, keys };
}

/** Whether seien now needs something else from the calendars, or other ones. */
export function calendarsChanged(before: Connections, after: Connections): boolean {
  return (
    before.coach.quietInAppointments !== after.coach.quietInAppointments ||
    before.coach.tellsDay !== after.coach.tellsDay ||
    before.coach.tellsNext !== after.coach.tellsNext ||
    before.coach.calendars?.join() !== after.coach.calendars?.join()
  );
}

/** Whether tasks now come from another place, so that a question from before no longer applies. */
export function kaneoChanged(before: Connections, after: Connections): boolean {
  return (
    before.coach.kaneo?.url !== after.coach.kaneo?.url ||
    before.coach.kaneo?.projectId !== after.coach.kaneo?.projectId ||
    before.keys.secrets.kaneo !== after.keys.secrets.kaneo
  );
}
