import { BrowserWindow, ipcMain, screen } from "electron";

import { type BubbleAction, type BubbleView, isBubbleAction } from "../shared/bubble-api";
import { placeBubble } from "./bubble-placement";
import { loadPage, rendererPreload } from "./pages";

// Wide enough for the bubble's largest width (320) plus the margins that hold the tail.
const defaultSize = { width: 348, height: 160 };
const maxSize = { width: 360, height: 400 };

export type Bubble = {
  show(view: BubbleView, options?: { hideAfterMs?: number }): void;
  hide(): void;
  isVisible(): boolean;
  /** Moves the bubble back next to the avatar, for example after the avatar was dragged. */
  follow(): void;
};

export function createBubble(
  avatar: BrowserWindow,
  onAnswer: (action: BubbleAction) => void,
): Bubble {
  const win = new BrowserWindow({
    ...defaultSize,
    show: false,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    parent: avatar,
    webPreferences: {
      preload: rendererPreload("bubble"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  let size = { ...defaultSize };
  let hideTimer: NodeJS.Timeout | undefined;
  let ready = false;
  let pending: BubbleView | undefined;

  function place(): void {
    if (win.isDestroyed() || avatar.isDestroyed()) {
      return;
    }

    const avatarBounds = avatar.getBounds();
    const display = screen.getDisplayMatching(avatarBounds);
    const placed = placeBubble(avatarBounds, size, display.workArea);
    win.setBounds({ x: placed.x, y: placed.y, ...size });
    win.webContents.send("seien:bubble-tail", placed.tail);
  }

  function isFromBubble(event: Electron.IpcMainEvent): boolean {
    return !win.isDestroyed() && event.sender === win.webContents;
  }

  function onAnswerMessage(event: Electron.IpcMainEvent, action: unknown): void {
    if (isFromBubble(event) && isBubbleAction(action)) {
      onAnswer(action);
    }
  }

  function onResize(event: Electron.IpcMainEvent, width: unknown, height: unknown): void {
    if (!isFromBubble(event) || typeof width !== "number" || typeof height !== "number") {
      return;
    }

    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      return;
    }

    size = {
      width: Math.min(Math.max(Math.ceil(width), 120), maxSize.width),
      height: Math.min(Math.max(Math.ceil(height), 60), maxSize.height),
    };
    place();

    if (!win.isVisible()) {
      win.showInactive();
    }
  }

  ipcMain.on("seien:bubble-answer", onAnswerMessage);
  ipcMain.on("seien:bubble-resize", onResize);

  win.webContents.once("did-finish-load", () => {
    ready = true;

    if (pending) {
      win.webContents.send("seien:bubble-show", pending);
      pending = undefined;
    }
  });

  win.on("closed", () => {
    ipcMain.off("seien:bubble-answer", onAnswerMessage);
    ipcMain.off("seien:bubble-resize", onResize);
  });

  avatar.on("move", place);
  loadPage(win, "bubble");

  function hide(): void {
    clearTimeout(hideTimer);
    hideTimer = undefined;

    if (!win.isDestroyed()) {
      win.hide();
    }
  }

  return {
    show(view, options = {}) {
      clearTimeout(hideTimer);
      hideTimer = undefined;

      if (win.isDestroyed()) {
        return;
      }

      // Lay the new text out at full width; the page then reports the size it needs
      // (seien:bubble-resize), and the window is shown or fitted to it.
      win.setSize(defaultSize.width, size.height);

      if (ready) {
        win.webContents.send("seien:bubble-show", view);
      } else {
        pending = view;
      }

      if (options.hideAfterMs !== undefined) {
        hideTimer = setTimeout(hide, options.hideAfterMs);
      }
    },

    hide,

    isVisible() {
      return !win.isDestroyed() && win.isVisible();
    },

    follow: place,
  };
}
