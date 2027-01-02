import type { IdleAmount } from "./api";
/** The most characters the avatar's name can have, so that it stays a name. */
export const maxNameLength = 20;

/** The most characters the instructions can have. */
export const maxInstructionsLength = 4000;

export type KeyState = "none" | "saved" | "unreadable";

/** The connection settings as the settings window shows them. Keys are never sent to the page. */
export type ConnectionForm = {
  kaneoUrl: string;
  kaneoProjectId: string;
  /** The server that writes what the avatar says: Anthropic's API, or one that speaks like it. */
  llmApi: "anthropic" | "openai";
  llmUrl: string;
  llmModel: string;
  /** What the user calls the avatar; empty for seien. */
  name: string;
  instructions: string;
  /** Whether the avatar remembers things about the user, and uses them. */
  remembers: boolean;
  /** Whether the model that writes what the avatar says also picks its expressions and motions. */
  decidesItself: boolean;
  deciderUrl: string;
  deciderModel: string;
  intervalMinutes: number;
  /** How much seien asks. */
  strength: "gentle" | "normal" | "persistent";
  /** Whether seien looks for a new version once a day. */
  looksForUpdates: boolean;
  takesCandidates: boolean;
  /** How much the avatar moves by itself while nothing happens. */
  idleAmount: IdleAmount;
  /** Whether the avatar follows the cursor with its eyes and reacts to petting. */
  lively: boolean;
  /** How long the avatar works along before it asks how it is going. */
  togetherMinutes: number;
  /** Hours without a word from seien, such as "22:00" and "07:00"; both empty for none. */
  quietFrom: string;
  quietTo: string;
  /** Whether the decision model chooses the moment to ask, and not only the clock. */
  judges: boolean;
  /** Whether seien stays quiet while a program uses the microphone or the camera, and which do not count. */
  quietInCalls: boolean;
  notCalls: string[];
  /** Whether it stays quiet before and during appointments, and the calendars that count. */
  quietInAppointments: boolean;
  /** Whether it says in the morning what is on today, for which it reads the titles. */
  tellsDay: boolean;
  /** Whether it says that an appointment is about to start, for which it reads the titles too. */
  tellsNext: boolean;
  /** Whether it tells of mail that seems to wait for an answer. */
  tellsMail: boolean;
  /** Whether it asks about newsletters that the user never opens. */
  stopsMail: boolean;
  /** Whether the decision model goes over every mail, and learns what the user does not need. */
  sortsMail: boolean;
  calendars: string[];
  /** Whether that model is told the name of the app in front. */
  sharesApp: boolean;
  /** Whether seien may look at the window in front, and the apps where it may. */
  looks: boolean;
  looksAt: string[];
  /** Whether it speaks up to cheer the user on about what it sees. */
  cheers: boolean;
  /** Whether it asks in the morning what the day is for. */
  picks: boolean;
  /** Whether it offers in the evening to write the diary, when, and the folder; empty for its own. */
  diary: boolean;
  diaryAt: string;
  diaryFolder: string;
  /** Whether seien remembers what the user says for it. */
  learnsFromDiary: boolean;
  /** Apps that were in front since seien started, to pick from. */
  seenApps: string[];
  /** Programs that used the microphone or the camera since then. */
  seenCalls: string[];
  /** Which keys are already saved, and which of those the system cannot decrypt right now. */
  saved: { kaneo: KeyState; llm: KeyState; decider: KeyState };
  /** False when the operating system offers no way to encrypt the saved keys. */
  encrypted: boolean;
};

/** What the page sends on save. An empty key keeps the saved one; null removes it. */
export type ConnectionUpdate = {
  kaneoUrl: string;
  kaneoProjectId: string;
  /** The server that writes what the avatar says: Anthropic's API, or one that speaks like it. */
  llmApi: "anthropic" | "openai";
  llmUrl: string;
  llmModel: string;
  /** What the user calls the avatar; empty for seien. */
  name: string;
  instructions: string;
  /** Whether the avatar remembers things about the user, and uses them. */
  remembers: boolean;
  /** Whether the model that writes what the avatar says also picks its expressions and motions. */
  decidesItself: boolean;
  deciderUrl: string;
  deciderModel: string;
  intervalMinutes: number;
  /** How much seien asks. */
  strength: "gentle" | "normal" | "persistent";
  /** Whether seien looks for a new version once a day. */
  looksForUpdates: boolean;
  takesCandidates: boolean;
  /** How much the avatar moves by itself while nothing happens. */
  idleAmount: IdleAmount;
  /** Whether the avatar follows the cursor with its eyes and reacts to petting. */
  lively: boolean;
  /** How long the avatar works along before it asks how it is going. */
  togetherMinutes: number;
  /** Hours without a word from seien, such as "22:00" and "07:00"; both empty for none. */
  quietFrom: string;
  quietTo: string;
  /** Whether the decision model chooses the moment to ask, and not only the clock. */
  judges: boolean;
  /** Whether seien stays quiet while a program uses the microphone or the camera, and which do not count. */
  quietInCalls: boolean;
  notCalls: string[];
  /** Whether it stays quiet before and during appointments, and the calendars that count. */
  quietInAppointments: boolean;
  /** Whether it says in the morning what is on today, for which it reads the titles. */
  tellsDay: boolean;
  /** Whether it says that an appointment is about to start, for which it reads the titles too. */
  tellsNext: boolean;
  /** Whether it tells of mail that seems to wait for an answer. */
  tellsMail: boolean;
  /** Whether it asks about newsletters that the user never opens. */
  stopsMail: boolean;
  /** Whether the decision model goes over every mail, and learns what the user does not need. */
  sortsMail: boolean;
  calendars: string[];
  /** Whether that model is told the name of the app in front. */
  sharesApp: boolean;
  /** Whether seien may look at the window in front, and the apps where it may. */
  looks: boolean;
  looksAt: string[];
  /** Whether it speaks up to cheer the user on about what it sees. */
  cheers: boolean;
  /** Whether it asks in the morning what the day is for. */
  picks: boolean;
  /** Whether it offers in the evening to write the diary, when, and the folder; empty for its own. */
  diary: boolean;
  diaryAt: string;
  diaryFolder: string;
  /** Whether seien remembers what the user says for it. */
  learnsFromDiary: boolean;
  /** Forget when the user was asked and how they answered. */
  forgetHistory: boolean;
  keys: { kaneo: string | null; llm: string | null; decider: string | null };
};

export type SaveResult = { ok: true } | { ok: false; error: string };

/**
 * "ready" has the file from Google but no access; "expired" had access until Google took it back;
 * "unreadable" has both, but the system cannot decrypt them right now.
 */
export type GoogleStatus = "none" | "ready" | "connected" | "expired" | "unreadable";

/** The connection to Google as the settings window shows it. */
export type GoogleState = {
  status: GoogleStatus;
  /** What went wrong, for the user. */
  problem?: string;
  /** The calendars there, the user's own first. */
  calendars: { id: string; name: string }[];
  /** Whether seien may see who wrote to the user. */
  mail: boolean;
};

/**
 * What the buttons do, which takes effect at once and not on save: open Google's page that makes the
 * file, choose that file and connect, connect again, or give the access back.
 */
export type GoogleAction = "set-up" | "choose" | "connect" | "mail" | "disconnect";

export type SettingsApi = {
  load(): Promise<ConnectionForm>;
  save(update: ConnectionUpdate): Promise<SaveResult>;
  /** Lets the user pick a folder; undefined when they did not. */
  chooseFolder(): Promise<string | undefined>;
  google(action?: GoogleAction): Promise<GoogleState>;
};
