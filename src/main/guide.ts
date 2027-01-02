import type { CoachSettings, Settings } from "./settings";

/** Topics of the guide, with what each says. */
export type Guide = ReadonlyMap<string, string>;

/** The parts of the README that tell how to use seien, by their headings. */
export function guideOf(readme: string): Guide {
  const text = `\n${readme.replaceAll("\r\n", "\n")}`;
  const part = (heading: string) => text.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";
  const topics = part("Usage")
    .split("\n### ")
    .slice(1)
    .map((topic): [string, string] => {
      const end = topic.indexOf("\n");

      return [topic.slice(0, end), topic.slice(end).trim()];
    });
  // The second paragraph there is for those who build seien.
  const versions = part("New versions").trim().split("\n\n")[0] ?? "";

  return new Map([...topics, ["New versions", versions]]);
}

/** What seien looks like on this computer right now, without keys, addresses, or folders. */
export function setupOf(options: {
  settings: Settings;
  /** The model that writes, when there is one. */
  model: { model: string; own: boolean } | undefined;
  decides: "the model that writes" | "a decision model" | "nobody, so it uses fixed ones";
  tools: number;
  system: string;
  version: string;
  calendar: "connected" | "not connected";
  mail: "connected" | "not connected";
  /** Why the avatar would not speak up by itself right now. */
  quietBecause: string[];
}): Record<string, unknown> {
  const { settings, model } = options;
  const coach: CoachSettings = settings.coach ?? {};
  const on = (value: boolean | undefined) => (value === false ? "off" : "on");

  return {
    app: `seien ${options.version}`,
    system: options.system,
    avatarFile: settings.avatarPath ? "chosen" : "not chosen yet",
    whatTheAvatarSays: model
      ? `${model.model}, ${model.own ? "on a server the user entered" : "at Anthropic"}`
      : "no model, so it uses fixed lines",
    whoPicksExpressions: options.decides,
    kaneo: coach.kaneo ? "connected" : "not connected",
    usuallyAsksEveryMinutes: options.settings.coach?.intervalMinutes ?? 60,
    howMuchToAsk: coach.strength ?? "normal",
    morningQuestion: on(coach.picks),
    quietHours: coach.quietHours ?? "none",
    quietDuringCalls: on(coach.quietInCalls),
    googleCalendar: options.calendar,
    quietBeforeAndDuringAppointments: on(coach.quietInAppointments),
    tellsAppointmentsInTheMorning: on(coach.tellsDay),
    tellsWhenAnAppointmentIsAboutToStart: on(coach.tellsNext),
    gmail: options.mail,
    tellsOfMailThatWaitsForAnAnswer: on(coach.tellsMail),
    asksWhetherToStopUnopenedNewsletters: on(coach.stopsMail),
    goesOverAllNewMail: coach.sortsMail ? "on" : "off",
    remembers: on(coach.remembers),
    diary:
      coach.diary === false ? "does not offer it" : `offers it from ${coach.diaryAt ?? "21:00"}`,
    looksAtTheScreen: coach.looks ? `on, in ${coach.looksAt?.length ?? 0} apps` : "off",
    connectedTools: options.tools,
    looksForNewVersions: on(settings.looksForUpdates),
    offersReleaseCandidates: settings.takesCandidates ? "on" : "off",
    staysQuietRightNowBecause:
      options.quietBecause.length > 0 ? options.quietBecause : "nothing keeps it quiet",
  };
}

const abilities = `You are part of the app seien, and the user may ask how it works. In short: it keeps a list of tasks, asks for one at a time in a speech bubble, and cheers the user on. A click on you opens a talk. A right click on you, or the icon in the tray, opens the menu with Tasks…, Diary…, Memory…, Extensions… and Settings…. In the menu the user can also make you quiet for an hour or for the day. You can remember things, write a diary with the user, use tools they connect, and look at the window they are in once they allow it. With a calendar connected, you tell them their appointments in the morning, and each one again ten minutes before it starts. You yourself only get to know when those are, never what they are about: when the user asks, tell them the times, and that Pick tasks for today… in the menu shows the titles. With their mail connected, you tell them of a mail that seems to wait for an answer, and ask whether to stop a newsletter that they never open. Once they turn it on, the decision model goes over all new mail, learns what they do not need, and Mail… in the menu shows what was kept from them. You yourself never get to know who wrote it or what it is about, and you cannot look anything up in their mail, write one, or send one: say so when they ask.`;

const honestly = `You cannot change settings yourself. When you do not know how something in the app works, say so instead of guessing.`;

/** What the model is told about the app; `canRead` when it can look the rest up. */
export const guideRules = (canRead: boolean) =>
  canRead
    ? `${abilities} When they ask what the app or you can do, how to do or change something in it, or why you did or did not do something, such as not speaking up, call read_guide with the topic first, and answer from what it returns. Name menu items and settings exactly as they are written there. Tell only what they asked for, as briefly as ever. ${honestly}`
    : `${abilities} For more than that, point them to the README of seien on GitHub. ${honestly}`;
