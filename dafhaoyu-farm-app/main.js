// 大肥鱼农场 · DSH 窗口承载壳(main.js) v4
// 职责只有一个:作为 DSH 图标的"窗口宿主",把 DSH 页面渲染在 Electron 窗口里。
// 绝不自己采样、绝不写任何农场数据文件——数据/采样/落盘全在 DSH 插件那侧(唯一数据源)。
// v4 记忆窗口:记录上次窗口 大小/位置/是否最大化 → 下次启动自动恢复(存在 Electron userData,不碰农场文件)
// 沿用 v2/v3:无系统标题栏+深色农场顶栏、原生按钮着色、圆角、单实例锁、CORS、DSH 死后自退、
//   随 DSH 启动隐藏预热 → 点图标秒开、无菜单栏、计时日志、窗口状态日志

const { app, BrowserWindow, Menu, screen } = require('electron')
const fs = require('fs')
const path = require('path')
const http = require('http')

const DSH = 'http://127.0.0.1:3080'
const PORT = 3481
const DEF_W = 1360
const DEF_H = 840
const MIN_W = 400
const MIN_H = 300

let win = null
let wantShow = false
let currentPage = ''
let lastNav = 0
let stateTimer = null

// 窗口状态文件(在 Electron 自己的 userData,不进农场目录)
function stateFile() { return path.join(app.getPath('userData'), 'dafhaoyu-farm-window.json') }

function loadWindowState() {
  try {
    const p = stateFile()
    if (!fs.existsSync(p)) return null
    const j = JSON.parse(fs.readFileSync(p, 'utf8'))
    const w = Math.max(MIN_W, Number(j.width) || DEF_W)
    const h = Math.max(MIN_H, Number(j.height) || DEF_H)
    const x = Number(j.x)
    const y = Number(j.y)
    if (typeof x !== 'number' || typeof y !== 'number') return null
    // 可见性:窗口中心要在某一块显示器工作区内(拔了外屏也不至于开在屏幕外)
    const cx = x + w / 2, cy = y + h / 2
    const ok = screen.getAllDisplays().some((d) => {
      const b = d.workArea
      return cx >= b.x - 40 && cy >= b.y - 40 && cx <= b.x + b.width + 40 && cy <= b.y + b.height + 40
    })
    if (!ok) return null
    return { x, y, width: w, height: h, maximized: !!j.maximized }
  } catch (e) { return null }
}

function saveWindowState() {
  if (!win || win.isDestroyed()) return
  try {
    const n = win.getNormalBounds()
    const st = { x: n.x, y: n.y, width: n.width, height: n.height, maximized: win.isMaximized(), savedAt: Date.now() }
    fs.writeFileSync(stateFile(), JSON.stringify(st, null, 2))
    jl('window-save ' + n.x + ',' + n.y + ' ' + Math.round(n.width) + 'x' + Math.round(n.height) + (st.maximized ? ' max' : ''))
  } catch (e) { /* ignore */ }
}

function debouncedSave() {
  if (stateTimer) clearTimeout(stateTimer)
  stateTimer = setTimeout(() => { stateTimer = null; saveWindowState() }, 400)
}

function jl(line) {
  try {
    const body = JSON.stringify({ line: '[shell] ' + line })
    const r = http.request({
      hostname: '127.0.0.1', port: 3080, path: '/farmd/log', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    })
    r.on('error', () => { /* ignore */ })
    r.write(body)
    r.end()
  } catch (e) { /* ignore */ }
}

const SHELL_CSS = `
#farm-shell-top {
  position: fixed; top: 0; left: 0; right: 0; height: 32px; z-index: 2147483000;
  display: flex; align-items: center; gap: 8px; padding: 0 12px 0 16px;
  font: 600 14px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: rgba(238,238,238,.92); letter-spacing: .4px;
  background: rgba(14,18,26,.88);
  border-bottom: 1px solid rgba(255,255,255,.07);
  box-shadow: inset 0 -1px 0 rgba(0,0,0,.35);
  -webkit-app-region: drag; user-select: none;
}
#farm-shell-top .s-live { width: 8px; height: 8px; border-radius: 50%; background: #4fae6b; box-shadow: 0 0 8px rgba(79,174,107,.9); }
#farm-shell-top .s-title { flex: 1; }
/* 页面自己顶部的状态胶囊/提示,顶栏存在时下移,避免被顶栏盖住 */
html[data-farm-shell="1"] #boot { top: 44px !important; }
`
function stylePage(wc) {
  const js = `(() => {
    if (!document.documentElement) return; document.documentElement.setAttribute('data-farm-shell','1'); if (document.getElementById('farm-shell-top') || !document.body) return;
    var d = document.createElement('div');
    d.id = 'farm-shell-top';
    d.innerHTML = '<span class="s-live"></span><span class="s-title">🌾 大肥鱼农场</span>';
    document.body.appendChild(d);
  })()`
  try { wc.insertCSS(SHELL_CSS) } catch (e) { /* ignore */ }
  try { wc.executeJavaScript(js, true).catch(function(){}) } catch (e) { /* ignore */ }
}

