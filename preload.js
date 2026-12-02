const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("musicSync", {
  connect: credentials => ipcRenderer.invoke("subsonic:connect", credentials),
  restore: () => ipcRenderer.invoke("subsonic:restore"),
  getAlbums: () => ipcRenderer.invoke("subsonic:albums"),
  search: query => ipcRenderer.invoke("subsonic:search", query),
  getAlbum: id => ipcRenderer.invoke("subsonic:album", id),
  getCover: (id, size) => ipcRenderer.invoke("subsonic:cover", id, size),
  disconnect: () => ipcRenderer.invoke("subsonic:disconnect")
});
