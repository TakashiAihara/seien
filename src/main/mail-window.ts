import { BrowserWindow, ipcMain } from "electron";

import type { MailForm } from "../shared/mail-api";
import { loadPage, rendererPreload } from "./pages";

/** Opens the window with what seien made of the mail, or focuses it when it is already open. */
export function createMailWindowOpener(options: {
  form: () => MailForm;
  open: (id: string) => void;
  judge: (id: string, said: "wanted" | "unwanted") => void;
}): { open: () => BrowserWindow; refresh: () => void } {
  let current: BrowserWindow | undefined;

  function requireMailWindow(event: Electron.IpcMainInvokeEvent): void {
    if (!current || current.isDestroyed() || event.sender !== current.webContents) {
      throw new Error("Not the mail window");
    }
  }

  ipcMain.handle("seien:mail-load", (event) => {
    requireMailWindow(event);

    return options.form();
  });

  ipcMain.handle("seien:mail-open", (event, id: unknown) => {
    requireMailWindow(event);

    if (typeof id === "string") {
      options.open(id);
    }
  });

  ipcMain.handle("seien:mail-judge", (event, id: unknown, said: unknown) => {
    requireMailWindow(event);

    if (typeof id === "string" && (said === "wanted" || said === "unwanted")) {
      options.judge(id, said);
    }
  });

  return {
    refresh() {
      if (current && !current.isDestroyed()) {
        current.webContents.send("seien:mail-changed", options.form());
      }
    },

    open() {
      if (current && !current.isDestroyed()) {
        current.focus();
        return current;
      }

      const win = new BrowserWindow({
        width: 760,
        height: 640,
        title: "seien mail",
        autoHideMenuBar: true,
        webPreferences: {
          preload: rendererPreload("mail"),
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
      loadPage(win, "mail");

      return win;
    },
  };
}
