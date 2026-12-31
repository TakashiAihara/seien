import { contextBridge, ipcRenderer } from "electron";

import type { ExtensionsApi, ExtensionsState } from "../shared/extensions-api";

const api: ExtensionsApi = {
  load: () => ipcRenderer.invoke("seien:extensions-load"),
  save: (update) => ipcRenderer.invoke("seien:extensions-save", update),
  setFree: (server, tool, free) => ipcRenderer.invoke("seien:extensions-free", server, tool, free),
  retry: (server) => ipcRenderer.invoke("seien:extensions-retry", server),
  onChange(listener) {
    ipcRenderer.on("seien:extensions-changed", (_event, state: ExtensionsState) => listener(state));
  },
};

contextBridge.exposeInMainWorld("seienExtensions", api);
