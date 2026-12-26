const { contextBridge, ipcRenderer } = require('electron')
const api = {}
for (const name of [
  'inspect',
  'ping',
  'play',
  'repair',
  'cancel',
  'open',
  'copy',
  'folder',
  'choose',
  'save',
  'defaults',
]) {
  api[name] = (...args) => ipcRenderer.invoke('bellorn:' + name, ...args)
}
api.progress = (callback) => ipcRenderer.on('bellorn:progress', (_, data) => callback(data))
contextBridge.exposeInMainWorld('bellorn', Object.freeze(api))
