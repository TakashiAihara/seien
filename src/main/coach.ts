import type { Performance } from "../shared/performance";
import type { CoachTask } from "./tasks";

export type Locale = "ja" | "en";

/** The moments the avatar reacts to. */
export type CoachEvent = "ask" | "done" | "later" | "nothing" | "error" | "talk" | "cheer";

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
 * tool lists them in. Tasks the user put off are skipped until their snooze ends.
 */
export function pickTask(
  tasks: readonly CoachTask[],
  snoozes: Record<string, string>,
  now: Date,
): CoachTask | undefined {
  const active = activeSnoozes(snoozes, now);

  return tasks
    .filter((task) => active[task.id] === undefined)
    .toSorted(
      (a, b) =>
        priorityRank[a.priority] - priorityRank[b.priority] ||
        dueTime(a) - dueTime(b) ||
        a.order - b.order,
    )[0];
}

/** The expression and motion for each moment when no decision model answers. */
export const defaultPerformance: Record<CoachEvent, Performance> = {
  ask: { emotion: "happy", gesture: "wave" },
  done: { emotion: "happy", gesture: "celebrate" },
  later: { emotion: "relaxed", gesture: "nod" },
  nothing: { emotion: "relaxed", gesture: "bow" },
  error: { emotion: "sad", gesture: "none" },
  talk: { emotion: "happy", gesture: "nod" },
  cheer: { emotion: "happy", gesture: "cheer" },
};

const words = {
  ja: {
    ask: (title: string) => `「${title}」、いまやってみませんか？あなたならできます！`,
    done: "やりましたね！本当にすごいです。この調子でいきましょう！",
    later: "わかりました。少し休んで、また声をかけますね。",
    nothing: "いま頼めるタスクはありません。いい調子です！",
    error: "タスクを読めませんでした。設定と接続を確かめてください。",
    notConfigured: "トレイの「Settings…」から kaneo をつなぐと、タスクを頼めるようになります。",
    recordFailed: "kaneo に記録できませんでした。あとでもう一度試してください。",
    noteFailed: "kaneo へのコメントだけは残せませんでした。",
    doneButton: "やった",
    laterButton: "あとで",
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
    noteDone: "seien: 「やった」と返事がありました。",
    noteLater: (minutes: number) =>
      `seien: 「あとで」と返事がありました。${minutes} 分後にまた頼みます。`,
  },
  en: {
    ask: (title: string) => `How about "${title}" right now? You've got this!`,
    done: "You did it! That's great. Keep it going!",
    later: "Got it. Take a breather, and I'll ask again later.",
    nothing: "There's nothing to ask for right now. Nice work!",
    error: "I couldn't read your tasks. Check the settings and the connection.",
    notConfigured:
      "Connect kaneo from Settings… in the tray menu, and I'll start asking for tasks.",
    recordFailed: "I couldn't record that in kaneo. Please try again later.",
    noteFailed: "Only the comment in kaneo is missing.",
    doneButton: "Done",
    laterButton: "Later",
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
    noteDone: 'seien: the user answered "done".',
    noteLater: (minutes: number) =>
      `seien: the user answered "later". seien will ask again in ${minutes} minutes.`,
  },
} as const;

export function wordsFor(locale: Locale) {
  return words[locale];
}
