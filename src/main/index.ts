import { mkdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  safeStorage,
  screen,
  shell,
  Tray,
  type BrowserWindowConstructorOptions,
} from "electron";

import readme from "../../README.md?raw";
import type { Liveliness } from "../shared/api";
import { maxPlaceLength } from "../shared/extensions-api";
import type { ConnectionForm, ConnectionUpdate, GoogleState } from "../shared/settings-api";
import { createAgenda } from "./appointments";
import { createGoogle, expiredWords, GoogleError, setupPage } from "./google";
import { createGoogleCalendar, listCalendars, ownCalendar } from "./google-calendar";
import { createGmail } from "./google-mail";
import { guideOf } from "./guide";
import { createActivityLog, createDailyFiles } from "./activity-log";
import {
  avatarPercents,
  fitPercent,
  isAvatarPercent,
  percentStep,
  resizeAtFeet,
  sizeAt,
} from "./avatar-size";
import { type Bubble, createBubble } from "./bubble";
import { localeOf } from "./coach";
import {
  type CoachController,
  createCoachController,
  defaultIntervalMinutes,
  defaultTogetherMinutes,
  writerOf,
} from "./coach-controller";
import { calendarsChanged, kaneoChanged, updateConnections } from "./connections";
import { deciderOf, defaultDeciderModel, defaultDeciderUrl } from "./decider";
import { defaultLlmModel, defaultLlmUrl } from "./llm";
import { createDeeds, createDiary, defaultDiaryAt, diaryDay } from "./diary";
import { createForegroundReader, type Foreground } from "./foreground";
import { pictureOf } from "./screen";
import { createHistory } from "./history";
import { createJournal } from "./journal";
import { unsubscribe } from "./unsubscribe";
import { createUpdater } from "./updater";
import { isCandidate } from "./updates";
import { createLook } from "./look";
import { createMailbox } from "./mail";
import { askAboutMail } from "./mail-question";
import { createMailSorter } from "./mail-sorter";
import { createMailWindowOpener } from "./mail-window";
import { createGrowth } from "./growth";
import { createMaterial } from "./material";
import { createMemory } from "./memory";
import { journalRows } from "./memory-save";
import { createMemoryWindowOpener } from "./memory-window";
import { awayAfterSeconds, createPresence } from "./presence";
import { loadPage, rendererPreload } from "./pages";
import { isReachable } from "./placement";
import { type KeyStore, keyState, loadSecrets, saveSecrets } from "./secrets";
import { createSettingsWindowOpener } from "./settings-window";
import { createExtensionStore } from "./extension-store";
import { createPluginHost } from "./plugin-host";
import { createGaze, gazeEveryMs } from "./gaze";
import { createExtensionsWindowOpener } from "./extensions-window";
import { createToolbox, type ServerState } from "./mcp";
import { coverServers, parseServers, secretValues } from "./mcp-config";
import { createTaskList } from "./task-list";
import { createTasksWindowOpener } from "./tasks-window";
import { createToolTasks } from "./tool-tasks";
import { inCall } from "./quiet";
import { loadSettings, saveSettings, type Settings } from "./settings";
import { createTalks } from "./talks";
import { createWays } from "./ways";

// A Tray is garbage collected unless a reference outlives the creating function.
let tray: Tray | undefined;

/** The most the activity log may take on disk; an ask with Claude's answer is a few kilobytes. */
const maxLogBytes = 200 * 1024 * 1024;

/** A press that moves the cursor less than this is a click on the avatar, not a drag. */
const clickSlop = 4;

function persistSettings(settingsFile: string, settings: Settings): void {
  try {
    saveSettings(settingsFile, settings);
  } catch (error) {
    console.warn("Failed to save settings", error);
  }
}

function setHit(win: BrowserWindow, hit: boolean): void {
  if (hit) {
    win.setIgnoreMouseEvents(false);
  } else {
    // forward: true is implemented only on Windows and macOS. On Linux an ignoring window receives
    // no mouse moves at all, so click-through cannot be left once entered. Windows is the target.
    win.setIgnoreMouseEvents(true, { forward: true });
  }
}

