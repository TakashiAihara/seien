import { readFileSync } from "node:fs";

import { type IdleAmount, isIdleAmount } from "../shared/api";
import { isAvatarPercent } from "./avatar-size";
import type { Today } from "./day-picks";
import { isStrength, type Strength } from "./pace";
import type { QuietHours } from "./quiet";
import { isClock } from "./diary";
import { type BubbleSpot, isBubbleSpot } from "./bubble-placement";
import { writeJsonFile } from "./json-file";

/** Where seien finds tasks and which models it asks. Keys live in the secrets file, never here. */
export type CoachSettings = {
  kaneo?: { url: string; projectId: string };
  /** The server of the model that writes what the avatar says; Anthropic's API when absent. */
  llmUrl?: string;
  /** The API of that server; Anthropic's when absent. */
  llmApi?: "openai";
  llmModel?: string;
  /** How the user wants the avatar to talk and behave, in their own words. */
  instructions?: string;
  /** What the user calls the avatar; seien when absent. */
  name?: string;
  /** False when the avatar should not remember things about the user; it does by default. */
  remembers?: boolean;
  /** True when the model that writes what the avatar says also picks its expressions and motions. */
  decidesItself?: boolean;
  decider?: { url: string; model: string };
  intervalMinutes?: number;
  /** How much seien asks; "normal" when absent. */
  strength?: Strength;
  /** How often it asked by itself on the last day it did. */
  asked?: { day: string; times: number };
  /** How long the avatar works along before it asks how it is going. */
  togetherMinutes?: number;
  /** False when only the clock should decide when to ask; the decision model does by default. */
  judges?: boolean;
  /** False when seien may speak up during calls. */
  quietInCalls?: boolean;
  /** Programs that use the microphone or the camera for something else than calls. */
  notCalls?: string[];
  /** False when seien may speak up before and during appointments. */
  quietInAppointments?: boolean;
  /** False when seien should not say in the morning what is on the user's calendar. */
  tellsDay?: boolean;
  /** The last day it did. */
  toldDayOn?: string;
  /** False when seien should not say that an appointment is about to start. */
  tellsNext?: boolean;
  /** Whether it tells of mail that seems to wait for an answer, when the user lets it see that. */
  tellsMail?: boolean;
  /** Whether it asks about newsletters that the user never opens. */
  stopsMail?: boolean;
  /**
   * Whether the decision model goes over every mail. It gets to know who wrote it and what it is
   * about, so not unless the user says so.
   */
  sortsMail?: boolean;
  /** The calendars that count; the user's own one when absent. */
  calendars?: string[];
  /** Whether the decision model is told which app the user is in; not unless they say so. */
  sharesApp?: boolean;
  /** Whether seien may take pictures of the user's window, and in which apps. */
  looks?: boolean;
  looksAt?: string[];
  /** False when it should not speak up just to cheer the user on. */
  cheers?: boolean;
  /** False when seien should not ask in the morning what the day is for. */
  picks?: boolean;
  /** The last day it asked that. */
  pickedOn?: string;
  /** What the user chose for a day. */
  today?: Today;
  /** The day seien last asked by itself what the user wants to do, such as "2027-01-31". */
  plannedOn?: string;
  /** False when seien should not offer to write the diary; it can still be asked to. */
  diary?: boolean;
  /** When it offers that, such as "21:00". */
  diaryAt?: string;
  /** The folder of the diary; one of seien's own when absent. */
  diaryFolder?: string;
  /** False when what the user says for the diary should not be remembered; it is by default. */
  learnsFromDiary?: boolean;
  /** Hours in which seien does not speak up by itself; none when absent. */
  quietHours?: QuietHours;
  /** Until then (ISO 8601) the user wants seien to be quiet. */
  pausedUntil?: string;
  /** Until then (ISO 8601) seien does not ask for tasks by itself, because the user needs rest. */
  quietUntil?: string;
  /** The last day whose diary it offered to write. */
  diaryOn?: string;
  /** Task id to the time (ISO 8601) before which the task is not asked again. */
  snoozes?: Record<string, string>;
  /** The tasks the user chose a time for, by task id, and that time. */
  promises?: Record<string, string>;
};

