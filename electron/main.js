/**
 * TypeWords Electron 主进程
 *
 * 生产模式:通过自定义协议 app:// 加载 Nuxt 静态构建产物(.output/public),
 * 任意未命中文件的路径回退到 index.html(SPA fallback),保证刷新/深链可用。
 * 开发模式:设置 ELECTRON_START_URL(如 http://localhost:5567)后加载 dev server。
 */
const { app, BrowserWindow, protocol, net, shell, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const tts = require('./tts.js')

const DEV_START_URL = process.env.ELECTRON_START_URL
const APP_SCHEME = 'app'
const APP_HOST = 'typewords'

// 调试:用独立 userData 启动第二实例,避免与已运行的应用的单实例锁冲突
if (process.env.ELECTRON_USER_DATA) {
  app.setPath('userData', process.env.ELECTRON_USER_DATA)
}

// 静态站点根目录(打包后在 asar 内,路径相对 electron/main.js)
const STATIC_ROOT = path.join(__dirname, '..', '.output', 'public')
const APP_INDEX_HTML = path.join(STATIC_ROOT, 'index.html')

// 标准化自定义协议,否则 fetch/CSP/绝对路径都无法正常工作
// stream: true 是 audio/video 等媒体元素经自定义协议加载的必要权限
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
])

let mainWindow = null

/** 窗口位置尺寸持久化 */
function getSavedBounds() {
  try {
    const file = path.join(app.getPath('userData'), 'window-state.json')
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch (e) {
    // 忽略损坏的状态文件
  }
  return null
}

function saveBounds(window) {
  try {
    if (window.isMinimized() || window.isMaximized()) return
    fs.writeFileSync(path.join(app.getPath('userData'), 'window-state.json'), JSON.stringify(window.getBounds()))
  } catch (e) {
    // 写入失败不影响使用
  }
}

/** 把静态目录挂到 app:// 协议,带 SPA 回退 */
function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async request => {
    const url = new URL(request.url)
    // app://typewords/<path>
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    const filePath = path.normalize(path.join(STATIC_ROOT, relative))
    if (process.env.ELECTRON_DEBUG) console.log('[protocol]', relative.slice(0, 80))

    // 防目录逃逸
    if (!filePath.startsWith(STATIC_ROOT)) {
      return new Response(null, { status: 403 })
    }

    if (fs.existsSync(filePath) && !fs.statSync(filePath).isDirectory()) {
      return net.fetch(pathToFileURL(filePath).toString())
    }
    // 本地未命中:课文音频等大体积资源不打包,按需从官方 CDN 下载并缓存到 userData
    if (REMOTE_ON_DEMAND_PREFIXES.some(p => relative.startsWith(p))) {
      try {
        const cached = await downloadToCache(relative)
        return net.fetch(pathToFileURL(cached).toString())
      } catch (err) {
        // 下载失败(离线等)返回 404,渲染层已有 TTS 回退
        console.log('[on-demand] download failed:', relative, err.message)
        return new Response(null, { status: 404 })
      }
    }
    // 目录 → index.html;未命中 → SPA 回退到应用入口
    const dirIndex = path.join(filePath, 'index.html')
    const target = relative && fs.existsSync(dirIndex) ? dirIndex : APP_INDEX_HTML
    return net.fetch(pathToFileURL(target).toString())
  })
}

/**
 * 按需下载缓存:安装包不内置课文音频(数百 MB),首次播放时从官方 CDN 拉取,
 * 缓存于 userData/article-audio/(扁平化命名避免路径注入),之后全部走本地。
 */
const REMOTE_CDN = 'https://files.typewords.cc/'
const REMOTE_ON_DEMAND_PREFIXES = ['sound/article/']
const onDiskCache = path.join(app.getPath('userData'), 'article-audio')
const inflight = new Map() // 同文件并发去重

