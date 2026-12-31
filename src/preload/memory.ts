import { contextBridge, ipcRenderer } from "electron";

import type { MemoryApi, MemoryForm } from "../shared/memory-api";

const api: MemoryApi = {
  load: () => ipcRenderer.invoke("seien:memory-load"),
  save: (about, shown, text) => ipcRenderer.invoke("seien:memory-save", about, shown, text),
  review: () => ipcRenderer.invoke("seien:memory-review"),
  openFolder: () => ipcRenderer.invoke("seien:memory-open-folder"),
  onChange(listener) {
    ipcRenderer.on("seien:memory-changed", (_event, form: MemoryForm) => listener(form));
  },
};

contextBridge.exposeInMainWorld("seienMemory", api);
