import type { Performance } from "../shared/performance";
import type { CoachTask } from "./tasks";

export type Locale = "ja" | "en";

/** The moments the avatar reacts to. */
export type CoachEvent = "ask" | "done" | "later" | "nothing" | "error" | "talk";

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
    talkField: "話しかける",
    sendButton: "送る",
    talkNeedsKey:
      "トレイの「Settings…」で Claude の API キーを入れるか、自分のモデルにつなぐと、お話しできるようになります。",
    memoryFailed: "ただ、覚えておくためのファイルに書けませんでした。",
    talkFailed: "返事を作れませんでした。モデルの設定と接続を確かめてください。",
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
    talkField: "Say something",
    sendButton: "Send",
    talkNeedsKey:
      "Add a Claude API key or your own model in Settings… in the tray menu, and we can talk.",
    memoryFailed: "But I couldn't write it down, so I'll forget it.",
    talkFailed:
      "I couldn't come up with an answer. Check the model in the settings and the connection.",
    noteDone: 'seien: the user answered "done".',
    noteLater: (minutes: number) =>
      `seien: the user answered "later". seien will ask again in ${minutes} minutes.`,
  },
} as const;

export function wordsFor(locale: Locale) {
  return words[locale];
}
