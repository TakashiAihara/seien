import { contextBridge, ipcRenderer } from "electron";

import type { MailApi, MailForm } from "../shared/mail-api";

const api: MailApi = {
  load: () => ipcRenderer.invoke("seien:mail-load"),
  open: (id) => ipcRenderer.invoke("seien:mail-open", id),
  judge: (id, said) => ipcRenderer.invoke("seien:mail-judge", id, said),
  onChange(listener) {
    ipcRenderer.on("seien:mail-changed", (_event, form: MailForm) => listener(form));
  },
};

contextBridge.exposeInMainWorld("seienMail", api);
