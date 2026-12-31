import { contextBridge, ipcRenderer } from "electron";

import type { MemoryApi, MemoryForm } from "../shared/memory-api";

const api: MemoryApi = {
  load: () => ipcRenderer.invoke("seien:memory-load"),
  save: (about, shown, text) => ipcRenderer.invoke("seien:memory-save", about, shown, text),
  review: () => ipcRenderer.invoke("seien:memory-review"),
  openFolder: () => ipcRenderer.invoke("seien:memory-open-folder"),
  amend: (about, note, text) => ipcRenderer.invoke("seien:memory-amend", about, note, text),
  forget: (about, note) => ipcRenderer.invoke("seien:memory-forget", about, note),
  undo: (id) => ipcRenderer.invoke("seien:memory-undo", id),
  onChange(listener) {
    ipcRenderer.on("seien:memory-changed", (_event, form: MemoryForm) => listener(form));
  },
};

contextBridge.exposeInMainWorld("seienMemory", api);
