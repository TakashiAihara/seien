import { contextBridge, ipcRenderer } from "electron";

import type { BubbleApi, BubbleView } from "../shared/bubble-api";
import type { Emotion } from "../shared/performance";

type Tail = "bottom" | "left" | "right";

const api: BubbleApi & { onTail(listener: (tail: Tail) => void): void } = {
  onShow: (listener) => {
    ipcRenderer.on("seien:bubble-show", (_event, view: BubbleView) => listener(view));
  },

  // No check here: a sandboxed preload cannot load the chunk that code shared with the avatar's
  // preload ends up in. The mood comes from the main process, which has checked it.
  onMood: (listener) => {
    ipcRenderer.on("seien:bubble-mood", (_event, mood: Emotion) => listener(mood));
  },

  onAppear: (listener) => {
    ipcRenderer.on("seien:bubble-appear", () => listener());
  },

  onTail: (listener) => {
    ipcRenderer.on("seien:bubble-tail", (_event, tail: unknown) => {
      if (tail === "bottom" || tail === "left" || tail === "right") {
        listener(tail);
      }
    });
  },

  answer: (viewId, action) => {
    ipcRenderer.send("seien:bubble-answer", viewId, action);
  },

  talk: (viewId, text) => {
    ipcRenderer.send("seien:bubble-talk", viewId, text);
  },

  dragStart: () => {
    ipcRenderer.send("seien:bubble-drag-start");
  },

  dragMove: () => {
    ipcRenderer.send("seien:bubble-drag-move");
  },

  dragEnd: () => {
    ipcRenderer.send("seien:bubble-drag-end");
  },

  resize: (width, height) => {
    ipcRenderer.send("seien:bubble-resize", width, height);
  },
};

contextBridge.exposeInMainWorld("seienBubble", api);
