import { BrowserWindow, dialog, ipcMain } from "electron";

import { isIdleAmount } from "../shared/api";
import type {
  ConnectionForm,
  ConnectionUpdate,
  GoogleAction,
  GoogleState,
  SaveResult,
} from "../shared/settings-api";
import { isStrength } from "./pace";
import { loadPage, rendererPreload } from "./pages";
import { validateUpdate } from "./settings-validate";

export type SettingsStore = {
  form(): ConnectionForm;
  /** Applies the update; throws with a message for the user when a value is not usable. */
  apply(update: ConnectionUpdate): void;
  /** Does what the button says, if one was pressed, and tells how the connection stands. */
  google(win: BrowserWindow, action: GoogleAction | undefined): Promise<GoogleState>;
};

function isUpdate(value: unknown): value is ConnectionUpdate {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const v = value as Record<string, unknown>;
  const keys = v.keys as Record<string, unknown> | undefined;
  const isTexts = (list: unknown) =>
    Array.isArray(list) && list.every((text) => typeof text === "string");
  const isKey = (k: unknown) => k === null || typeof k === "string";

  return (
    typeof v.kaneoUrl === "string" &&
    typeof v.kaneoProjectId === "string" &&
    (v.llmApi === "anthropic" || v.llmApi === "openai") &&
    typeof v.llmUrl === "string" &&
    typeof v.llmModel === "string" &&
    typeof v.decidesItself === "boolean" &&
    typeof v.name === "string" &&
    typeof v.instructions === "string" &&
    typeof v.remembers === "boolean" &&
    typeof v.deciderUrl === "string" &&
    typeof v.deciderModel === "string" &&
    typeof v.intervalMinutes === "number" &&
    isStrength(v.strength) &&
    typeof v.togetherMinutes === "number" &&
    typeof v.looksForUpdates === "boolean" &&
    typeof v.takesCandidates === "boolean" &&
    isIdleAmount(v.idleAmount) &&
    typeof v.lively === "boolean" &&
    typeof v.judges === "boolean" &&
    typeof v.sharesApp === "boolean" &&
    typeof v.looks === "boolean" &&
    isTexts(v.looksAt) &&
    typeof v.cheers === "boolean" &&
    typeof v.picks === "boolean" &&
    typeof v.diary === "boolean" &&
    typeof v.quietFrom === "string" &&
    typeof v.quietTo === "string" &&
    typeof v.quietInCalls === "boolean" &&
    isTexts(v.notCalls) &&
    typeof v.quietInAppointments === "boolean" &&
    typeof v.tellsDay === "boolean" &&
    typeof v.tellsNext === "boolean" &&
    typeof v.tellsMail === "boolean" &&
    typeof v.stopsMail === "boolean" &&
    typeof v.sortsMail === "boolean" &&
    isTexts(v.calendars) &&
    typeof v.diaryAt === "string" &&
    typeof v.diaryFolder === "string" &&
    typeof v.learnsFromDiary === "boolean" &&
    typeof v.forgetHistory === "boolean" &&
    typeof keys === "object" &&
    keys !== null &&
    isKey(keys.kaneo) &&
    isKey(keys.llm) &&
    isKey(keys.decider)
  );
}

const googleActions: GoogleAction[] = ["set-up", "choose", "connect", "mail", "disconnect"];

/** Opens the settings window, or focuses it when it is already open. */
export function createSettingsWindowOpener(store: SettingsStore): () => BrowserWindow {
  let current: BrowserWindow | undefined;

  function isFromSettings(event: Electron.IpcMainInvokeEvent): boolean {
    return current !== undefined && !current.isDestroyed() && event.sender === current.webContents;
  }

  ipcMain.handle("seien:settings-load", (event) => {
    if (!isFromSettings(event)) {
      throw new Error("Not the settings window");
    }

    return store.form();
  });

  ipcMain.handle("seien:settings-folder", async (event) => {
    if (!isFromSettings(event)) {
      throw new Error("Not the settings window");
    }

    const { canceled, filePaths } = await dialog.showOpenDialog(current!, {
      properties: ["openDirectory", "createDirectory"],
    });

    return canceled ? undefined : filePaths[0];
  });

  ipcMain.handle("seien:settings-google", (event, action: unknown): Promise<GoogleState> => {
    if (!isFromSettings(event)) {
      throw new Error("Not the settings window");
    }

    return store.google(
      current!,
      googleActions.find((known) => known === action),
    );
  });

  ipcMain.handle("seien:settings-save", (event, update: unknown): SaveResult => {
    if (!isFromSettings(event)) {
      throw new Error("Not the settings window");
    }

    if (!isUpdate(update)) {
      return { ok: false, error: "The settings could not be read." };
    }

    const problem = validateUpdate(update);

    if (problem !== undefined) {
      return { ok: false, error: problem };
    }

    try {
      store.apply(update);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }

    return { ok: true };
  });

  return () => {
    if (current && !current.isDestroyed()) {
      current.focus();
      return current;
    }

    const win = new BrowserWindow({
      width: 520,
      height: 720,
      title: "seien settings",
      autoHideMenuBar: true,
      webPreferences: {
        preload: rendererPreload("settings"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    current = win;
    win.on("closed", () => {
      if (current === win) {
        current = undefined;
      }
    });
    loadPage(win, "settings");

    return win;
  };
}
