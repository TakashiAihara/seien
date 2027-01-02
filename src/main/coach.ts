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
  | "pick"
  | "day"
  | "soon"
  | "mail"
  | "error"
  | "talk"
  | "cheer"
  | "step"
  | "step-done"
  | "together"
  | "check-in"
  | "diary"
  | "rest"
  | "care";

const priorityRank: Record<CoachTask["priority"], number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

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

/** Names up to two titles, and says so when there are more. */
function quoted(
  titles: readonly string[],
  before: string,
  after: string,
  and: string,
  more: string,
): string {
  const named = titles.slice(0, 2).map((title) => `${before}${shortTitle(title, 40)}${after}`);

  return (
    named.join(titles.length > 2 ? and.replace(" and ", ", ") : and) +
    (titles.length > 2 ? more : "")
  );
}

/** A title that fits on a button. */
export function shortTitle(title: string, most = 14): string {
  const letters = [...title];

  return letters.length > most ? `${letters.slice(0, most).join("")}…` : title;
}

/**
 * The task to ask for: most urgent priority first, then the earliest due date, then the order the
 * tool lists them in. Tasks the user put off are skipped until their snooze ends. A task the user
 * chose a time for comes before all others once that time has come, and then those they chose for
 * today, in their order.
 */
export function pickTask(
  tasks: readonly CoachTask[],
  snoozes: Record<string, string>,
  now: Date,
  promises: Record<string, string> = {},
  today: readonly string[] = [],
): CoachTask | undefined {
  const active = activeSnoozes(snoozes, now);
  /** When the promise for this task came due; the longest ago comes first. */
  const promised = ({ id }: CoachTask) => {
    const time = Date.parse(promises[id] ?? "");

    return time <= now.getTime() ? time : Number.POSITIVE_INFINITY;
  };

  const chosen = ({ id }: CoachTask) => (today.includes(id) ? today.indexOf(id) : today.length);

  return tasks
    .filter((task) => active[task.id] === undefined)
    .toSorted(
      (a, b) =>
        Math.sign(promised(a) - promised(b)) ||
        chosen(a) - chosen(b) ||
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
  pick: { emotion: "happy", gesture: "wave" },
  day: { emotion: "happy", gesture: "bow" },
  soon: { emotion: "relaxed", gesture: "wave" },
  mail: { emotion: "relaxed", gesture: "wave" },
  error: { emotion: "sad", gesture: "none" },
  talk: { emotion: "happy", gesture: "nod" },
  cheer: { emotion: "happy", gesture: "cheer" },
  step: { emotion: "relaxed", gesture: "nod" },
  together: { emotion: "happy", gesture: "cheer" },
  "check-in": { emotion: "relaxed", gesture: "wave" },
  "step-done": { emotion: "happy", gesture: "cheer" },
  diary: { emotion: "relaxed", gesture: "nod" },
  rest: { emotion: "relaxed", gesture: "nod" },
  care: { emotion: "relaxed", gesture: "none" },
};

const words = {
  ja: {
    /** Ways of saying the same, so that seien does not repeat itself. */
    asks: (title: string) => [
      `「${title}」、いまやってみませんか？あなたならできます！`,
      `そろそろ「${title}」、いってみましょうか。応援しています！`,
      `「${title}」、少しだけ手をつけてみませんか？となりで見守っています！`,
    ],
    dones: (title: string) => [
      `やりましたね！「${title}」、おつかれさまでした。すごいです！`,
      `「${title}」、終わりましたね！ちゃんとやりきって、えらいです。`,
      `おお、「${title}」が片付きましたね！取りかかった自分を、ほめてあげてください。`,
    ],
    later: (hours: number) =>
      `わかりました。いつ声をかけましょう？選ばなければ ${hours} 時間後にしますね。`,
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
    stepDone:
      "最初の一歩、できましたね！いちばん重いところを越えましたよ。このまま続けられそうですか？",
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
    /** What the calendar says of the day. The titles come from there, and only the code sees them. */
    day: {
      hello: "おはようございます！",
      count: (count: number) => `今日の予定は ${count} 件です。`,
      none: "今日、予定は入っていません。",
      allDay: "終日",
      unanswered: "（未回答）",
      untitled: "予定",
      others: (count: number) => `ほかに ${count} 件`,
      freeUntil: (to: string) => `${to} までは空いています。`,
      freeBetween: (from: string, to: string) => `${from} から ${to} は空いています。`,
      freeFrom: (from: string) => `${from} からは空いています。`,
      told: "おはようございます！今日の予定をお伝えしますね。",
      soon: (minutes: number, titles: readonly string[]) =>
        `あと ${minutes} 分で「${titles.join("」と「")}」です。そろそろ準備しましょうか。`,
      /** The same for the log and the models. */
      soonPlain: (minutes: number) =>
        `あと ${minutes} 分で、次の予定です。そろそろ準備しましょうか。`,
      start: "始める",
    },
    /** About a mail. Who wrote it and its subject are for the bubble alone. */
    mail: {
      waits: (from: string, subject: string) =>
        `${from} さんから「${subject}」が届いています。返事を待っているかもしれません。`,
      untitled: "件名なし",
      /** The same for the log and the models. */
      waitsPlain: "返事を待っていそうなメールが届いています。",
      /** Someone the user never wrote to is shown with the address they write from. */
      stranger: (name: string, host: string) => `${name} (${host})`,
      urgent: (from: string, subject: string) =>
        `急ぎかもしれません。${from} から「${subject}」が届いています。`,
      urgentPlain: "急ぎかもしれないメールが届いています。",
      one: (from: string, subject: string) =>
        `ひと息ついたところで、ひとつだけ。${from} から「${subject}」が届いています。`,
      several: "ひと息ついたところで、メールの話です。目を通すなら、このあたりです。",
      line: (from: string, subject: string) => `・${from}「${subject}」`,
      others: "ほかは急がないので、一覧に分けてあります。",
      gatheredPlain: "目を通しておくとよさそうなメールを伝えました。",
      sender: (name: string) => `${name} のメールは、今後も要りますか？`,
      senderPlain: "あまり開いていない差出人のメールが、今後も要るか聞きました。",
      needed: "要る",
      unneeded: "要らない",
      unwanted: "こういうのは要らない",
      willSkip: "わかりました。これからは控えますね。控えたものは、一覧でいつでも見られます。",
      willTell: "わかりました。これからもお伝えします。",
      list: "一覧を開く",
      open: "開く",
      later: "あとで",
      none: "返事はいらない",
      unopened: (name: string) => `「${name}」のメールは、しばらく開いていないようです。`,
      stopAsk: "もう届かないようにしますか？",
      stopPage: (host: string) => `${host} の解除ページで止められます。`,
      stopByMail: "Gmail で開くと、解除のボタンがあります。",
      unopenedPlain: "しばらく開いていないメールマガジンがあります。止めるか聞きました。",
      stop: "止める",
      openPage: "ページを開く",
      openMail: "Gmail で開く",
      keep: "残す",
      stopping: "解除を頼んでいます…",
      stopped: "解除を頼みました。数日のうちに届かなくなるはずです。",
      notStopped: "解除を受け付けてもらえませんでした。",
    },
    picks: {
      morning: "おはようございます！今日はどれをやりますか？3 つまで選べます。",
      ask: "今日はどれをやりますか？3 つまで選べます。",
      askOne: "今日は、これから始めますか？",
      choose: "今日やるものを、3 つまで選んでください。",
      more: (titles: readonly string[]) =>
        `今日は「${titles.join("」と「")}」ですね。ほかにもありますか？`,
      field: "ほかのこと",
      ready: "これで始める",
      any: "おまかせ",
      allDone: "今日選んだ分は、全部終わりました！すごいです！もう少しやりますか？",
      goOn: "もう少しやる",
      enough: "今日はここまで",
      over: "はい、今日はここまで！おつかれさまでした。ゆっくりしてくださいね。",
    },
    rest: {
      hour: (time: string) =>
        `わかりました。${time} まで静かにしていますね。用があれば、クリックしてください。`,
      day: "わかりました。今日はゆっくり休んでくださいね。用があれば、クリックしてください。",
      over: "はい、戻りました！またよろしくお願いします。",
    },
    care: {
      alone:
        "話してくれて、ありがとうございます。とても心配しています。いま、ひとりですか？近くの人か、下の番号の人に、そのまま話してみてください。",
      // From the list of the Ministry of Health: mhlw.go.jp/mamorouyokokoro/soudan/tel
      help: "今すぐ危ないときは 119 へ。\n24 時間、無料で話せます。\n0120-279-338 よりそいホットライン\n0120-061-338 #いのちSOS",
    },
    diary: {
      goOn: "次へ",
      offer: "今日もおつかれさまでした。今日のこと、いっしょにまとめませんか？",
      begin: "まとめる",
      skip: "今日はいいです",
      field: "話す",
      deed: {
        step: (title: string) => `「${title}」の最初の一歩`,
        start: (title: string) => `「${title}」に取りかかった`,
      },
      askDone: "今日できたことを教えてください。小さなことで大丈夫です。",
      askMore: (done: readonly string[]) =>
        `今日できたのは、${done.slice(0, 3).join("、")}${done.length > 3 ? " など" : ""}ですね。いいですね！ほかにもありますか？`,
      noMore: "ほかには無い",
      nothing: "特に無い",
      askUndone:
        "まだ終わっていないことや、気になっていることはありますか？話したいことだけで大丈夫です。",
      review: "こう残しますね。直したい所や、ひとことがあれば、書いてください。",
      reviewEmpty: "今日はゆっくりの日でしたね。それも大事です。ひとことだけ残しますか？",
      reviewField: "直す所や、ひとこと",
      wordField: "ひとこと",
      keep: "残す",
      edit: "残して自分で直す",
      discard: "残さない",
      end: "おやすみ",
      notKept: "日記のファイルに書けませんでした。設定のフォルダを確かめてください。",
      kept: "日記に残しました。今日もおつかれさまでした！",
      finished: (titles: readonly string[]) =>
        `${quoted(titles, "「", "」", "と", "など")}は、一覧でも「やった」にしました。`,
      elsewhere: (titles: readonly string[]) =>
        `${quoted(titles, "「", "」", "と", "など")}は、もとの場所ではまだ終わっていません。`,
      listed: (titles: readonly string[]) =>
        `${quoted(titles, "「", "」", "と", "など")}を、一覧に足しました。`,
      askTomorrow: (titles: readonly string[]) =>
        `${quoted(titles, "「", "」", "と", "など")}のことは、明日また声をかけましょうか？`,
      tomorrow: "お願い",
      notTomorrow: "いらない",
      willAsk: (title: string) => `わかりました。明日の朝、「${title}」から声をかけますね。`,
      willNotAsk: "わかりました。明日は言いませんね。ゆっくり休んでください。",
      goodNight: "わかりました。今日もおつかれさまでした！",
      openFile: "日記を開く",
      doneTitle: "できたこと",
      undoneTitle: "まだのこと、気になること",
      wordsTitle: "ひとこと",
      addedTitle: (time: string) => `日記 ${time}`,
    },
    noteDone: "seien: 「やった」と返事がありました。",
    noteLater: (at: string) => `seien: 「あとで」と返事がありました。${at} にまた頼みます。`,
  },
  en: {
    asks: (title: string) => [
      `How about "${title}" right now? You've got this!`,
      `Shall we go for "${title}"? I'm rooting for you!`,
      `Want to make a little start on "${title}"? I'm right here with you!`,
    ],
    dones: (title: string) => [
      `You did it! "${title}" is done. That's great!`,
      `"${title}" is finished! You saw it through, well done.`,
      `Look at that, "${title}" is off the list! Be proud that you got to it.`,
    ],
    later: (hours: number) =>
      `Got it. When should I ask again? If you don't pick, I'll ask in ${hours === 1 ? "an hour" : `${hours} hours`}.`,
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
    stepDone: "You took the first step, and that's the hardest one! Think you can keep going?",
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
    day: {
      hello: "Good morning! ",
      count: (count: number) =>
        count === 1 ? "You have one appointment today." : `You have ${count} appointments today.`,
      none: "You have no appointments today.",
      allDay: "All day",
      unanswered: "(not answered yet)",
      untitled: "Appointment",
      others: (count: number) => `and ${count} more`,
      freeUntil: (to: string) => `You are free until ${to}.`,
      freeBetween: (from: string, to: string) => `You are free from ${from} to ${to}.`,
      freeFrom: (from: string) => `You are free from ${from}.`,
      told: "Good morning! Here is your day.",
      soon: (minutes: number, titles: readonly string[]) =>
        `${titles.map((title) => `"${title}"`).join(" and ")} in ${minutes} ${minutes === 1 ? "minute" : "minutes"}. Time to get ready.`,
      soonPlain: (minutes: number) =>
        `Your next appointment is in ${minutes} ${minutes === 1 ? "minute" : "minutes"}. Time to get ready.`,
      start: "Let's start",
    },
    mail: {
      waits: (from: string, subject: string) =>
        `${from} wrote to you: "${subject}". They may be waiting for an answer.`,
      untitled: "No subject",
      waitsPlain: "There is a mail that seems to wait for an answer.",
      stranger: (name: string, host: string) => `${name} (${host})`,
      urgent: (from: string, subject: string) =>
        `This may be urgent. ${from} wrote to you: "${subject}".`,
      urgentPlain: "There is a mail that may be urgent.",
      one: (from: string, subject: string) =>
        `One thing while you take a breath. ${from} wrote to you: "${subject}".`,
      several: "While you take a breath, a word about your mail. These are worth a look.",
      line: (from: string, subject: string) => `• ${from}: "${subject}"`,
      others: "Nothing else is in a hurry. It is in the list.",
      gatheredPlain: "I told you of the mail that is worth a look.",
      sender: (name: string) => `Do you still need the mail from ${name}?`,
      senderPlain: "I asked whether you still need the mail of a sender you rarely open.",
      needed: "I need it",
      unneeded: "I do not",
      unwanted: "I don't need this kind",
      willSkip: "All right, I will keep those from you. You can always see them in the list.",
      willTell: "All right, I will keep telling you.",
      list: "Open the list",
      open: "Open it",
      later: "Later",
      none: "No answer needed",
      unopened: (name: string) => `You have not opened the mail from "${name}" for a while.`,
      stopAsk: "Shall I ask them to stop it?",
      stopPage: (host: string) => `You can stop it on a page of ${host}.`,
      stopByMail: "Gmail has a button for that when you open it there.",
      unopenedPlain:
        "There is a newsletter that has not been opened for a while. I asked whether to stop it.",
      stop: "Stop it",
      openPage: "Open the page",
      openMail: "Open in Gmail",
      keep: "Keep it",
      stopping: "Asking them to stop it…",
      stopped: "I asked them to stop it. It should end within a few days.",
      notStopped: "They did not accept it.",
    },
    picks: {
      morning: "Good morning! What is today for? Pick up to three.",
      ask: "What is today for? Pick up to three.",
      askOne: "Shall we start with this one?",
      choose: "Pick up to three things for today.",
      more: (titles: readonly string[]) =>
        `So today is for ${titles.map((title) => `"${title}"`).join(" and ")}. Anything else?`,
      field: "Something else",
      ready: "Let's start",
      any: "You choose",
      allDone: "You did everything you picked for today! Amazing! Shall we go on a little?",
      goOn: "A little more",
      enough: "That's it for today",
      over: "That's it for today! Good work. Enjoy the rest of your day.",
    },
    rest: {
      hour: (time: string) => `OK, I'll be quiet until ${time}. Click me if you need me.`,
      day: "OK, have a good rest today. Click me if you need me.",
      over: "I'm back! Nice to see you.",
    },
    care: {
      alone:
        "Thank you for telling me. I'm really worried about you. Are you alone right now? Please tell someone near you, or one of the people below, just how you feel.",
      help: "If you are in danger right now, call your local emergency number.\nfindahelpline.com lists free lines in your country.",
    },
    diary: {
      goOn: "Go on",
      offer: "Good work today. Shall we look back at the day together?",
      begin: "Let's do it",
      skip: "Not today",
      field: "Say something",
      deed: {
        step: (title: string) => `First step of "${title}"`,
        start: (title: string) => `Started on "${title}"`,
      },
      askDone: "What did you get done today? Small things count.",
      askMore: (done: readonly string[]) =>
        `Today you did this: ${done.slice(0, 3).join(", ")}${done.length > 3 ? " and more" : ""}. Well done! Anything else?`,
      noMore: "That's all",
      nothing: "Nothing",
      askUndone: "Is anything not finished yet, or on your mind? Only if you feel like telling me.",
      review: "This is what I'll keep. Tell me what to change, or add a word about the day.",
      reviewEmpty:
        "It was a quiet day, and that's fine too. Would you like to keep a word about it?",
      reviewField: "A change, or a word",
      wordField: "A word about the day",
      keep: "Keep it",
      edit: "Keep and edit",
      discard: "Don't keep it",
      end: "Good night",
      notKept: "I couldn't write the diary file. Check the folder in the settings.",
      kept: "It's in your diary. Good work today!",
      finished: (titles: readonly string[]) =>
        `I marked ${quoted(titles, '"', '"', " and ", " and more")} as done on your list, too.`,
      elsewhere: (titles: readonly string[]) =>
        `${quoted(titles, '"', '"', " and ", " and more")} is still open where it came from.`,
      listed: (titles: readonly string[]) =>
        `I put ${quoted(titles, '"', '"', " and ", " and more")} on your list.`,
      askTomorrow: (titles: readonly string[]) =>
        `Shall I ask you about ${quoted(titles, '"', '"', " and ", " and more")} again tomorrow?`,
      tomorrow: "Yes, please",
      notTomorrow: "No, thanks",
      willAsk: (title: string) => `All right. I'll start with "${title}" in the morning.`,
      willNotAsk: "All right, I won't bring it up tomorrow. Rest well.",
      goodNight: "All right. Good work today!",
      openFile: "Open the diary",
      doneTitle: "Done",
      undoneTitle: "Not finished, or on my mind",
      wordsTitle: "A word about the day",
      addedTitle: (time: string) => `Diary ${time}`,
    },
    noteDone: 'seien: the user answered "done".',
    noteLater: (at: string) => `seien: the user answered "later". seien will ask again on ${at}.`,
  },
} as const;

export function wordsFor(locale: Locale) {
  return words[locale];
}
