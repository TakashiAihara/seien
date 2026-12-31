import { BrowserWindow, ipcMain } from "electron";

import type { MemoryForm, Notebook } from "../shared/memory-api";
import { saveNotes } from "./memory-save";
import { loadPage, rendererPreload } from "./pages";

export type MemoryPage = {
  form(): MemoryForm;
  /** Writes a file; throws when that fails. */
  write(about: Notebook, text: string): void;
  review(): Promise<string>;
  openFolder(): Promise<void>;
  onChange(listener: () => void): void;
};

/** Opens the window with what seien remembers, or focuses it when it is already open. */
export function createMemoryWindowOpener(page: MemoryPage): () => BrowserWindow {
  let current: BrowserWindow | undefined;

  function handle<T>(channel: string, work: (...args: unknown[]) => T): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!current || current.isDestroyed() || event.sender !== current.webContents) {
        throw new Error("Not the memory window");
      }

      return work(...args);
    });
  }

  handle("seien:memory-load", () => page.form());
  handle("seien:memory-save", (about, shown, text) => saveNotes(page, about, shown, text));
  handle("seien:memory-review", () => page.review());
  handle("seien:memory-open-folder", () => page.openFolder());

  page.onChange(() => {
    if (current && !current.isDestroyed()) {
      current.webContents.send("seien:memory-changed", page.form());
    }
  });

  return () => {
    if (current && !current.isDestroyed()) {
      current.focus();
      return current;
    }

    const win = new BrowserWindow({
      width: 680,
      height: 760,
      title: "seien memory",
      autoHideMenuBar: true,
      webPreferences: {
        preload: rendererPreload("memory"),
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
    loadPage(win, "memory");

    return win;
  };
}