export type Settings = {
  /** False when seien should not look for new versions by itself. */
  looksForUpdates?: boolean;
  /** Whether release candidates are offered too. Absent until a candidate ran or the user chose. */
  takesCandidates?: boolean;
  /** False when the avatar should not follow the cursor with its eyes, nor react to petting. */
  lively?: boolean;
  /** How often the avatar moves by itself; normally when absent. */
  idleAmount?: IdleAmount;
  window?: { x: number; y: number };
  avatarPath?: string;
  /** How big the avatar is, in percent; 100 when absent. */
  avatarPercent?: number;
  /** Where the user dragged the speech bubble; placed automatically when absent. */
  bubble?: BubbleSpot;
  coach?: CoachSettings;
};

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function loadCoach(value: unknown): CoachSettings | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }

  const source = value as Record<string, unknown>;
  const coach: CoachSettings = {};
  const kaneo = source.kaneo as { url?: unknown; projectId?: unknown } | undefined;

  if (
    typeof kaneo === "object" &&
    kaneo !== null &&
    nonEmptyString(kaneo.url) &&
    nonEmptyString(kaneo.projectId)
  ) {
    coach.kaneo = { url: kaneo.url, projectId: kaneo.projectId };
  }

  if (nonEmptyString(source.llmUrl)) {
    coach.llmUrl = source.llmUrl;

    if (source.llmApi === "openai") {
      coach.llmApi = "openai";
    }
  }

  if (nonEmptyString(source.llmModel)) {
    coach.llmModel = source.llmModel;
  }

  if (nonEmptyString(source.name)) {
    coach.name = source.name;
  }

  if (nonEmptyString(source.instructions)) {
    coach.instructions = source.instructions;
  }

  if (source.remembers === false) {
    coach.remembers = false;
  }

  if (source.decidesItself === true) {
    coach.decidesItself = true;
  }

  const decider = source.decider as { url?: unknown; model?: unknown } | undefined;

  if (
    typeof decider === "object" &&
    decider !== null &&
    nonEmptyString(decider.url) &&
    nonEmptyString(decider.model)
  ) {
    coach.decider = { url: decider.url, model: decider.model };
  }

  if (source.looks === true) {
    coach.looks = true;
  }

  if (Array.isArray(source.looksAt)) {
    coach.looksAt = source.looksAt.filter(nonEmptyString);
  }

  if (isStrength(source.strength) && source.strength !== "normal") {
    coach.strength = source.strength;
  }

  const asked = source.asked as Partial<NonNullable<CoachSettings["asked"]>> | null | undefined;

  if (nonEmptyString(asked?.day) && Number.isInteger(asked.times)) {
    coach.asked = { day: asked.day, times: asked.times! };
  }

  if (source.quietInCalls === false) {
    coach.quietInCalls = false;
  }

  if (source.quietInAppointments === false) {
    coach.quietInAppointments = false;
  }

  if (source.tellsDay === false) {
    coach.tellsDay = false;
  }

  if (source.tellsNext === false) {
    coach.tellsNext = false;
  }

  if (source.tellsMail === false) {
    coach.tellsMail = false;
  }

  if (source.stopsMail === false) {
    coach.stopsMail = false;
  }

  if (source.sortsMail === true) {
    coach.sortsMail = true;
  }

  if (nonEmptyString(source.toldDayOn)) {
    coach.toldDayOn = source.toldDayOn;
  }

  if (Array.isArray(source.calendars)) {
    coach.calendars = source.calendars.filter(nonEmptyString);
  }

  if (Array.isArray(source.notCalls)) {
    coach.notCalls = source.notCalls.filter(nonEmptyString);
  }

  if (source.cheers === false) {
    coach.cheers = false;
  }

  if (source.sharesApp === true) {
    coach.sharesApp = true;
  }

  if (source.judges === false) {
    coach.judges = false;
  }

  if (source.picks === false) {
    coach.picks = false;
  }

  if (nonEmptyString(source.pickedOn)) {
    coach.pickedOn = source.pickedOn;
  }

  const today = source.today as Partial<Today> | null | undefined;

  if (nonEmptyString(today?.day) && Array.isArray(today.left)) {
    const left = today.left.filter(nonEmptyString);
    coach.today = { day: today.day, left, ...(today.over === true ? { over: true } : {}) };
  }

  if (nonEmptyString(source.plannedOn)) {
    coach.plannedOn = source.plannedOn;
  }

  if (source.diary === false) {
    coach.diary = false;
  }

  if (isClock(source.diaryAt)) {
    coach.diaryAt = source.diaryAt;
  }

  if (nonEmptyString(source.diaryFolder)) {
    coach.diaryFolder = source.diaryFolder;
  }

  if (source.learnsFromDiary === false) {
    coach.learnsFromDiary = false;
  }

  for (const name of ["pausedUntil", "quietUntil"] as const) {
    const until = source[name];

    if (nonEmptyString(until) && !Number.isNaN(Date.parse(until))) {
      coach[name] = until;
    }
  }

  const hours = source.quietHours as Partial<QuietHours> | null | undefined;

  if (isClock(hours?.from) && isClock(hours?.to) && hours.from !== hours.to) {
    coach.quietHours = { from: hours.from, to: hours.to };
  }

  if (nonEmptyString(source.diaryOn)) {
    coach.diaryOn = source.diaryOn;
  }

  for (const name of ["intervalMinutes", "togetherMinutes"] as const) {
    const minutes = source[name];

    if (typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 1) {
      coach[name] = minutes;
    }
  }

  for (const name of ["snoozes", "promises"] as const) {
    const times = source[name];

    if (typeof times === "object" && times !== null && !Array.isArray(times)) {
      coach[name] = Object.fromEntries(
        Object.entries(times).filter(
          ([, until]) => typeof until === "string" && !Number.isNaN(Date.parse(until)),
        ),
      ) as Record<string, string>;
    }
  }

  return coach;
}

