import { contextBridge, ipcRenderer } from "electron";

import { livelinesses, type Point, type SeienApi } from "../shared/api";
import { isPerformance } from "../shared/performance";

function isPoint(value: unknown): value is Point {
  const { x, y } = (value ?? {}) as Partial<Point>;

  return Number.isFinite(x) && Number.isFinite(y);
}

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

  onDoze: (listener) => {
    ipcRenderer.on("seien:doze", (_event, dozing: unknown) => listener(dozing === true));
  },

  onLiveliness: (listener) => {
    ipcRenderer.on("seien:liveliness", (_event, value: unknown) =>
      listener(livelinesses.find((one) => one === value) ?? "still"),
    );
  },

  onGaze: (listener) => {
    ipcRenderer.on("seien:gaze", (_event, point: unknown) =>
      listener(isPoint(point) ? { x: point.x, y: point.y } : null),
    );
  },

  petted: () => {
    ipcRenderer.send("seien:petted");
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