function ensureWindow() {
  if (win) return win
  const st = loadWindowState()
  const opts = {
    width: st ? st.width : DEF_W,
    height: st ? st.height : DEF_H,
    minWidth: MIN_W, minHeight: MIN_H,
    title: '大肥鱼农场',
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0e14',
    roundedCorners: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0e121a', symbolColor: '#e8e8e8', height: 32 },
    webPreferences: { nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
  }
  if (st) { opts.x = st.x; opts.y = st.y }
  win = new BrowserWindow(opts)
  if (!st) {
    // 首次:主屏工作区居中
    const b = screen.getPrimaryDisplay().workArea
    win.setPosition(Math.round(b.x + (b.width - DEF_W) / 2), Math.round(b.y + (b.height - DEF_H) / 2))
  }
  jl('window-restore ' + (st ? st.x + ',' + st.y + ' ' + st.width + 'x' + st.height + (st.maximized ? ' max' : '') : 'default-center'))
  win.on('resize', () => debouncedSave())
  win.on('move', () => debouncedSave())
  win.on('maximize', () => debouncedSave())
  win.on('unmaximize', () => debouncedSave())
  win.on('closed', () => { clearTimeout(stateTimer); stateTimer = null; win = null; currentPage = '' })
  win.webContents.on('did-finish-load', () => {
    stylePage(win.webContents)
    jl('page-loaded /' + currentPage + ' took ' + (Date.now() - lastNav) + 'ms')
    if (wantShow && win && !win.isDestroyed()) {
      wantShow = false
      if (st && st.maximized && !win.isMaximized()) win.maximize()
      if (win.isMinimized()) win.restore()
      win.show()
    }
  })
  win.webContents.on('did-fail-load', (evt, code, desc) => {
    if (!win || win.isDestroyed()) return
    jl('page-load-fail ' + code + ' ' + String(desc || '').slice(0, 120))
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      '<!doctype html><html><body style="background:#0b0e14;color:#eee;font-family:sans-serif;padding:24px">' +
      '<h2 style="margin:0 0 8px">🌾 大肥鱼农场</h2><p style="color:#aaa">DSH 页面暂不可达(' + code + ')。请确认 DSH 正在运行。</p></body></html>'))
    if (!win.isDestroyed()) win.show()
  })
  return win
}

function nav(page, show) {
  const p = typeof page === 'string' && /^[a-zA-Z0-9_\-]+$/.test(page) ? page : 'farmd'
  const w = ensureWindow()
  const url = DSH + '/' + p
  const cur = (win && !win.isDestroyed()) ? win.webContents.getURL().split('?')[0] : ''
  wantShow = show === true
  if (cur === url && wantShow) {
    jl('open page /' + p + ' (instant, already loaded)')
    wantShow = false
    if (win.isMinimized()) win.restore()
    win.show()
    return
  }
  currentPage = p
  lastNav = Date.now()
  jl('open page /' + p + ' (loading)')
  win.loadURL(url)
  setTimeout(() => { if (wantShow && win && !win.isDestroyed() && !win.isVisible()) { wantShow = false; win.show() } }, 2000)
}

function listen() {
  const srv = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', '*')
    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return }
    const u = req.url || '/'
    const path = u.indexOf('?') >= 0 ? u.slice(0, u.indexOf('?')) : u
    const qsArr = (u.split('?')[1] || '').split('&').filter(Boolean)
    const qs = new Map(qsArr.map((kv) => { const seg = kv.split('='); return [decodeURIComponent(seg[0] || ''), decodeURIComponent(seg[1] || '')] }))
    if (path === '/open') {
      nav(qs.get('page') || 'farmd', true)
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.end('{"ok":true}')
      return
    }
    res.statusCode = 404
    res.end('404')
  })
  srv.listen(PORT, '127.0.0.1', () => { console.log('farm-shell ready :' + PORT); jl('shell up :' + PORT + ' v4 min' + MIN_W + 'x' + MIN_H) })
}

Menu.setApplicationMenu(null)

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus() } })

  let misses = 0
  setInterval(() => {
    const r = http.get(DSH + '/farmd/state', (res) => { res.resume(); misses = 0 })
    r.on('error', () => { misses++ })
    r.setTimeout(2000, () => { r.destroy(); misses++ })
    if (misses >= 8) { jl('dsh-gone quit'); app.quit() }
  }, 6000)

  app.whenReady().then(() => {
    listen()
    const w = ensureWindow()
    nav('farmd', false)
    // 首帧稳定后存一轮初始状态(让记忆文件尽早存在)
    setTimeout(() => { saveWindowState() }, 1500)
  })
}

app.on('window-all-closed', () => { /* keep alive */ })