export function loadSettings(file: string): Settings {
  let parsed: unknown;

  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }

  if (parsed === null) {
    return {};
  }

  const source = parsed as Record<keyof Settings, unknown>;
  const settings: Settings = {};

  if (typeof source.window === "object" && source.window !== null) {
    const window = source.window as { x?: unknown; y?: unknown };

    if (
      typeof window.x === "number" &&
      typeof window.y === "number" &&
      Number.isInteger(window.x) &&
      Number.isInteger(window.y)
    ) {
      settings.window = { x: window.x, y: window.y };
    }
  }

  if (typeof source.avatarPath === "string" && source.avatarPath.length > 0) {
    settings.avatarPath = source.avatarPath;
  }

  if (isAvatarPercent(source.avatarPercent)) {
    settings.avatarPercent = source.avatarPercent;
  }

  if (isBubbleSpot(source.bubble)) {
    const { x, y, edge } = source.bubble;
    settings.bubble = { x, y, edge };
  }

  if (isIdleAmount(source.idleAmount) && source.idleAmount !== "normal") {
    settings.idleAmount = source.idleAmount;
  }

  if (source.lively === false) {
    settings.lively = false;
  }

  if (source.looksForUpdates === false) {
    settings.looksForUpdates = false;
  }

  if (typeof source.takesCandidates === "boolean") {
    settings.takesCandidates = source.takesCandidates;
  }

  const coach = loadCoach(source.coach);

  if (coach !== undefined) {
    settings.coach = coach;
  }

  return settings;
}

export function saveSettings(file: string, settings: Settings): void {
  writeJsonFile(file, settings);
}
