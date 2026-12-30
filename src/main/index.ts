import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  safeStorage,
  screen,
  shell,
  Tray,
  type BrowserWindowConstructorOptions,
} from "electron";

import type { ConnectionForm, ConnectionUpdate } from "../shared/settings-api";
import { createActivityLog, createDailyFiles } from "./activity-log";
import { type Bubble, createBubble } from "./bubble";
import { localeOf } from "./coach";
import {
  type CoachController,
  createCoachController,
  defaultIntervalMinutes,
} from "./coach-controller";
import { kaneoChanged, updateConnections } from "./connections";
import { defaultDeciderModel, defaultDeciderUrl } from "./decider";
import { defaultLlmModel, defaultLlmUrl } from "./llm";
import { createMemory } from "./memory";
import { loadPage, rendererPreload } from "./pages";
import { isReachable } from "./placement";
import { type KeyStore, keyState, loadSecrets, saveSecrets } from "./secrets";
import { createSettingsWindowOpener } from "./settings-window";
import { loadSettings, saveSettings, type Settings } from "./settings";

// A Tray is garbage collected unless a reference outlives the creating function.
let tray: Tray | undefined;

// Taller than the avatar so that raised arms stay inside the window.
const windowSize = { width: 400, height: 720 };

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

  win.on("close", saveWindowPosition);

  loadPage(win, "index");

  return { win, settings };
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
function createMenu(win: BrowserWindow, settingsFile: string, settings: Settings): Menu {
  return Menu.buildFromTemplate([
    { label: "Talk", click: () => app.emit("seien:talk") },
    { label: "Ask for a task now", click: () => app.emit("seien:ask-now") },
    { type: "separator" },
    {
      label: "Choose avatar (.vrm)…",
      click: () => void chooseAvatar(win, settingsFile, settings),
    },
    { label: "Settings…", click: () => app.emit("seien:open-settings") },
    { label: "Open log folder", click: () => app.emit("seien:open-logs") },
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
    const { win, settings } = mainWindow;
    let keys: KeyStore = loadSecrets(secretsFile, safeStorage);
    let bubble: Bubble | undefined;
    let coach: CoachController | undefined;
    const memory = createMemory(join(app.getPath("userData"), "memory.json"));
    const log = createActivityLog({
      sink: createDailyFiles(logDirectory, maxLogBytes),
      secrets: () => Object.values(keys.secrets),
    });
    log.record("started", { version: app.getVersion(), platform: process.platform });

    const bubbleFor = (): Bubble => {
      if (!bubble || bubble.isDestroyed()) {
        bubble = createBubble(win, {
          answer: (viewId, action) => void coach?.answer(viewId, action),
          talk: (viewId, text) => void coach?.talk(viewId, text),
        });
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
      log,
      locale: localeOf(app.getLocale()),
    });

    const openSettings = createSettingsWindowOpener({
      form(): ConnectionForm {
        const coachSettings = settings.coach ?? {};

        return {
          kaneoUrl: coachSettings.kaneo?.url ?? "",
          kaneoProjectId: coachSettings.kaneo?.projectId ?? "",
          llmUrl: coachSettings.llmUrl ?? defaultLlmUrl,
          llmModel: coachSettings.llmModel ?? defaultLlmModel,
          instructions: coachSettings.instructions ?? "",
          remembers: coachSettings.remembers !== false,
          facts: memory.facts(),
          decidesItself: coachSettings.decidesItself === true,
          deciderUrl: coachSettings.decider?.url ?? defaultDeciderUrl,
          deciderModel: coachSettings.decider?.model ?? defaultDeciderModel,
          intervalMinutes: coachSettings.intervalMinutes ?? defaultIntervalMinutes,
          saved: {
            kaneo: keyState(keys, "kaneo"),
            llm: keyState(keys, "llm"),
            decider: keyState(keys, "decider"),
          },
          encrypted: safeStorage.isEncryptionAvailable(),
        };
      },

      apply(update: ConnectionUpdate): void {
        if (update.memory.add.length > 0 || update.memory.remove.length > 0) {
          memory.change(update.memory);
          log.record("memory-changed", { by: "the user", ...update.memory });
        }

        const before = { coach: settings.coach ?? {}, keys };
        const after = updateConnections(before, update);

        // An address and its key take effect together or not at all.
        saveSecrets(secretsFile, after.keys, safeStorage);

        try {
          saveSettings(settingsFile, { ...settings, coach: after.coach });
        } catch (error) {
          saveSecrets(secretsFile, before.keys, safeStorage);
          throw error;
        }

        settings.coach = after.coach;
        keys = after.keys;
        const { snoozes: _snoozes, ...connections } = after.coach;
        log.record("settings-saved", { ...connections, keys: Object.keys(keys.secrets) });

        if (kaneoChanged(before, after)) {
          coach?.reset();

          // Greet the user with the first task as soon as kaneo is connected.
          if (after.coach.kaneo && after.keys.secrets.kaneo) {
            void coach?.askNow("connected");
          }
        }
      },
    });

    // The menu and the avatar raise these on the app object; tests raise them the same way.
    const appEvents: NodeJS.EventEmitter = app;
    appEvents.on("seien:ask-now", () => void coach?.askNow("tray"));
    appEvents.on("seien:talk", () => coach?.openTalk());
    appEvents.on("seien:open-settings", () => openSettings());
    appEvents.on("seien:open-logs", () => {
      void shell.openPath(logDirectory).then((problem) => {
        if (problem) {
          console.warn("Failed to open the log folder", problem);
        }
      });
    });

    win.on("closed", () => coach?.stop());
    const menu = createMenu(win, settingsFile, settings);
    appEvents.on("seien:open-menu", () => menu.popup({ window: win }));
    createTray(menu);
    coach.start();
  });
}
