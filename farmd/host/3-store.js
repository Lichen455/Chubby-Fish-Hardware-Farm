// 3 · 持久化 store:env / layout / log 三种落盘共用同一模式
// (fs 只能直写工作区根 → 写工作区后 PowerShell Copy-Item 到大肥鱼农场目录)。

// 通用:把工作区文件复制到大肥鱼农场目录
async function copyToFarm(fs, srcTarget, destName) {
  const sub = ctx.get('subprocess')
  if (sub === undefined) return
  const src = fs.processPath(srcTarget)
  const esc = src.split('\\').join('\\\\')
  const destEsc = 'F:\\\\trae1\\\\大肥鱼农场\\\\' + destName
  const ps = 'Copy-Item -LiteralPath \"' + esc + '\" -Destination \"' + destEsc + '\" -Force'
  const exe = await sub.resolveExecutable('powershell')
  const h = sub.spawn({ argv: [exe, '-NoProfile', '-NonInteractive', '-Command', ps], cwd: ws, stdio: { stdin: 'ignore', stdout: { maxBytes: 2048 }, stderr: { maxBytes: 2048 } }, graceMs: 8000 })
  await h.done
}

// 启动回灌:读文件里的历史环境记录(兼容旧格式 {app,records:[..]} 与新数组格式)
async function loadEnv() {
  const fs = ctx.get('fs')
  if (fs === undefined) return
  try {
    const target = await fs.resolve('farmd-env-full.json', { cwd: ws })
    const txt = await fs.readText(target)
    if (typeof txt === 'string' && txt.length > 2) {
      const j = JSON.parse(txt)
      let arr = Array.isArray(j) ? j : (j && Array.isArray(j.records) ? j.records : null)
      if (arr && arr.length) {
        // 去重+按时间排序,并入内存
        const seen = Object.create(null)
        const merged = []
        for (const r of arr) { if (r && typeof r.t === 'number' && !seen[r.t]) { seen[r.t] = 1; merged.push(r) } }
        merged.sort((a, b) => a.t - b.t)
        if (merged.length > ENV_MEM_CAP) merged.splice(0, merged.length - ENV_MEM_CAP)
        state.env = merged
        envWrote = state.env.length
      }
    }
  } catch (e) { /* first run / empty */ }
}

// 追加式持久化:每次只把未写过的新记录追到文件末尾(历史一直累积,曲线可看全部)
async function writeEnv() {
  const fs = ctx.get('fs')
  if (fs === undefined) return
  state.envWriteErr = ''
  try {
    if (envWrote > state.env.length) envWrote = state.env.length   // 防御
    const fresh = state.env.slice(envWrote)                        // 本次要追加的新记录
    if (!fresh.length) return
    const target = await fs.resolve('farmd-env-full.json', { cwd: ws })
    let prev = ''
    try { const old = await fs.readText(target); if (typeof old === 'string') prev = old } catch (e2) { /* first */ }
    let oldArr = []
    if (prev && prev.length > 2) {
      try { const j = JSON.parse(prev); oldArr = Array.isArray(j) ? j : (j && Array.isArray(j.records) ? j.records : []) } catch (e3) { oldArr = [] }
    }
    let combined = oldArr.concat(fresh)
    if (combined.length > ENV_FILE_CAP) combined = combined.slice(-ENV_FILE_CAP)
    const payload = JSON.stringify(combined)
    await fs.writeText(target, payload)
    envWrote = state.env.length
    const sub = ctx.get('subprocess')
    if (sub !== undefined) {
      const src = fs.processPath(target)
      const esc = src.split('\\').join('\\\\')
      const destEsc = 'F:\\\\trae1\\\\大肥鱼农场\\\\farmd-env-full.json'
      const ps = 'Copy-Item -LiteralPath \"' + esc + '\" -Destination \"' + destEsc + '\" -Force'
      const exe = await sub.resolveExecutable('powershell')
      const h = sub.spawn({ argv: [exe, '-NoProfile', '-NonInteractive', '-Command', ps], cwd: ws, stdio: { stdin: 'ignore', stdout: { maxBytes: 2048 }, stderr: { maxBytes: 2048 } }, graceMs: 8000 })
      const o = await h.done
      if (o.exitCode !== 0) state.envWriteErr = 'copy exit ' + o.exitCode
      try { const back = await fs.readText(await fs.resolve('F:/trae1/大肥鱼农场/farmd-env-full.json')); state.envFileLen = typeof back === 'string' ? back.length : -1 } catch (e4) { state.envFileLen = 0 }
    }
    lastPersist = Date.now()
  } catch (e) {
    state.envFileLen = 0
    state.envWriteErr = String((e && e.message) || e)
  }
}

async function persistLayout() {
  const fs = ctx.get('fs')
  if (fs === undefined) return
  state.layoutErr = ''
  try {
    const payload = JSON.stringify(state.layout || { buildings: [] })
    const target = await fs.resolve('farm-layout.json', { cwd: ws })
    await fs.writeText(target, payload)
    await copyToFarm(fs, target, 'farm-layout.json')
  } catch (e) { state.layoutErr = String((e && e.message) || e) }
}

async function loadLayout() {
  const fs = ctx.get('fs')
  if (fs === undefined) return
  try {
    const target = await fs.resolve('farm-layout.json', { cwd: ws })
    const txt = await fs.readText(target)
    if (typeof txt === 'string' && txt.length > 0) {
      const j = JSON.parse(txt)
      if (j) state.layout = j
    }
  } catch (e) { /* first run */ }
}

async function flushLog() {
  if (!logBuf.length) return
  const fs = ctx.get('fs')
  if (fs === undefined) { logBuf = []; return }
  const lines = logBuf
  logBuf = []
  try {
    let prev = ''
    try { const wt = await fs.resolve('farmd-game.log', { cwd: ws }); const wt2 = await fs.readText(wt); if (typeof wt2 === 'string') prev = wt2 } catch (e2) { /* first */ }
    const merged = (prev + lines.join('\n') + '\n').slice(-16000)
    const target = await fs.resolve('farmd-game.log', { cwd: ws })
    await fs.writeText(target, merged)
    await copyToFarm(fs, target, 'farmd-game.log')
  } catch (e) { /* ignore */ }
  state.logLines += lines.length
}

async function logAppend(line) {
  logBuf.push('[' + new Date().toISOString() + '] ' + line)
  if (logBuf.length > 40) await flushLog()
}

