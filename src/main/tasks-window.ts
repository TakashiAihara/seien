import { BrowserWindow, ipcMain } from "electron";

import type { TaskChange, TaskChangeResult } from "../shared/tasks-api";
import { loadPage, rendererPreload } from "./pages";
import { readChange, type TaskList } from "./task-list";

/** Opens the window with seien's own task list, or focuses it when it is already open. */
export function createTasksWindowOpener(options: {
  tasks: TaskList;
  /** Told about every change the user made. */
  changed: (change: TaskChange) => void;
}): () => BrowserWindow {
  const { tasks } = options;
  let current: BrowserWindow | undefined;

  function requireTasksWindow(event: Electron.IpcMainInvokeEvent): void {
    if (!current || current.isDestroyed() || event.sender !== current.webContents) {
      throw new Error("Not the tasks window");
    }
  }

  ipcMain.handle("seien:tasks-load", (event) => {
    requireTasksWindow(event);

    return tasks.all();
  });

  ipcMain.handle("seien:tasks-change", (event, value: unknown): TaskChangeResult => {
    requireTasksWindow(event);
    const change = readChange(value);

    if (!change) {
      return { ok: false, error: "Enter what to do, and a day that exists." };
    }

    try {
      tasks.change([change]);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }

    options.changed(change);

    return { ok: true };
  });

  tasks.onChange(() => {
    if (current && !current.isDestroyed()) {
      current.webContents.send("seien:tasks-changed", tasks.all());
    }
  });

  return () => {
    if (current && !current.isDestroyed()) {
      current.focus();
      return current;
    }

    const win = new BrowserWindow({
      width: 720,
      height: 600,
      title: "seien tasks",
      autoHideMenuBar: true,
      webPreferences: {
        preload: rendererPreload("tasks"),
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
    loadPage(win, "tasks");

    return win;
  };
}
