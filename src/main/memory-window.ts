import { BrowserWindow, ipcMain } from "electron";

import { type MemoryForm, type MemoryResult, type Notebook, notebooks } from "../shared/memory-api";
import { saveNotes } from "./memory-save";
import { loadPage, rendererPreload } from "./pages";

export type MemoryPage = {
  form(): MemoryForm;
  /** Writes a file; throws when that fails. */
  write(about: Notebook, text: string): void;
  review(): Promise<string>;
  openFolder(): Promise<void>;
  /** These throw with a message for the user when they cannot be done. */
  amend(about: Notebook, note: string, text: string): void;
  forget(about: Notebook, note: string): void;
  undo(id: string): void;
  clearTalks(): void;
  saveWay(file: string, text: string): void;
  removeWay(file: string): void;
  wakeWay(file: string): void;
  onChange(listener: () => void): void;
};

function resultOf(work: () => void): MemoryResult {
  try {
    work();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  return { ok: true };
}

function notebookOf(value: unknown): Notebook {
  const about = notebooks.find((notebook) => notebook === value);

  if (!about) {
    throw new Error("There is no such file.");
  }

  return about;
}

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
  handle("seien:memory-amend", (about, note, text) =>
    resultOf(() => page.amend(notebookOf(about), String(note), String(text))),
  );
  handle("seien:memory-forget", (about, note) =>
    resultOf(() => page.forget(notebookOf(about), String(note))),
  );
  handle("seien:memory-undo", (id) => resultOf(() => page.undo(String(id))));
  handle("seien:memory-clear-talks", () => resultOf(() => page.clearTalks()));
  handle("seien:memory-way-save", (file, text) =>
    resultOf(() => page.saveWay(String(file), String(text))),
  );
  handle("seien:memory-way-remove", (file) => resultOf(() => page.removeWay(String(file))));
  handle("seien:memory-way-wake", (file) => resultOf(() => page.wakeWay(String(file))));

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
