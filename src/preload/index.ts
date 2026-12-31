import { contextBridge, ipcRenderer } from "electron";

import type { SeienApi } from "../shared/api";
import { isPerformance } from "../shared/performance";

const api: SeienApi = {
  loadAvatar: () => ipcRenderer.invoke("seien:load-avatar"),

  onAvatarChanged: (listener) => {
    ipcRenderer.on("seien:avatar-changed", () => listener());
  },

  onPerform: (listener) => {
    ipcRenderer.on("seien:perform", (_event, performance: unknown) => {
      if (isPerformance(performance)) {
        listener(performance);
      }
    });
  },

  setHit: (hit) => {
    ipcRenderer.send("seien:set-hit", hit);
  },

  dragStart: () => {
    ipcRenderer.send("seien:drag-start");
  },

  dragMove: () => {
    ipcRenderer.send("seien:drag-move");
  },

  dragEnd: (released) => {
    ipcRenderer.send("seien:drag-end", released);
  },

  resizeBy: (steps) => {
    ipcRenderer.send("seien:resize-by", steps);
  },

  openMenu: () => {
    ipcRenderer.send("seien:open-menu");
  },
};

contextBridge.exposeInMainWorld("seien", api);
