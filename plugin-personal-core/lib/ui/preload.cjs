/** 只暴露最小窗口动作；页面数据全部走 Host 同源 HTTP。 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pcWindow', {
  minimize: () => ipcRenderer.send('pc:window-minimize'),
  close: () => ipcRenderer.send('pc:window-close'),
})
