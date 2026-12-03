const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("musicSync", {
  connect: credentials => ipcRenderer.invoke("subsonic:connect", credentials),
  restore: () => ipcRenderer.invoke("subsonic:restore"),
  getAlbums: () => ipcRenderer.invoke("subsonic:albums"),
  search: query => ipcRenderer.invoke("subsonic:search", query),
  getAlbum: id => ipcRenderer.invoke("subsonic:album", id),
  getCover: (id, size) => ipcRenderer.invoke("subsonic:cover", id, size),
  disconnect: () => ipcRenderer.invoke("subsonic:disconnect"),
  chooseDestination: () => ipcRenderer.invoke("device:choose-directory"),
  getDestination: () => ipcRenderer.invoke("device:get-directory"),
  listRemovableSupports: () => ipcRenderer.invoke("device:list-removable"),
  useRemovableSupport: mountPath => ipcRenderer.invoke("device:use-removable", mountPath),
  getDestinationSpace: () => ipcRenderer.invoke("device:get-space"),
  scanDestination: () => ipcRenderer.invoke("device:scan"),
  copySelected: albums => ipcRenderer.invoke("device:copy-selected", albums),
  onCopyProgress: callback => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("device:copy-progress", listener);
    return () => ipcRenderer.removeListener("device:copy-progress", listener);
  }
});
