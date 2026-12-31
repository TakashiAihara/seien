import { contextBridge, ipcRenderer } from "electron";

import type { OwnTask, TasksApi } from "../shared/tasks-api";

const api: TasksApi = {
  load: () => ipcRenderer.invoke("seien:tasks-load"),
  change: (change) => ipcRenderer.invoke("seien:tasks-change", change),
  onChange(listener) {
    ipcRenderer.on("seien:tasks-changed", (_event, tasks: OwnTask[]) => listener(tasks));
  },
};

contextBridge.exposeInMainWorld("seienTasks", api);