function downloadToCache(relative) {
  if (inflight.has(relative)) return inflight.get(relative)
  const job = (async () => {
    const safeName = relative.replace(/[^\w.\-]+/g, '_') // 扁平化,杜绝目录逃逸
    const dest = path.join(onDiskCache, safeName)
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return dest
    const res = await net.fetch(REMOTE_CDN + encodeURI(relative), { signal: AbortSignal.timeout(60000) })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) throw new Error('empty body')
    fs.mkdirSync(onDiskCache, { recursive: true })
    const tmp = dest + '.tmp-' + process.pid
    fs.writeFileSync(tmp, buf)
    fs.renameSync(tmp, dest) // 原子落盘,避免并发写坏
    return dest
  })()
  inflight.set(
    relative,
    job.finally(() => inflight.delete(relative))
  )
  return job
}

function createWindow() {
  const saved = getSavedBounds()
  mainWindow = new BrowserWindow(
    Object.assign(
      {
        width: 1440,
        height: 900,
        minWidth: 1024,
        minHeight: 680,
        show: false,
        autoHideMenuBar: true,
        backgroundColor: '#fff',
        title: 'TypeWords',
        icon: path.join(__dirname, 'build', 'icon.png'),
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          spellcheck: false,
          preload: path.join(__dirname, 'preload.js'),
        },
      },
      saved || {}
    )
  )

  // 渲染进程日志转发到终端,便于排查问题
  mainWindow.webContents.on('console-message', event => {
    if (process.env.ELECTRON_DEBUG) console.log('[renderer]', event.message)
  })

  mainWindow.webContents.on('did-finish-load', () => {
    if (process.env.ELECTRON_DEBUG) {
      console.log('[loaded]', mainWindow.webContents.getURL(), 'title:', mainWindow.webContents.getTitle())
    }
    // ELECTRON_EVAL="<js表达式>" 在页面加载后执行并打印结果,用于打包版诊断
    if (process.env.ELECTRON_EVAL) {
      setTimeout(() => {
        mainWindow.webContents
          .executeJavaScript(`String(${process.env.ELECTRON_EVAL})`, true)
          .then(r => console.log('[eval]', r))
          .catch(err => console.log('[eval] error', err.message))
      }, 3000)
    }
    // ELECTRON_SCREENSHOT=path.png 可在加载完成后截图,用于调试验证
    if (process.env.ELECTRON_SCREENSHOT) {
      setTimeout(() => {
        mainWindow.webContents
          .capturePage()
          .then(img => fs.writeFileSync(process.env.ELECTRON_SCREENSHOT, img.toPNG()))
          .then(() => console.log('[screenshot]', process.env.ELECTRON_SCREENSHOT))
          .catch(err => console.log('[screenshot failed]', err))
      }, 4000)
    }
  })

  // 站外链接用系统浏览器打开,不在应用内开新窗
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    return { action: 'allow' }
  })

  // 兜底:应用内发生整页跳转到 http(s) 时也交给系统浏览器
  mainWindow.webContents.on('will-navigate', event => {
    const url = event.url
    if (/^https?:/.test(url) && !DEV_START_URL) {
      event.preventDefault()
      shell.openExternal(url)
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('close', () => saveBounds(mainWindow))
  mainWindow.on('closed', () => (mainWindow = null))

  if (DEV_START_URL) {
    mainWindow.loadURL(DEV_START_URL)
  } else {
    // ELECTRON_START_PATH=setting?index=4 可指定启动页,便于验证
    const startPath = (process.env.ELECTRON_START_PATH || '').replace(/^\/+/, '')
    mainWindow.loadURL(`${APP_SCHEME}://${APP_HOST}/${startPath}`)
  }
}

// 单实例:重复启动时聚焦已有窗口
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    registerAppProtocol()

    // 桌面 TTS(SAPI 桥):渲染层经 preload 的 window.desktopTTS 调用
    ipcMain.handle('tts:voices', () => tts.voices())
    ipcMain.handle('tts:speak', (_event, text, opts) => tts.speak(text, opts))
    ipcMain.handle('tts:cancel', () => tts.cancel())

    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('before-quit', () => {
    // PowerShell 常驻进程随应用退出
    tts.cancel().catch(() => {})
    tts.dispose()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
