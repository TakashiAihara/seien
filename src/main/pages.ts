import { join } from "node:path";
import { app, type BrowserWindow } from "electron";

export type Page = "index" | "bubble" | "settings" | "tasks" | "extensions" | "memory" | "mail";

/** The preload script that belongs to a page. */
export function rendererPreload(page: Page): string {
  return join(import.meta.dirname, `../preload/${page}.cjs`);
}

export function loadPage(win: BrowserWindow, page: Page): void {
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${page}.html`);
  } else {
    void win.loadFile(join(import.meta.dirname, `../renderer/${page}.html`));
  }
}
