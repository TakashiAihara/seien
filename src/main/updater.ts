import type { ActivityLog } from "./activity-log";
import { type Locale, wordsFor } from "./coach";
import type { CoachController } from "./coach-controller";
import { downloadUpdate, findUpdate, installUpdate, type Update } from "./updates";

const lookEveryMs = 24 * 60 * 60_000;
/** Also how often an offer is tried again that found the user busy or away. */
const tickEveryMs = 10 * 60_000;

export type Updater = {
  /** Looks for a new version now and says what came of it, because the user asked. */
  check(): Promise<void>;
  /** Looks once a day from now on, and offers what it finds when the user is free. */
  start(): void;
  stop(): void;
};

export function createUpdater(options: {
  running: { version: string; electron: string };
  /** Where downloads go; it is emptied before each one. */
  directory: string;
  locale: Locale;
  log: ActivityLog;
  announce: CoachController["announce"];
  /** Whether the user lets seien look by itself. */
  enabled: () => boolean;
  /** Whether the user also takes release candidates. */
  candidates: () => boolean;
  find?: typeof findUpdate;
  download?: typeof downloadUpdate;
  install?: typeof installUpdate;
}): Updater {
  const { running, locale, log, announce } = options;
  const words = wordsFor(locale).update;
  const find = options.find ?? findUpdate;
  const download = options.download ?? downloadUpdate;
  const install = options.install ?? installUpdate;
  let working = false;
  let lookedAt: number | undefined;
  /** Found, but not offered yet. */
  let waiting: Update | undefined;
  let timer: NodeJS.Timeout | undefined;

  async function run(update: Update): Promise<void> {
    working = true;

    try {
      log.record("update-started", update);
      await announce(words.downloading, { manual: true });
      const file = await download(update, options.directory);
      log.record("update-installing", { version: update.version });
      await install(file, update.kind);
    } catch (error) {
      console.warn("The update failed", error);
      log.record("failed", { what: "update seien", error });
      await announce(words.failed, { manual: true });
    } finally {
      working = false;
    }
  }

  const offer = (update: Update, manual: boolean) =>
    announce(words.offer(update.version, `${(update.bytes / 1e6).toFixed(1)} MB`), {
      manual,
      button: { label: words.button, press: () => void run(update) },
    });

  async function look(manual: boolean): Promise<void> {
    lookedAt = Date.now();

    try {
      const update = await find(running, options.candidates());
      log.record("looked-for-update", { running: running.version, found: update?.version ?? null });

      if (update) {
        waiting = (await offer(update, manual)) ? undefined : update;
      } else if (manual) {
        await announce(words.none(running.version), { manual });
      }
    } catch (error) {
      console.warn("Could not look for a new version", error);
      log.record("failed", { what: "look for a new version", error });

      if (manual) {
        await announce(words.lookFailed, { manual });
      }
    }
  }

  async function tick(): Promise<void> {
    if (working || !options.enabled()) {
      return;
    }

    if (waiting) {
      waiting = (await offer(waiting, false)) ? undefined : waiting;
    } else if (lookedAt === undefined || Date.now() - lookedAt >= lookEveryMs) {
      await look(false);
    }
  }

  return {
    async check() {
      if (!working) {
        await look(true);
      }
    },
    start: () => {
      timer = setInterval(() => void tick(), tickEveryMs);
    },
    stop: () => clearInterval(timer),
  };
}