function createWindow(settingsFile: string) {
  const settings = loadSettings(settingsFile);
  const windowSize = sizeAt(settings.avatarPercent ?? 100);
  const options: BrowserWindowConstructorOptions = {
    ...windowSize,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: rendererPreload("index"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  };

  if (
    settings.window &&
    isReachable(
      { ...settings.window, ...windowSize },
      screen.getAllDisplays().map((display) => display.workArea),
    )
  ) {
    options.x = settings.window.x;
    options.y = settings.window.y;
  }

  const win = new BrowserWindow(options);
  setHit(win, false);

  function saveWindowPosition(): void {
    const { x, y } = win.getBounds();
    settings.window = { x, y };
    persistSettings(settingsFile, settings);
  }

  ipcMain.handle("seien:load-avatar", async (event) => {
    if (event.sender !== win.webContents) {
      throw new Error("Not the avatar window");
    }

    const avatarPath = settings.avatarPath;

    if (avatarPath === undefined) {
      return null;
    }

    const bytes = await readFile(avatarPath);

    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  });

  ipcMain.on("seien:set-hit", (event, hit: unknown) => {
    if (event.sender !== win.webContents || typeof hit !== "boolean") {
      return;
    }

    setHit(win, hit);
  });

  let drag:
    | { cursorX: number; cursorY: number; windowX: number; windowY: number; moved: boolean }
    | undefined;

  ipcMain.on("seien:drag-start", (event) => {
    if (event.sender !== win.webContents) {
      return;
    }

    const cursor = screen.getCursorScreenPoint();
    const { x, y } = win.getBounds();
    drag = { cursorX: cursor.x, cursorY: cursor.y, windowX: x, windowY: y, moved: false };
  });

  ipcMain.on("seien:drag-move", (event) => {
    const currentDrag = drag;

    if (event.sender !== win.webContents || !currentDrag) {
      return;
    }

    const cursor = screen.getCursorScreenPoint();
    currentDrag.moved ||=
      Math.hypot(cursor.x - currentDrag.cursorX, cursor.y - currentDrag.cursorY) >= clickSlop;

    if (!currentDrag.moved) {
      return;
    }

    win.setPosition(
      currentDrag.windowX + cursor.x - currentDrag.cursorX,
      currentDrag.windowY + cursor.y - currentDrag.cursorY,
    );
  });

  ipcMain.on("seien:drag-end", (event, released: unknown) => {
    if (event.sender !== win.webContents) {
      return;
    }

    const clicked = drag !== undefined && !drag.moved && released === true;
    drag = undefined;

    if (clicked) {
      app.emit("seien:talk");
    } else {
      saveWindowPosition();
    }
  });

  ipcMain.on("seien:open-menu", (event) => {
    if (event.sender === win.webContents) {
      app.emit("seien:open-menu");
    }
  });

  /** Makes the avatar this big, or as big as the screen allows, on the spot where it stands. */
  function resizeAvatar(percent: number): void {
    const bounds = win.getBounds();
    const fitting = fitPercent(percent, screen.getDisplayMatching(bounds).workArea);

    if (fitting === (settings.avatarPercent ?? 100)) {
      return;
    }

    settings.avatarPercent = fitting;
    // A drag remembers where the window was at its old size.
    drag = undefined;
    win.setBounds(resizeAtFeet(bounds, fitting));
    saveWindowPosition();
  }

  win.on("close", saveWindowPosition);

  loadPage(win, "index");

  return { win, settings, resizeAvatar };
}

async function chooseAvatar(
  win: BrowserWindow,
  settingsFile: string,
  settings: Settings,
): Promise<void> {
  const result = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters: [{ name: "VRM avatar", extensions: ["vrm"] }],
  });

  if (win.isDestroyed()) {
    return;
  }

  if (result.canceled) {
    return;
  }

  const avatarPath = result.filePaths[0];

  if (avatarPath === undefined) {
    return;
  }

  settings.avatarPath = avatarPath;
  persistSettings(settingsFile, settings);
  win.webContents.send("seien:avatar-changed");
}

/** The menu of the tray icon and of a right click on the avatar. */
/** Only the copy that the installer put on Windows can replace itself. */
const canUpdate = () => app.isPackaged && process.platform === "win32";

