import type { Performance } from "../shared/performance";
import type { CoachTask } from "./tasks";

export type Locale = "ja" | "en";

/** The moments the avatar reacts to. */
export type CoachEvent =
  | "ask"
  | "done"
  | "later"
  | "nothing"
  | "plan"
  | "error"
  | "talk"
  | "cheer"
  | "step"
  | "step-done"
  | "together"
  | "check-in";

const priorityRank: Record<CoachTask["priority"], number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

/** How long a task the user put off stays out of the asks. */
export const snoozeMinutes = 120;

export function localeOf(appLocale: string): Locale {
  return appLocale.toLowerCase().startsWith("ja") ? "ja" : "en";
}

function dueTime(task: CoachTask): number {
  const time = task.dueDate === null ? Number.NaN : Date.parse(task.dueDate);

  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/** Drops snoozes that have ended. */
export function activeSnoozes(snoozes: Record<string, string>, now: Date): Record<string, string> {
  return Object.fromEntries(
    Object.entries(snoozes).filter(([, until]) => Date.parse(until) > now.getTime()),
  );
}

/**
 * The task to ask for: most urgent priority first, then the earliest due date, then the order the
 * tool lists them in. Tasks the user put off are skipped until their snooze ends. A task the user
 * chose a time for comes before all others once that time has come.
 */
export function pickTask(
  tasks: readonly CoachTask[],
  snoozes: Record<string, string>,
  now: Date,
  promises: Record<string, string> = {},
): CoachTask | undefined {
  const active = activeSnoozes(snoozes, now);
  /** When the promise for this task came due; the longest ago comes first. */
  const promised = ({ id }: CoachTask) => {
    const time = Date.parse(promises[id] ?? "");

    return time <= now.getTime() ? time : Number.POSITIVE_INFINITY;
  };

  return tasks
    .filter((task) => active[task.id] === undefined)
    .toSorted(
      (a, b) =>
        Math.sign(promised(a) - promised(b)) ||
        priorityRank[a.priority] - priorityRank[b.priority] ||
        dueTime(a) - dueTime(b) ||
        a.order - b.order,
    )[0];
}

export type LaterAction = "in-an-hour" | "today" | "in-the-morning";

/** The times to offer after "later", soonest first. */
export function laterChoices(now: Date): { action: LaterAction; at: Date }[] {
  const todayAt = (hours: number) => {
    const at = new Date(now);
    at.setHours(hours, 0, 0, 0);

    return at;
  };
  const hour = now.getHours() + now.getMinutes() / 60;
  // In the evening, or else at night, if that is still a while off.
  const today = [17, 20].find((hours) => hours - hour >= 1.5);
  const morning = todayAt(9);

  // Before dawn, the morning is today's.
  if (hour >= 5) {
    morning.setDate(morning.getDate() + 1);
  }

  return [
    { action: "in-an-hour" as const, at: new Date(now.getTime() + 60 * 60_000) },
    ...(today === undefined || hour < 5 ? [] : [{ action: "today" as const, at: todayAt(today) }]),
    { action: "in-the-morning" as const, at: morning },
  ];
}

/** The expression and motion for each moment when no decision model answers. */
export const defaultPerformance: Record<CoachEvent, Performance> = {
  ask: { emotion: "happy", gesture: "wave" },
  done: { emotion: "happy", gesture: "celebrate" },
  later: { emotion: "relaxed", gesture: "nod" },
  nothing: { emotion: "relaxed", gesture: "bow" },
  plan: { emotion: "happy", gesture: "wave" },
  error: { emotion: "sad", gesture: "none" },
  talk: { emotion: "happy", gesture: "nod" },
  cheer: { emotion: "happy", gesture: "cheer" },
  step: { emotion: "relaxed", gesture: "nod" },
  together: { emotion: "happy", gesture: "cheer" },
  "check-in": { emotion: "relaxed", gesture: "wave" },
  "step-done": { emotion: "happy", gesture: "cheer" },
};

const words = {
  ja: {
    ask: (title: string) => `「${title}」、いまやってみませんか？あなたならできます！`,
    done: "やりましたね！本当にすごいです。この調子でいきましょう！",
    later: "わかりました。いつ声をかけましょう？選ばなければ 2 時間後にしますね。",
    promised: (at: string) => `では、${at} にまた声をかけますね。`,
    laterChoice: {
      "in-an-hour": () => "1 時間後",
      today: (time: string) => `今日の ${time}`,
      "in-the-morning": (time: string) => `朝の ${time}`,
    },
    nothing: "いま頼めるタスクはありません。いい調子です！",
    error: "タスクを読めませんでした。設定と接続を確かめてください。",
    plan: "今日は何をやりますか？ひとつ教えてくれたら、覚えておいて声をかけますね。",
    mayUse: (server: string, tool: string) => `${server} の「${tool}」を使ってもいいですか？`,
    allowButton: "いいよ",
    alwaysButton: "次から聞かない",
    refuseButton: "やめて",
    using: (server: string) => `${server} を使っています…`,
    readingTasks: "タスクを集めています…",
    finishingTask: "もとの場所に記録しています…",
    told: "道具で調べたことを伝えました。",
    planField: "やること",
    planned: (title: string) => `「${title}」ですね、覚えました！いまやってみませんか？`,
    listFailed: "ただ、タスクの一覧に書けませんでした。",
    recordFailed: "記録できませんでした。あとでもう一度試してください。",
    noteFailed: "kaneo へのコメントだけは残せませんでした。",
    doneButton: "やった",
    laterButton: "あとで",
    startButton: "始める",
    goOnButton: "このまま続ける",
    moreButton: "もう少し",
    together: (minutes: number) =>
      `いっしょにがんばりましょう！静かに隣にいますね。${minutes} 分たったら声をかけます。`,
    checkIn: (title: string) => `おつかれさまです！「${title}」、どうですか？`,
    smallerButton: "小さくして",
    evenSmallerButton: "もっと小さく",
    stepDoneButton: "できた",
    nextStepButton: "次の一歩",
    /** Tiny first steps for any task, when no model can think of one. */
    steps: (title: string) => [
      `では「${title}」に使うものを 1 つだけ、目の前に出してみませんか？それだけで大丈夫です。`,
      `「${title}」を開いて、眺めるだけにしましょう。何もしなくて大丈夫です。`,
      "まず深呼吸を 1 回だけ。それも立派な一歩です。",
    ],
    stepDone: "いいですね、もう始まっていますよ！このまま続けられそうですか？",
    closeButton: "閉じる",
    greeting: "はい、どうしました？",
    thinking: "…",
    saw: (app: string) => `${app} の画面を見ました`,
    talkField: "話しかける",
    sendButton: "送る",
    talkNeedsKey:
      "トレイの「Settings…」で Claude の API キーを入れるか、自分のモデルにつなぐと、お話しできるようになります。",
    memoryFailed: "ただ、覚えておくためのファイルに書けませんでした。",
    talkFailed: {
      limit: (until: string | undefined) =>
        until
          ? `API の利用上限に達しているので、返事を作れません。${until} からまた話せます。`
          : "API の利用上限に達しているので、返事を作れません。上限か残高を確かめてください。",
      key: "API キーが受け付けられず、返事を作れませんでした。トレイの「Settings…」で確かめてください。",
      model:
        "そのモデルが見つからず、返事を作れませんでした。トレイの「Settings…」でモデルの名前を確かめてください。",
      busy: "モデルが混み合っていて、返事を作れませんでした。少し待ってから、もう一度送ってください。",
      unreachable: "モデルにつながりませんでした。接続と、設定の Address を確かめてください。",
      slow: "モデルの返事が時間内に来ませんでした。もう一度送るか、軽いモデルを試してください。",
      other:
        "返事を作れませんでした。くわしい理由は、トレイの「Open log folder」のログにあります。",
    },
    update: {
      offer: (version: string, size: string) =>
        `seien の新しい版 ${version} があります。${size} を落として、入れ直してもいいですか？すぐ戻ってきます。`,
      button: "更新する",
      downloading: "新しい版を落としています。終わったら、いったん閉じて、また出てきますね。",
      lookFailed: "新しい版があるか確かめられませんでした。接続を確かめてください。",
      none: (version: string) => `いまの ${version} が最新です。`,
      failed:
        "更新できませんでした。いまの版のまま使えます。くわしい理由は、トレイの「Open log folder」のログにあります。",
    },
    noteDone: "seien: 「やった」と返事がありました。",
    noteLater: (at: string) => `seien: 「あとで」と返事がありました。${at} にまた頼みます。`,
  },
  en: {
    ask: (title: string) => `How about "${title}" right now? You've got this!`,
    done: "You did it! That's great. Keep it going!",
    later: "Got it. When should I ask again? If you don't pick, I'll ask in 2 hours.",
    promised: (at: string) => `OK, I'll ask again on ${at}.`,
    laterChoice: {
      "in-an-hour": () => "In an hour",
      today: (time: string) => `Today at ${time}`,
      "in-the-morning": (time: string) => `In the morning at ${time}`,
    },
    nothing: "There's nothing to ask for right now. Nice work!",
    error: "I couldn't read your tasks. Check the settings and the connection.",
    plan: "What are you going to do today? Tell me one thing, and I'll keep it in mind and ask you.",
    mayUse: (server: string, tool: string) => `May I use "${tool}" of ${server}?`,
    allowButton: "Yes",
    alwaysButton: "Always",
    refuseButton: "No",
    using: (server: string) => `Using ${server}…`,
    readingTasks: "Collecting your tasks…",
    finishingTask: "Writing it down where it came from…",
    told: "I told you what my tools found.",
    planField: "Something to do",
    planned: (title: string) => `"${title}", got it! How about right now?`,
    listFailed: "But I couldn't write it to your task list.",
    recordFailed: "I couldn't record that. Please try again later.",
    noteFailed: "Only the comment in kaneo is missing.",
    doneButton: "Done",
    laterButton: "Later",
    startButton: "Start",
    goOnButton: "Keep going",
    moreButton: "A bit more",
    together: (minutes: number) =>
      `Let's do this together! I'll be right here, quietly, and check in after ${minutes} minutes.`,
    checkIn: (title: string) => `Good work! How is "${title}" going?`,
    smallerButton: "Too much",
    evenSmallerButton: "Even smaller",
    stepDoneButton: "Did it",
    nextStepButton: "Next step",
    steps: (title: string) => [
      `Then just put one thing you need for "${title}" in front of you. That's all.`,
      `Just open "${title}" and look at it. You don't have to do anything.`,
      "Just take one deep breath. That's a real step too.",
    ],
    stepDone: "Nice, you've already started! Think you can keep going?",
    closeButton: "Close",
    greeting: "Hi! What's up?",
    thinking: "…",
    saw: (app: string) => `Looked at ${app}`,
    talkField: "Say something",
    sendButton: "Send",
    talkNeedsKey:
      "Add a Claude API key or your own model in Settings… in the tray menu, and we can talk.",
    memoryFailed: "But I couldn't write it down, so I'll forget it.",
    talkFailed: {
      limit: (until: string | undefined) =>
        until
          ? `I can't answer, because the API's usage limit is reached. We can talk again from ${until}.`
          : "I can't answer, because the API's usage limit is reached. Check the limit or the balance.",
      key: "I couldn't answer, because the API key was not accepted. Check it in Settings… in the tray menu.",
      model:
        "I couldn't answer, because that model was not found. Check its name in Settings… in the tray menu.",
      busy: "I couldn't answer, because the model is too busy. Wait a little and send it again.",
      unreachable:
        "I couldn't reach the model. Check the connection and the address in the settings.",
      slow: "The model took too long to answer. Send it again, or try a smaller model.",
      other: "I couldn't answer. The log has the reason: Open log folder in the tray menu.",
    },
    update: {
      offer: (version: string, size: string) =>
        `There's a new version of me, ${version}. May I download ${size} and install it? I'll be right back.`,
      button: "Update",
      downloading: "Downloading the new version. I'll close for a moment and come back.",
      lookFailed: "I couldn't look for a new version. Check the connection.",
      none: (version: string) => `${version} is the latest version.`,
      failed:
        "The update didn't work, so this version stays. The log has the reason: Open log folder in the tray menu.",
    },
    noteDone: 'seien: the user answered "done".',
    noteLater: (at: string) => `seien: the user answered "later". seien will ask again on ${at}.`,
  },
} as const;

export function wordsFor(locale: Locale) {
  return words[locale];
}
