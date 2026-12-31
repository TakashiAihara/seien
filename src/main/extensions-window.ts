import { BrowserWindow, ipcMain } from "electron";

import type { ExtensionsForm, ExtensionsResult, ExtensionsState } from "../shared/extensions-api";
import { loadPage, rendererPreload } from "./pages";

export type Extensions = {
  form(): ExtensionsForm;
  state(): ExtensionsState;
  /** Applies what the user typed; throws with a message for them when it is not usable. */
  save(servers: string, taskPlace: string): void;
  setFree(server: string, tool: string, free: boolean): void;
  retry(server: string): void;
  onChange(listener: () => void): void;
};

/** Opens the window with the servers that give the avatar tools, or focuses it when it is open. */
export function createExtensionsWindowOpener(extensions: Extensions): () => BrowserWindow {
  let current: BrowserWindow | undefined;

  function handle<T>(channel: string, work: (...args: unknown[]) => T): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!current || current.isDestroyed() || event.sender !== current.webContents) {
        throw new Error("Not the extensions window");
      }

      return work(...args);
    });
  }

  handle("seien:extensions-load", () => extensions.form());
  handle("seien:extensions-save", (update): ExtensionsResult => {
    const { servers, taskPlace } = (update ?? {}) as Record<string, unknown>;

    try {
      extensions.save(String(servers), String(taskPlace));
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }

    return { ok: true };
  });
  handle("seien:extensions-free", (server, tool, free) =>
    extensions.setFree(String(server), String(tool), free === true),
  );
  handle("seien:extensions-retry", (server) => extensions.retry(String(server)));

  extensions.onChange(() => {
    if (current && !current.isDestroyed()) {
      current.webContents.send("seien:extensions-changed", extensions.state());
    }
  });

  return () => {
    if (current && !current.isDestroyed()) {
      current.focus();
      return current;
    }

    const win = new BrowserWindow({
      width: 640,
      height: 760,
      title: "seien extensions",
      autoHideMenuBar: true,
      webPreferences: {
        preload: rendererPreload("extensions"),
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
    loadPage(win, "extensions");

    return win;
  };
}
