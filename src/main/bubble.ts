import { BrowserWindow, ipcMain, screen } from "electron";

import {
  type BubbleAction,
  type BubbleView,
  isBubbleAction,
  maxTalkLength,
} from "../shared/bubble-api";
import type { Emotion } from "../shared/performance";
import { placeBubble } from "./bubble-placement";
import { loadPage, rendererPreload } from "./pages";

// Wide enough for the bubble's largest width (320) plus the margins that hold the tail.
const defaultSize = { width: 348, height: 160 };
const maxSize = { width: 360, height: 400 };

export type Bubble = {
  /** With `focus`, the keyboard goes to the bubble once it is on screen. */
  show(view: BubbleView, options?: { hideAfterMs?: number; focus?: boolean }): void;
  hide(): void;
  /** Gives the keyboard to the bubble when it is on screen. */
  focus(): void;
  /** Colors the bubble to match the avatar's expression. */
  setMood(mood: Emotion): void;
  isVisible(): boolean;
  /** Whether the window is gone, for example after Alt+F4; a new bubble is needed then. */
  isDestroyed(): boolean;
  /** Moves the bubble back next to the avatar, for example after the avatar was dragged. */
  follow(): void;
};

export function createBubble(
  avatar: BrowserWindow,
  on: {
    answer(viewId: number, action: BubbleAction): void;
    talk(viewId: number, text: string): void;
  },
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
  /** Whether something should be on screen; the page reports its size later than it is asked. */
  let wanted = false;
  let focusWanted = false;
  let pending: BubbleView | undefined;
  let mood: Emotion | undefined;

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

  function onAnswerMessage(event: Electron.IpcMainEvent, viewId: unknown, action: unknown): void {
    if (isFromBubble(event) && typeof viewId === "number" && isBubbleAction(action)) {
      on.answer(viewId, action);
    }
  }

  function onTalkMessage(event: Electron.IpcMainEvent, viewId: unknown, text: unknown): void {
    if (!isFromBubble(event) || typeof viewId !== "number" || typeof text !== "string") {
      return;
    }

    const words = text.trim().slice(0, maxTalkLength);

    if (words !== "") {
      on.talk(viewId, words);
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

    if (wanted && !win.isVisible()) {
      win.showInactive();
    }

    if (wanted && focusWanted) {
      focusWanted = false;
      win.focus();
    }
  }

  ipcMain.on("seien:bubble-answer", onAnswerMessage);
  ipcMain.on("seien:bubble-talk", onTalkMessage);
  ipcMain.on("seien:bubble-resize", onResize);

  win.webContents.once("did-finish-load", () => {
    ready = true;

    if (mood) {
      win.webContents.send("seien:bubble-mood", mood);
    }

    if (pending) {
      win.webContents.send("seien:bubble-show", pending);
      pending = undefined;
    }
  });

  win.on("closed", () => {
    ipcMain.off("seien:bubble-answer", onAnswerMessage);
    ipcMain.off("seien:bubble-talk", onTalkMessage);
    ipcMain.off("seien:bubble-resize", onResize);
    clearTimeout(hideTimer);

    if (!avatar.isDestroyed()) {
      avatar.off("move", place);
    }
  });

  avatar.on("move", place);
  loadPage(win, "bubble");

  function hide(): void {
    clearTimeout(hideTimer);
    hideTimer = undefined;
    wanted = false;
    focusWanted = false;
    pending = undefined;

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

      wanted = true;
      focusWanted = options.focus === true;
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

    focus() {
      if (!win.isDestroyed() && win.isVisible()) {
        win.focus();
      }
    },

    setMood(next) {
      mood = next;

      if (ready && !win.isDestroyed()) {
        win.webContents.send("seien:bubble-mood", next);
      }
    },

    isVisible() {
      return !win.isDestroyed() && win.isVisible();
    },

    isDestroyed() {
      return win.isDestroyed();
    },

    follow: place,
  };
}
