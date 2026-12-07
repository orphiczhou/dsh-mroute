/**
 * personal-core 参谋长浮窗：一个极小的 Electron 壳。
 * 页面与数据都由 DSH Host 的 `/.personal-core/ui` 路由提供，这里只负责开窗与窗口动作。
 * 不使用 remote / nodeIntegration；preload 只暴露最小窗口控制。
 */
const { app, BrowserWindow, ipcMain, shell, screen } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

const width = Number(process.env.DSH_PC_UI_WIDTH || 420)
const height = Number(process.env.DSH_PC_UI_HEIGHT || 720)
const alwaysOnTop = process.env.DSH_PC_UI_ALWAYS_ON_TOP !== '0'
const url = process.env.DSH_PC_UI_URL
const logFile = path.join(process.env.DSH_PC_UI_PROFILE || app.getPath('userData'), 'helper.log')

function log(message) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${message}\n`, 'utf8')
  } catch { /* ignore */ }
}

let win

function createWindow() {
  log(`create window url=${url ? 'set' : 'missing'}`)
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const area = display.workArea
  const winWidth = Number.isFinite(width) ? Math.min(width, Math.max(320, area.width - 120)) : 420
  const winHeight = Number.isFinite(height) ? Math.min(height, Math.max(480, area.height - 140)) : 720
  win = new BrowserWindow({
    width: winWidth,
    height: winHeight,
    x: Math.max(area.x, area.x + area.width - winWidth - 80),
    y: area.y + 48,
    minWidth: 360,
    minHeight: 480,
    frame: false,
    show: true,
    title: '参谋长',
    autoHideMenuBar: true,
    backgroundColor: '#12161d',
    resizable: true,
    alwaysOnTop,
    skipTaskbar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  if (alwaysOnTop) win.setAlwaysOnTop(true, 'floating')
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (typeof target === 'string' && target !== '') shell.openExternal(target).catch(() => {})
    return { action: 'deny' }
  })
  win.webContents.on('did-fail-load', (_event, code, description, failedUrl) => {
    log(`did-fail-load code=${code} desc=${description} url=${failedUrl ? 'set' : 'missing'}`)
  })
  win.webContents.on('did-finish-load', () => {
    log('did-finish-load')
    if (alwaysOnTop) win.setAlwaysOnTop(true, 'floating')
    win.show()
    win.focus()
  })
  win.webContents.on('console-message', (_event, level, message) => {
    log(`console level=${level} ${String(message).slice(0, 300)}`)
  })
  win.on('close', () => log('window close'))
  win.on('closed', () => { log('window closed'); win = undefined; app.quit() })
  win.webContents.on('render-process-gone', (_event, details) => log(`render-process-gone reason=${details?.reason || 'unknown'}`))
  win.loadURL(url).catch((error) => log(`loadURL rejected: ${error instanceof Error ? error.message : String(error)}`))
}

ipcMain.on('pc:window-minimize', () => { if (win) win.minimize() })
ipcMain.on('pc:window-close', () => { if (win) win.close() })

app.on('before-quit', () => log('before-quit'))
process.on('exit', (code) => log(`process exit code=${code}`))
app.on('window-all-closed', () => { log('window-all-closed'); app.quit() })
app.whenReady().then(createWindow).catch((error) => {
  log(`failed to create window: ${error instanceof Error ? error.message : String(error)}`)
  app.quit()
})
