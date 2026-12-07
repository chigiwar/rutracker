import { join } from 'node:path'
import { BrowserWindow, app, nativeTheme } from 'electron'
import { registerIpc } from './ipc.ts'
import { setMenu } from './menu.ts'

let mainWindow: BrowserWindow | null = null

let isImporting = () => false

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1f1e' : '#ffffff',
    autoHideMenuBar: true,
    ...(process.platform === 'darwin' && { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 19 } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })

  mainWindow = win
  // On macOS the app goes on without a window. During an import the window is only hidden, because the
  // page is what knows how the import ends.
  win.on('close', (event) => {
    if (process.platform !== 'darwin' || !isImporting()) return
    event.preventDefault()
    if (!win.isFullScreen()) return win.hide()
    win.once('leave-full-screen', () => win.hide()) // hiding it earlier leaves a black screen
    win.setFullScreen(false)
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => {
    if (event.url !== win.webContents.getURL()) event.preventDefault() // the page may only reload itself
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

function showWindow(): void {
  if (!mainWindow) return createWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function start(): void {
  app.on('second-instance', showWindow)
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  void app.whenReady().then(() => {
    const background = registerIpc(() => mainWindow)
    isImporting = background.isImporting
    app.on('before-quit', (event) => {
      const stopped = background.stopImport()
      if (!stopped) return
      event.preventDefault()
      void stopped.then(() => app.quit())
    })

    setMenu()
    createWindow()
    app.on('activate', showWindow)
  })
}

// Two copies would import into the same database. The first one gets `second-instance` instead.
if (app.requestSingleInstanceLock()) start()
else app.quit()