function createMenu(
  win: BrowserWindow,
  settingsFile: string,
  settings: Settings,
  paused: Date | undefined,
): Menu {
  const until = paused?.toLocaleTimeString(app.getLocale(), { hour: "numeric", minute: "2-digit" });

  return Menu.buildFromTemplate([
    { label: "Talk", click: () => app.emit("seien:talk") },
    { label: "Ask for a task now", click: () => app.emit("seien:ask-now") },
    { label: "Pick tasks for today…", click: () => app.emit("seien:pick-today") },
    { label: "Tasks…", click: () => app.emit("seien:open-tasks") },
    { label: "Mail…", click: () => app.emit("seien:open-mail") },
    { label: "Diary…", click: () => app.emit("seien:write-diary") },
    { label: "Memory…", click: () => app.emit("seien:open-memory") },
    { label: "Extensions…", click: () => app.emit("seien:open-extensions") },
    { type: "separator" },
    ...(until === undefined
      ? [
          { label: "Be quiet for 1 hour", click: () => app.emit("seien:pause", "hour") },
          { label: "Take today off", click: () => app.emit("seien:pause", "day") },
        ]
      : [{ label: `Come back (quiet until ${until})`, click: () => app.emit("seien:resume") }]),
    { type: "separator" },
    {
      label: "Choose avatar (.vrm)…",
      click: () => void chooseAvatar(win, settingsFile, settings),
    },
    {
      label: "Avatar size",
      submenu: avatarPercents.map((percent) => ({
        label: `${percent}%`,
        // Not a radio button: one of those is always on, but the wheel also sets sizes in between.
        type: "checkbox" as const,
        checked: percent === (settings.avatarPercent ?? 100),
        click: () => app.emit("seien:resize-avatar", percent),
      })),
    },
    {
      label: "Reset bubble position",
      enabled: settings.bubble !== undefined,
      click: () => app.emit("seien:reset-bubble"),
    },
    { label: "Settings…", click: () => app.emit("seien:open-settings") },
    { label: "Open diary folder", click: () => app.emit("seien:open-diary") },
    { label: "Open log folder", click: () => app.emit("seien:open-logs") },
    ...(canUpdate()
      ? [{ label: "Check for updates…", click: () => app.emit("seien:check-updates") }]
      : []),
    { type: "separator" },
    { label: "Quit", click: () => app.quit() },
  ]);
}

