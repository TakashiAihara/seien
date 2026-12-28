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
  Tray,
  type BrowserWindowConstructorOptions,
} from "electron";

import type { ConnectionForm, ConnectionUpdate } from "../shared/settings-api";
import { type Bubble, createBubble } from "./bubble";
import { localeOf } from "./coach";
import {
  type CoachController,
  createCoachController,
  defaultIntervalMinutes,
} from "./coach-controller";
import { defaultDeciderModel, defaultDeciderUrl } from "./decider";
import { defaultLlmModel } from "./llm";
import { loadPage, rendererPreload } from "./pages";
import { isReachable } from "./placement";
import { loadSecrets, type Secrets, saveSecrets, secretNames } from "./secrets";
import { createSettingsWindowOpener } from "./settings-window";
import { loadSettings, saveSettings, type Settings } from "./settings";

// A Tray is garbage collected unless a reference outlives the creating function.
let tray: Tray | undefined;

// Taller than the avatar so that raised arms stay inside the window.
const windowSize = { width: 400, height: 720 };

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

  let drag: { cursorX: number; cursorY: number; windowX: number; windowY: number } | undefined;

  ipcMain.on("seien:drag-start", (event) => {
    if (event.sender !== win.webContents) {
      return;
    }

    const cursor = screen.getCursorScreenPoint();
    const { x, y } = win.getBounds();
    drag = { cursorX: cursor.x, cursorY: cursor.y, windowX: x, windowY: y };
  });

  ipcMain.on("seien:drag-move", (event) => {
    const currentDrag = drag;

    if (event.sender !== win.webContents || !currentDrag) {
      return;
    }

    const cursor = screen.getCursorScreenPoint();
    win.setPosition(
      currentDrag.windowX + cursor.x - currentDrag.cursorX,
      currentDrag.windowY + cursor.y - currentDrag.cursorY,
    );
  });

  ipcMain.on("seien:drag-end", (event) => {
    if (event.sender !== win.webContents) {
      return;
    }

    drag = undefined;
    saveWindowPosition();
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

function createTray(win: BrowserWindow, settingsFile: string, settings: Settings): void {
  const icon = join(app.getAppPath(), "resources/tray.png");
  let instance: Tray;

  try {
    instance = new Tray(icon);
  } catch (error) {
    console.warn("Failed to create tray icon", error);
    return;
  }

  instance.setToolTip("seien");
  instance.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Ask for a task now", click: () => app.emit("seien:ask-now") },
      { type: "separator" },
      {
        label: "Choose avatar (.vrm)…",
        click: () => void chooseAvatar(win, settingsFile, settings),
      },
      { label: "Settings…", click: () => app.emit("seien:open-settings") },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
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
    const mainWindow = createWindow(settingsFile);
    const { win, settings } = mainWindow;
    let secrets: Secrets = loadSecrets(secretsFile, safeStorage);
    let bubble: Bubble | undefined;
    let coach: CoachController | undefined;

    const bubbleFor = (): Bubble => {
      bubble ??= createBubble(win, (action) => void coach?.answer(action));
      return bubble;
    };

    coach = createCoachController({
      avatar: win,
      bubble: bubbleFor,
      bubbleVisible: () => bubble?.isVisible() ?? false,
      settings,
      secrets: () => secrets,
      persist: () => persistSettings(settingsFile, settings),
      locale: localeOf(app.getLocale()),
    });

    const isConnected = () => settings.coach?.kaneo !== undefined && secrets.kaneo !== undefined;

    const openSettings = createSettingsWindowOpener({
      form(): ConnectionForm {
        const coachSettings = settings.coach ?? {};

        return {
          kaneoUrl: coachSettings.kaneo?.url ?? "",
          kaneoProjectId: coachSettings.kaneo?.projectId ?? "",
          llmModel: coachSettings.llmModel ?? defaultLlmModel,
          deciderUrl: coachSettings.decider?.url ?? defaultDeciderUrl,
          deciderModel: coachSettings.decider?.model ?? defaultDeciderModel,
          intervalMinutes: coachSettings.intervalMinutes ?? defaultIntervalMinutes,
          saved: {
            kaneo: secrets.kaneo !== undefined,
            llm: secrets.llm !== undefined,
            decider: secrets.decider !== undefined,
          },
          encrypted: safeStorage.isEncryptionAvailable(),
        };
      },

      apply(update: ConnectionUpdate): void {
        const wasConnected = isConnected();
        const next: Secrets = { ...secrets };

        for (const name of secretNames) {
          const value = update.keys[name];

          if (value === null) {
            delete next[name];
          } else if (value.trim() !== "") {
            next[name] = value.trim();
          }
        }

        saveSecrets(secretsFile, next, safeStorage);
        secrets = next;

        const coachSettings = (settings.coach ??= {});
        const kaneoUrl = update.kaneoUrl.trim();

        if (kaneoUrl === "") {
          delete coachSettings.kaneo;
        } else {
          coachSettings.kaneo = { url: kaneoUrl, projectId: update.kaneoProjectId.trim() };
        }

        coachSettings.llmModel = update.llmModel.trim() || defaultLlmModel;
        coachSettings.decider = {
          url: update.deciderUrl.trim(),
          model: update.deciderModel.trim() || defaultDeciderModel,
        };
        coachSettings.intervalMinutes = update.intervalMinutes;
        persistSettings(settingsFile, settings);

        // Greet the user with the first task as soon as kaneo is connected.
        if (!wasConnected && isConnected()) {
          void coach?.askNow(true);
        }
      },
    });

    // The tray menu raises these on the app object; tests raise them the same way.
    const appEvents: NodeJS.EventEmitter = app;
    appEvents.on("seien:ask-now", () => void coach?.askNow(true));
    appEvents.on("seien:open-settings", () => openSettings());

    win.on("closed", () => coach?.stop());
    createTray(win, settingsFile, settings);
    coach.start();
  });
}
