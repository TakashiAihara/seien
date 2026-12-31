import { contextBridge, ipcRenderer } from "electron";

import type { ExtensionsApi, ServerRow } from "../shared/extensions-api";

const api: ExtensionsApi = {
  load: () => ipcRenderer.invoke("seien:extensions-load"),
  save: (servers) => ipcRenderer.invoke("seien:extensions-save", servers),
  setFree: (server, tool, free) => ipcRenderer.invoke("seien:extensions-free", server, tool, free),
  retry: (server) => ipcRenderer.invoke("seien:extensions-retry", server),
  onChange(listener) {
    ipcRenderer.on("seien:extensions-changed", (_event, rows: ServerRow[]) => listener(rows));
  },
};

contextBridge.exposeInMainWorld("seienExtensions", api);
