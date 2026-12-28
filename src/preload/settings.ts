import { contextBridge, ipcRenderer } from "electron";

import type { SettingsApi } from "../shared/settings-api";

const api: SettingsApi = {
  load: () => ipcRenderer.invoke("seien:settings-load"),
  save: (update) => ipcRenderer.invoke("seien:settings-save", update),
};

contextBridge.exposeInMainWorld("seienSettings", api);
