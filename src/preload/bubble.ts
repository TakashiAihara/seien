import { contextBridge, ipcRenderer } from "electron";

import type { BubbleApi, BubbleView } from "../shared/bubble-api";

type Tail = "bottom" | "left" | "right";

const api: BubbleApi & { onTail(listener: (tail: Tail) => void): void } = {
  onShow: (listener) => {
    ipcRenderer.on("seien:bubble-show", (_event, view: BubbleView) => listener(view));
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

  resize: (width, height) => {
    ipcRenderer.send("seien:bubble-resize", width, height);
  },
};

contextBridge.exposeInMainWorld("seienBubble", api);