function createTray(menu: Menu): void {
  const icon = join(app.getAppPath(), "resources/tray.png");
  let instance: Tray;

  try {
    instance = new Tray(icon);
  } catch (error) {
    console.warn("Failed to create tray icon", error);
    return;
  }

  instance.setToolTip("seien");
  instance.setContextMenu(menu);
  tray = instance;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("will-quit", () => {
    tray?.destroy();
  });

  void app.whenReady().then(() => {
    const settingsFile = join(app.getPath("userData"), "settings.json");
    const secretsFile = join(app.getPath("userData"), "secrets.json");
    const logDirectory = join(app.getPath("userData"), "activity");
    const mainWindow = createWindow(settingsFile);
    const { win, settings, resizeAvatar } = mainWindow;
    let keys: KeyStore = loadSecrets(secretsFile, safeStorage);
    let bubble: Bubble | undefined;
    let coach: CoachController | undefined;
    let menu: Menu;
    /** The end of the quiet that the menu shows. */
    let pausedNow: Date | undefined;
    const memoryDirectory = join(app.getPath("userData"), "memory");
    const journal = createJournal(join(memoryDirectory, "journal.jsonl"));
    const memory = createMemory(memoryDirectory, {
      journal,
      formerFile: join(app.getPath("userData"), "memory.json"),
      edited(change) {
        // The next review must not learn it again from the same talk.
        if (remembers()) {
          material.tookOut(change.remove);
        }

        log.record("memory-changed", { by: "the user", changes: [change] });
      },
    });
    const remembers = () => settings.coach?.remembers !== false;
    const material = createMaterial(join(app.getPath("userData"), "memory-material.json"));
    const talks = createTalks(join(memoryDirectory, "talks"));
    const ways = createWays({
      directory: join(memoryDirectory, "ways"),
      recordsFile: join(memoryDirectory, "ways.json"),
      journal,
      removed(name) {
        if (remembers()) {
          material.tookOut([`way: ${name}`]);
        }

        log.record("way-removed", { by: "the user", way: name });
      },
    });
    const tasks = createTaskList(join(app.getPath("userData"), "tasks.json"));
    const extensions = createExtensionStore(
      join(app.getPath("userData"), "extensions.json"),
      safeStorage,
    );
    const pluginDirectory = join(app.getPath("userData"), "plugins");
    const pluginHost = createPluginHost({ directory: pluginDirectory, store: extensions });
    /** The servers the user wrote down, and those of the plugins that are on. */
    const allServers = () => ({ ...pluginHost.servers(), ...extensions.servers() });
    const toolTasks = createToolTasks({ place: extensions.taskPlace });
    const history = createHistory(join(app.getPath("userData"), "history.json"));
    const foreground = createForegroundReader();
    /** Names for the settings to offer. They are not written down. */
    const seenApps = new Set<string>();
    const seenCalls = new Set<string>();
    /** What was in front when that was last looked at, which happens every minute. */
    let inFront: Foreground | undefined;
    const noticeApp = async () => {
      const front = await foreground.read();
      inFront = front;

      if (front?.app && seenApps.size < 30) {
        seenApps.add(front.app);
      }

      front?.calls?.forEach(({ app: caller }) => seenCalls.size < 30 && seenCalls.add(caller));

      return front;
    };
    const noticing = setInterval(() => void noticeApp(), 60_000);
    const presence = createPresence(() => ({
      idleSeconds: powerMonitor.getSystemIdleTime(),
      locked: powerMonitor.getSystemIdleState(awayAfterSeconds) === "locked",
    }));
    const google = createGoogle({
      file: join(app.getPath("userData"), "google.json"),
      cipher: safeStorage,
      open: (address) => shell.openExternal(address),
    });
    const log = createActivityLog({
      sink: createDailyFiles(logDirectory, maxLogBytes),
      secrets: () => [
        ...Object.values(keys.secrets),
        ...secretValues(allServers()),
        ...google.secrets(),
      ],
    });
    /** Whether the user wants to hear what their appointments are called. */
    const titled = () => settings.coach?.tellsDay !== false || settings.coach.tellsNext !== false;
    const agenda = createAgenda({
      source: () =>
        google.allows("calendar") && (settings.coach?.quietInAppointments !== false || titled())
          ? createGoogleCalendar(google, settings.coach?.calendars ?? [ownCalendar], {
              titles: titled(),
            })
          : undefined,
      changed: (appointments) => {
        const times = appointments.map(({ start, end }) => ({ start, end }));
        log.record("appointments", { times });
      },
      failed(error) {
        console.warn("Could not read the calendar", error);
        log.record("failed", { what: "read the calendar", error });
      },
    });
    /** The appointment that seien should stay quiet for. */
    const appointmentNear = () =>
      settings.coach?.quietInAppointments === false ? undefined : agenda.near();
    const gmail = createGmail(google);
    const wantsMail = () => ({
      answers: settings.coach?.tellsMail !== false,
      newsletters: settings.coach?.stopsMail !== false,
    });
    const sorter = createMailSorter({
      ask() {
        const model =
          settings.coach?.sortsMail === true ? deciderOf(settings.coach, keys.secrets) : undefined;

        // Not through the log, which would keep the names and subjects.
        return model && ((facts) => askAboutMail(model, facts));
      },
      file: join(app.getPath("userData"), "mail-sort.json"),
      sorted: (counts) => log.record("mail-sorted", counts),
      failed(error) {
        console.warn("Could not sort the mail", error);
        log.record("failed", { what: "sort the mail", error });
      },
    });
    const mailbox = createMailbox({
      source: () =>
        google.allows("mail") &&
        (wantsMail().answers || wantsMail().newsletters || settings.coach?.sortsMail === true)
          ? gmail
          : undefined,
      sorter,
      changed: () => mailWindow.refresh(),
      wants: wantsMail,
      file: join(app.getPath("userData"), "mail.json"),
      dayOf: diaryDay,
      failed(error) {
        console.warn("Could not look at the mail", error);
        log.record("failed", { what: "look at the mail", error });
      },
    });
    const mailWindow = createMailWindowOpener({
      form() {
        const read = mailbox.current();
        const problem = !google.allows("mail")
          ? "seien cannot see your mail. Connect Google under Settings… first."
          : settings.coach?.sortsMail !== true
            ? "seien does not go over your mail. You can turn that on under Settings…."
            : !deciderOf(settings.coach, keys.secrets)
              ? "There is no decision model to go over the mail. Set one up under Settings…."
              : !read
                ? "seien is looking at your mail. This can take a few minutes."
                : !sorter.works()
                  ? "The decision model has not answered yet. seien tries again every few minutes."
                  : undefined;

        return { ...(problem ? { problem } : {}), rows: read ? sorter.rows(read) : [] };
      },
      open(id) {
        const mail = mailbox.current()?.mails.find((one) => one.id === id);

        if (mail) {
          void shell.openExternal(mail.link);
        }
      },
      judge(id, said) {
        sorter.judge(id, said);
        log.record("mail-judged", { said });
        mailWindow.refresh();
      },
    });
    const toolbox = createToolbox({ version: app.getVersion(), log });
    log.record("started", { version: app.getVersion(), platform: process.platform });

    const diaryDirectory = () =>
      settings.coach?.diaryFolder ?? join(app.getPath("userData"), "diary");

    /** Opens a file or folder with whatever the user opens it with. */
    async function openPath(path: string): Promise<void> {
      const problem = await shell.openPath(path);

      if (problem) {
        console.warn(`Failed to open ${path}`, problem);
      }
    }

    const bubbleFor = (): Bubble => {
      if (!bubble || bubble.isDestroyed()) {
        bubble = createBubble(
          win,
          {
            answer: (viewId, action) => void coach?.answer(viewId, action),
            talk: (viewId, text) => void coach?.talk(viewId, text),
            moved(spot) {
              settings.bubble = spot;
              persistSettings(settingsFile, settings);
              updateMenu();
            },
          },
          () => settings.bubble,
        );
      }

      return bubble;
    };

    coach = createCoachController({
      avatar: win,
      bubble: bubbleFor,
      bubbleVisible: () => bubble?.isVisible() ?? false,
      settings,
      secrets: () => keys.secrets,
      persist: () => saveSettings(settingsFile, settings),
      memory,
      material,
      talks,
      tasks,
      toolbox,
      permissions: extensions,
      toolTasks,
      skills: pluginHost.skills,
      ways: ways.awake,
      history,
      diary: createDiary({ directory: diaryDirectory, locale: localeOf(app.getLocale()) }),
      deeds: createDeeds(join(app.getPath("userData"), "deeds.json")),
      openFile: (file) => void openPath(file),
      presence,
      foreground: noticeApp,
      agenda: {
        connected: () => google.allows("calendar"),
        near: appointmentNear,
        minutesToNext: (at) =>
          settings.coach?.quietInAppointments === false ? undefined : agenda.minutesToNext(at),
        today: (at) => agenda.today(at),
        soon: (at) => (settings.coach?.tellsNext === false ? [] : agenda.soon(at)),
      },
      mail: {
        ...mailbox,
        connected: () => google.allows("mail"),
        open: ({ link }) => void shell.openExternal(link),
        openPage: (address) => void shell.openExternal(address),
        openList: () => void mailWindow.open(),
        unsubscribe,
      },
      look: createLook({
        apps: () => (settings.coach?.looks ? settings.coach.looksAt : undefined),
        foreground: noticeApp,
        picture: pictureOf,
      }),
      log,
      guide: guideOf(readme),
      version: app.getVersion(),
      onQuiet({ paused, asleep }) {
        if (!win.isDestroyed()) {
          win.webContents.send("seien:doze", asleep);
        }

        if (paused?.getTime() !== pausedNow?.getTime()) {
          pausedNow = paused;
          updateMenu();
        }
      },
      locale: localeOf(app.getLocale()),
    });

    const lively = () => settings.lively !== false && !win.isDestroyed();
    const eyes = createGaze({
      // While they work together, eyes that follow would feel like being watched.
      allowed: () => !coach?.isTogether(),
      allowedFar: () => !covered() && !presence().away && !appointmentNear(),
      now: () => performance.now() / 1000,
      random: Math.random,
      cursor: () => screen.getCursorScreenPoint(),
      window: () => win.getBounds(),
      send: (point) => win.webContents.send("seien:gaze", point),
    });
    function covered(): boolean {
      return inFront?.fullScreen === true || inCall(settings.coach, inFront?.calls);
    }

    function livelinessNow(): Liveliness {
      const amount = settings.idleAmount ?? "normal";

      if (amount === "off" || covered() || presence().away) {
        return "still";
      }

      return coach?.isTogether() || appointmentNear() ? "quiet" : amount;
    }

    let told: Liveliness | undefined;
    // A page that has just loaded knows nothing yet.
    win.webContents.on("did-finish-load", () => {
      told = undefined;
    });
    setInterval(() => {
      if (lively()) {
        eyes.look();
      }

      const liveliness = livelinessNow();

      if (liveliness !== told && !win.isDestroyed() && !win.webContents.isLoading()) {
        told = liveliness;
        win.webContents.send("seien:liveliness", liveliness);
      }
    }, gazeEveryMs);

    ipcMain.on("seien:petted", (event) => {
      if (event.sender === win.webContents && lively()) {
        const performance = { emotion: "relaxed", gesture: "none" } as const;
        win.webContents.send("seien:perform", performance);
        log.episode().record("petted", performance);
      }
    });

    // Whoever installed a release candidate gets the next ones too, until they say otherwise.
    if (canUpdate() && settings.takesCandidates === undefined && isCandidate(app.getVersion())) {
      settings.takesCandidates = true;

      try {
        saveSettings(settingsFile, settings);
      } catch (error) {
        console.warn("Could not save that candidates are welcome", error);
      }
    }

    const updater = createUpdater({
      running: { version: app.getVersion(), electron: process.versions.electron },
      directory: join(app.getPath("userData"), "update"),
      locale: localeOf(app.getLocale()),
      log,
      announce: coach.announce,
      enabled: () => settings.looksForUpdates !== false,
      candidates: () => settings.takesCandidates === true,
    });

    /** Whether the avatar has said that Google must be connected again. */
    let toldExpired = false;
    const openSettings = createSettingsWindowOpener({
      form(): ConnectionForm {
        const coachSettings = settings.coach ?? {};

        return {
          kaneoUrl: coachSettings.kaneo?.url ?? "",
          kaneoProjectId: coachSettings.kaneo?.projectId ?? "",
          llmApi: coachSettings.llmApi ?? "anthropic",
          llmUrl: coachSettings.llmUrl ?? defaultLlmUrl,
          llmModel: coachSettings.llmModel ?? defaultLlmModel,
          name: coachSettings.name ?? "",
          instructions: coachSettings.instructions ?? "",
          remembers: coachSettings.remembers !== false,
          decidesItself: coachSettings.decidesItself === true,
          deciderUrl: coachSettings.decider?.url ?? defaultDeciderUrl,
          deciderModel: coachSettings.decider?.model ?? defaultDeciderModel,
          intervalMinutes: coachSettings.intervalMinutes ?? defaultIntervalMinutes,
          strength: coachSettings.strength ?? "normal",
          togetherMinutes: coachSettings.togetherMinutes ?? defaultTogetherMinutes,
          looksForUpdates: settings.looksForUpdates !== false,
          takesCandidates: settings.takesCandidates === true,
          idleAmount: settings.idleAmount ?? "normal",
          lively: settings.lively !== false,
          judges: coachSettings.judges !== false,
          sharesApp: coachSettings.sharesApp === true,
          looks: coachSettings.looks === true,
          looksAt: coachSettings.looksAt ?? [],
          cheers: coachSettings.cheers !== false,
          quietFrom: coachSettings.quietHours?.from ?? "",
          quietTo: coachSettings.quietHours?.to ?? "",
          picks: coachSettings.picks !== false,
          diary: coachSettings.diary !== false,
          diaryAt: coachSettings.diaryAt ?? defaultDiaryAt,
          diaryFolder: coachSettings.diaryFolder ?? "",
          learnsFromDiary: coachSettings.learnsFromDiary !== false,
          quietInCalls: coachSettings.quietInCalls !== false,
          notCalls: coachSettings.notCalls ?? [],
          quietInAppointments: coachSettings.quietInAppointments !== false,
          tellsDay: coachSettings.tellsDay !== false,
          tellsNext: coachSettings.tellsNext !== false,
          tellsMail: coachSettings.tellsMail !== false,
          stopsMail: coachSettings.stopsMail !== false,
          sortsMail: coachSettings.sortsMail === true,
          calendars: coachSettings.calendars ?? [ownCalendar],
          seenApps: [...seenApps],
          seenCalls: [...seenCalls],
          saved: {
            kaneo: keyState(keys, "kaneo"),
            llm: keyState(keys, "llm"),
            decider: keyState(keys, "decider"),
          },
          encrypted: safeStorage.isEncryptionAvailable(),
        };
      },

      apply(update: ConnectionUpdate): void {
        if (update.forgetHistory) {
          history.clear();
          log.record("history-cleared");
        }

        const before = { coach: settings.coach ?? {}, keys };
        const after = updateConnections(before, update);

        // An address and its key take effect together or not at all.
        saveSecrets(secretsFile, after.keys, safeStorage);

        try {
          const { looksForUpdates, takesCandidates, lively, idleAmount } = update;
          saveSettings(settingsFile, {
            ...settings,
            looksForUpdates,
            takesCandidates,
            lively,
            idleAmount,
            coach: after.coach,
          });
        } catch (error) {
          saveSecrets(secretsFile, before.keys, safeStorage);
          throw error;
        }

        settings.looksForUpdates = update.looksForUpdates;
        settings.takesCandidates = update.takesCandidates;
        settings.lively = update.lively;
        settings.idleAmount = update.idleAmount;
        settings.coach = after.coach;
        keys = after.keys;

        if (!update.remembers) {
          material.clear();
        } else if (!update.learnsFromDiary) {
          material.forgetDiary();
        }

        const {
          snoozes: _snoozes,
          promises: _promises,
          plannedOn: _plannedOn,
          diaryOn: _diaryOn,
          quietUntil: _quietUntil,
          pausedUntil: _pausedUntil,
          asked: _asked,
          pickedOn: _pickedOn,
          today: _today,
          // Google names a calendar after the address of whoever it belongs to.
          calendars: _calendars,
          ...connections
        } = after.coach;
        log.record("settings-saved", { ...connections, keys: Object.keys(keys.secrets) });

        if (calendarsChanged(before, after)) {
          void agenda.reset();
        }

        if (
          before.coach.tellsMail !== after.coach.tellsMail ||
          before.coach.stopsMail !== after.coach.stopsMail ||
          before.coach.sortsMail !== after.coach.sortsMail
        ) {
          void mailbox.reset().then(() => mailWindow.refresh());
        }

        if (kaneoChanged(before, after)) {
          coach?.reset();

          // Greet the user with the first task as soon as kaneo is connected.
          if (after.coach.kaneo && after.keys.secrets.kaneo) {
            void coach?.askNow("connected");
          }
        }
      },

      async google(window, action): Promise<GoogleState> {
        let problem: string | undefined;

        try {
          if (action === "set-up") {
            await shell.openExternal(setupPage);
          } else if (action === "choose") {
            const { canceled, filePaths } = await dialog.showOpenDialog(window, {
              properties: ["openFile"],
              filters: [{ name: "File from Google", extensions: ["json"] }],
            });

            if (!canceled && filePaths[0] !== undefined) {
              google.setClient(readFileSync(filePaths[0], "utf8"));
              await google.connect(google.usual());
            }
          } else if (action === "connect") {
            await google.connect(google.usual());
          } else if (action === "mail") {
            const wanted = [...new Set([...google.usual(), "mail" as const])];
            await google.connect(wanted);
            const missing = wanted.find((service) => !google.allows(service));

            if (missing) {
              const what = missing === "mail" ? "your mail" : "your calendars";
              problem = `The box for ${what} was not ticked at Google. Disconnect, and connect again to change that.`;
            }
          } else if (action === "disconnect") {
            await google.disconnect();
          }
        } catch (error) {
          console.warn("Failed to change the connection to Google", error);
          log.record("failed", { what: `${action} the connection to Google`, error });
          problem =
            error instanceof GoogleError ? error.message : "That did not work. The log has more.";
        }

        if (action !== undefined && action !== "set-up") {
          toldExpired = false;
          log.record("google", { did: action, status: google.status() });
          void agenda.reset();
          void mailbox.reset();

          // The user comes back from their browser.
          if (!window.isDestroyed()) {
            window.focus();
          }
        }

        let calendars: GoogleState["calendars"] = [];

        if (google.allows("calendar")) {
          try {
            calendars = await listCalendars(google);
          } catch (error) {
            console.warn("Could not read the list of calendars", error);
            problem ??=
              error instanceof GoogleError ? error.message : "Google could not be reached.";
          }
        }

        return {
          status: google.status(),
          ...(problem ? { problem } : {}),
          calendars,
          mail: google.allows("mail"),
        };
      },
    });

    const lookAhead = async () => {
      if (!presence().away) {
        await Promise.all([agenda.refresh(), mailbox.refresh()]);
      }

      if (google.status() === "expired" && !toldExpired) {
        const { line, button } = expiredWords[localeOf(app.getLocale())];
        toldExpired = true;
        // Not shown while it must be quiet; then the next minute tries again.
        toldExpired = await coach!.announce(line, {
          button: { label: button, press: () => openSettings() },
        });
      }
    };
    const lookingAhead = setInterval(() => void lookAhead(), 60_000);
    void agenda.refresh();
    void mailbox.refresh();

    const growth = createGrowth({
      memory,
      material,
      ways,
      model: () => writerOf(settings.coach, keys.secrets),
      remembers,
      log,
    });
    const openMemory = createMemoryWindowOpener({
      form: () => ({
        remembers: remembers(),
        texts: memory.texts(),
        status: growth.status(),
        reviewing: growth.reviewing(),
        talks: talks.summary(),
        journal: journalRows(memory.journal(), memory.texts(), ways.text),
        ways: ways.all().map(({ body: _body, ...way }) => ({
          ...way,
          text: ways.text(way.file) ?? "",
        })),
      }),
      write: memory.write,
      amend: memory.amend,
      forget: memory.forget,
      undo(id) {
        const entry = memory.journal().find((candidate) => candidate.id === id);

        if (entry?.about === "ways") {
          ways.undo(entry);
        } else {
          memory.undo(id);
        }
      },
      clearTalks() {
        talks.clear();
        // What the memory was going to grow from is the same talks.
        material.forgetTalks();
        log.record("talks-cleared");
      },
      saveWay: ways.save,
      removeWay: ways.remove,
      wakeWay: ways.wake,
      review: growth.reviewNow,
      async openFolder() {
        mkdirSync(memory.directory, { recursive: true });
        await shell.openPath(memory.directory);
      },
      onChange(listener) {
        memory.onChange(listener);
        ways.onChange(listener);
        growth.onChange(listener);
      },
    });

    const openTasks = createTasksWindowOpener({
      tasks,
      changed(change) {
        log.record("tasks-changed", { by: "the user", changes: [change] });

        if (change.kind === "finish") {
          coach?.noteFinished();
        }
      },
    });

    const rowOf = ({ name, state, problem, tools }: ServerState) => ({
      name,
      state,
      ...(problem === undefined ? {} : { problem }),
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        readOnly: tool.readOnly,
        free: extensions.permissions()[name]?.[tool.name] ?? tool.readOnly,
      })),
    });
    const extensionsState = () => ({
      rows: toolbox.states().map(rowOf),
      tasks: toolTasks.status(),
      plugins: pluginHost.rows(),
    });
    const openExtensions = createExtensionsWindowOpener({
      form: () => ({
        ...extensionsState(),
        taskPlace: extensions.taskPlace(),
        servers:
          Object.keys(extensions.servers()).length > 0 ? coverServers(extensions.servers()) : "",
        encrypted: safeStorage.isEncryptionAvailable(),
        unreadable: extensions.unreadable(),
      }),
      state: extensionsState,
      save(text, place) {
        const taskPlace = place.trim().slice(0, maxPlaceLength);
        const moved = taskPlace !== extensions.taskPlace();
        extensions.setServers(parseServers(text, extensions.servers()), taskPlace);
        log.record("extensions-saved", { servers: Object.keys(extensions.servers()), taskPlace });

        if (moved) {
          toolTasks.forget();
        }

        toolbox.use(allServers());
      },
      setPlugin(folder, on, values) {
        pluginHost.set(folder, on, values);
        log.record("plugin-changed", { plugin: folder, on });
        toolbox.use(allServers());
      },
      async openPlugins() {
        pluginHost.rescan();
        toolbox.use(allServers());
        await shell.openPath(pluginDirectory);
      },
      rescan() {
        pluginHost.rescan();
        toolbox.use(allServers());
      },
      setFree(server, tool, free) {
        extensions.setFree(server, tool, free);
        log.record("tool-freed", { server, tool, free });
      },
      retry: toolbox.retry,
      onChange(listener) {
        toolbox.onChange(listener);
        extensions.onChange(listener);
        toolTasks.onChange(listener);
      },
    });
    toolbox.use(allServers());

    // The menu and the avatar raise these on the app object; tests raise them the same way.
    const appEvents: NodeJS.EventEmitter = app;
    appEvents.on("seien:ask-now", () => void coach?.askNow("tray"));
    appEvents.on("seien:talk", () => coach?.openTalk());
    appEvents.on(
      "seien:pause",
      (how: unknown) => void coach?.pause(how === "day" ? "day" : "hour"),
    );
    appEvents.on("seien:resume", () => void coach?.resume());
    appEvents.on("seien:open-settings", () => openSettings());
    appEvents.on("seien:open-tasks", () => openTasks());
    appEvents.on("seien:open-mail", () => mailWindow.open());
    appEvents.on("seien:open-memory", () => openMemory());
    appEvents.on("seien:open-extensions", () => openExtensions());
    appEvents.on("seien:check-updates", () => void updater.check());
    appEvents.on("seien:pick-today", () => void coach?.pickToday());
    appEvents.on("seien:write-diary", () => void coach?.startDiary());
    appEvents.on("seien:open-diary", () => {
      mkdirSync(diaryDirectory(), { recursive: true });
      void openPath(diaryDirectory());
    });
    appEvents.on("seien:open-logs", () => void openPath(logDirectory));

    win.on("closed", () => {
      coach?.stop();
      growth.stop();
      updater.stop();
      void toolbox.close();
      clearInterval(noticing);
      clearInterval(lookingAhead);
      foreground.stop();
    });
    menu = createMenu(win, settingsFile, settings, pausedNow);

    /** Menus do not change once they are built, so what they show needs a new one. */
    function updateMenu(): void {
      menu = createMenu(win, settingsFile, settings, pausedNow);
      tray?.setContextMenu(menu);
    }

    function changeAvatarSize(percent: number): void {
      resizeAvatar(percent);
      updateMenu();
    }

    appEvents.on("seien:resize-avatar", (percent: unknown) => {
      if (isAvatarPercent(percent)) {
        changeAvatarSize(percent);
      }
    });
    ipcMain.on("seien:resize-by", (event, steps: unknown) => {
      if (event.sender === win.webContents && Number.isInteger(steps)) {
        changeAvatarSize((settings.avatarPercent ?? 100) + (steps as number) * percentStep);
      }
    });
    appEvents.on("seien:reset-bubble", () => {
      delete settings.bubble;
      persistSettings(settingsFile, settings);
      updateMenu();
      bubble?.follow();
    });
    appEvents.on("seien:open-menu", () => menu.popup({ window: win }));
    createTray(menu);
    coach.start();
    growth.start();

    if (canUpdate()) {
      updater.start();
    }
  });
}
