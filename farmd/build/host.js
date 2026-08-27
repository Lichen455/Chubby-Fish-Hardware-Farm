// 大肥鱼农场 Host 组装 · 开篇
// 说明:这些 host/*.js 是"进入 apply(ctx) 之后"的源码片段,由 build.js 按文件名顺序拼接
// 成一个自包含的插件函数体(不依赖 import/require)。函数声明会被提升,顺序只影响可读性。
return {
  inject: ['timer'],
  apply(ctx) {
    const subprocess = ctx.get('subprocess')
    if (subprocess === undefined) return
    const sandbox = ctx.get('sandboxPolicy')
    let ws = ''
    if (sandbox && sandbox.workspaceRoot) ws = sandbox.workspaceRoot
    if (!ws) console.log('farm: no workspaceRoot, system sampling disabled')
    const web = ctx.get('webServer')

    // ---- 共享状态(纯数据;序列化时不带任何 live 对象) ----
    const state = {
      system: { cpu: 0, igpu: null, dgpu: null, igpuName: '', dgpuName: '', gpuAvail: false, mem: 0, memTotal: 0, memFree: 0, diskRead: 0, diskWrite: 0, sampledAt: 0, note: '' },
      behaviors: { toolCalls: 0, tools: {}, tokensInput: 0, tokensOutput: 0, tokensCacheRead: 0, tokensCacheWrite: 0, running: 0, idle: 0, errors: 0, status: 'idle', think: 0, thinkTokens: 0 },
      history: [],
      env: [],
      envFileLen: 0,
      envWriteErr: '',
      layout: null,
      layoutErr: '',
      logLines: 0,
    }
    const HISTORY_LEN = 60
    const ENV_INTERVAL = 5000
    const ENV_MEM_CAP = 60000          // 内存保留上限(≈3天,可看全部历史)
    const ENV_FILE_CAP = 200000        // 文件追加上限(超了裁最旧)
    let envWrote = 0                   // 已落盘记录数(做增量追加用)
    let smoothCpu = null
    let smoothMem = null
    let netPrevBytes = 0
    let netPrevTime = 0
    let busyWindow = []
    const BUSY_TH = 5
    const BUSY_N = 10
    let busyness = 0
    let networkKBs = 0
    let smoothLight = 0
    let lastLight = 0
    let envAccum = 0
    let lastPersist = 0
    let logBuf = []
    let samplingNow = false               // 采样防重入:上次没跑完不开下一轮,避免 powershell 并发堆积拖垮机器(2026-08 实坑:一度堆几十个 powershell,农场路由 7~51s)
  
// 1 · 采样器 sampler:系统负载(powershell → 纯数值)。只产数据,不碰 HTTP。
// 注:runCollected 依赖 subprocess 与 ws;结果写入 state.system / networkKBs / busyWindow。

const PS_SYSTEM = [
  '$os=Get-CimInstance Win32_OperatingSystem;',
  '$cpu = $null;',
  'try { $t = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor | Where-Object Name -eq "_Total"; $cpu = [math]::Round(($t | Select-Object -First 1).PercentProcessorTime,1) } catch { $cpu = $null };',
  'if($cpu -eq $null){ $cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average };',
  '$mt=$os.TotalVisibleMemorySize; $mf=$os.FreePhysicalMemory;',
  '$mem = if($mt){[math]::Round(100*($mt-$mf)/$mt,1)}else{0};',
  '$disk=Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk;',
  '$read=($disk|Measure-Object -Property DiskReadBytesPersec -Sum).Sum;',
  '$write=($disk|Measure-Object -Property DiskWriteBytesPersec -Sum).Sum;',
  '$net=Get-NetAdapterStatistics; $nb=(($net|Measure-Object -Property ReceivedBytes -Sum).Sum)+(($net|Measure-Object -Property SentBytes -Sum).Sum);',
  '[pscustomobject]@{cpu=if($cpu){$cpu}else{0};mem=$mem;mt=$mt;mf=$mf;read=if($read){[math]::Round($read,0)}else{0};write=if($write){[math]::Round($write,0)}else{0};nb=if($nb){$nb}else{0}}|ConvertTo-Json -Compress',
].join('\n')

const GPU_PS = [
  '$bs=[char]92; $eng=Get-Counter ($bs+"GPU Engine(*)"+$bs+"Utilization Percentage");',
  '$rows=@(); foreach($s in $eng.CounterSamples){ if($s.InstanceName -match "_luid_(0x[0-9a-f]+)_(0x[0-9a-f]+)_phys_(.*)_engtype_(.*)$"){ $rows += [pscustomobject]@{ luid=$matches[1]+"_"+$matches[2]; type=$matches[4].Trim(); v=[math]::Round($s.CookedValue) } }; }',
  '$g = $rows | Group-Object luid | ForEach-Object { $t=@($_.Group | ForEach-Object {$_.type} | Where-Object {$_} | Select-Object -Unique); [pscustomobject]@{ luid=$_.Name; util=($_.Group|Measure-Object v -Maximum).Maximum; typesCount=$_.Group.Count; hasGdi=($t -contains "gdi render") } };',
  '$c = @(Get-CimInstance Win32_VideoController | Where-Object {$_.AdapterRAM -gt 0} | Select-Object Name,AdapterRAM | Sort-Object AdapterRAM -Descending);',
  '$phys=@($g | Where-Object {$_.typesCount -gt 1}); $disp=@($phys | Where-Object {$_.hasGdi}); $dd=@($phys | Where-Object {-not $_.hasGdi});',
  '$cA=@($c | Sort-Object AdapterRAM); $dispName=if($disp.Count){$cA[0].Name}else{""}; $ddName=if($dd.Count){$c[0].Name}else{""};',
  '[pscustomobject]@{ igpu=if($disp.Count){$disp[0].util}else{$null}; dgpu=if($dd.Count){$dd[0].util}else{$null}; igpuName=$dispName; dgpuName=$ddName } | ConvertTo-Json -Compress',
].join('\n')

async function runCollected(argv) {
  const handle = subprocess.spawn({ argv, cwd: ws, stdio: { stdin: 'ignore', stdout: { maxBytes: 8192 }, stderr: { maxBytes: 4096 } }, graceMs: 5000 })
  const o = await handle.done
  const out = handle.collected.stdout ? handle.collected.stdout.readFrom(0).text : ''
  return { outcome: o, text: out.trim() }
}

async function sampleSystem() {
  if (!ws) return
  try {
    const exe = await subprocess.resolveExecutable('powershell')
    const res = await runCollected([exe, '-NoProfile', '-NonInteractive', '-Command', PS_SYSTEM])
    if (res.outcome.exitCode === 0 && res.text) {
      let p = null
      try { p = JSON.parse(res.text) } catch (e) { /* ignore */ }
      if (p) {
        const rawCpu = Number(p.cpu) || 0
        const rawMem = Number(p.mem) || 0
        smoothCpu = (smoothCpu == null) ? rawCpu : (smoothCpu * 0.5 + rawCpu * 0.5)
        smoothMem = (smoothMem == null) ? rawMem : (smoothMem * 0.6 + rawMem * 0.4)
        state.system.cpu = Math.round(smoothCpu)
        state.system.mem = Math.round(smoothMem * 10) / 10
        state.system.memTotal = Number(p.mt) || 0
        state.system.memFree = Number(p.mf) || 0
        state.system.diskRead = Number(p.read) || 0
        state.system.diskWrite = Number(p.write) || 0
        state.system.sampledAt = Date.now()
        state.system.note = ''
        const nb = Number(p.nb) || 0
        const now2 = Date.now()
        if (netPrevBytes && netPrevTime) {
          const dt = (now2 - netPrevTime) / 1000
          networkKBs = dt > 0 ? Math.max(0, (nb - netPrevBytes) / 1024 / dt) : 0
          pushBusySample(networkKBs > BUSY_TH)
        }
        netPrevBytes = nb
        netPrevTime = now2
      }
    } else {
      state.system.note = 'powershell sample failed: ' + (res.outcome.exitCode || '')
    }
  } catch (e) {
    state.system.note = 'sample error: ' + String((e && e.message) || e)
  }
}

let gpuProbe = 0
async function sampleGpu() {
  if (!ws || gpuProbe === 2) return
  try {
    const exe = await subprocess.resolveExecutable('powershell')
    const res = await runCollected([exe, '-NoProfile', '-NonInteractive', '-Command', GPU_PS])
    if (res.outcome.exitCode === 0 && res.text) {
      let p = null
      try { p = JSON.parse(res.text) } catch (e) { /* ignore */ }
      if (p) {
        state.system.igpu = (p.igpu == null) ? null : Math.round(p.igpu)
        state.system.dgpu = (p.dgpu == null) ? null : Math.round(p.dgpu)
        state.system.igpuName = p.igpuName || ''
        state.system.dgpuName = p.dgpuName || ''
        state.system.gpuAvail = (p.igpu != null) || (p.dgpu != null)
        gpuProbe = 1
      } else { state.system.gpuAvail = false; gpuProbe = 2 }
    } else { state.system.gpuAvail = false; gpuProbe = 2 }
  } catch (e) { state.system.gpuAvail = false; gpuProbe = 2 }
}

// 2 · 天气/派生 weather:忙度(busyness)与光(light)按真实时间 EMA,以及环境记录器。
// 只产纯数据;忙度 = 近 N 次采样中「网络>Th 或 agent running」比例;光 = clamp(busy+GPU, 0, 100)。

function pushHist(cpu, mem) {
  state.history.push({ t: Date.now(), cpu, mem })
  if (state.history.length > HISTORY_LEN) state.history = state.history.slice(-HISTORY_LEN)
}

function recalcBusy() {
  if (busyWindow.length > BUSY_N) busyWindow = busyWindow.slice(-BUSY_N)
  busyness = (busyWindow.reduce((a, b) => a + b, 0) / BUSY_N) * 100
}

function pushBusySample(active) {
  busyWindow.push(active ? 1 : 0)
  if (busyWindow.length > BUSY_N) busyWindow = busyWindow.slice(-BUSY_N)
  recalcBusy()
}

// 光:对称 EMA,按真实经过时间(≤2s)平滑,与采样频率无关。
function calcLight() {
  const gpuUtil = Math.max(state.system.igpu || 0, state.system.dgpu || 0)
  const raw = Math.min(100, Math.max(0, Math.round(busyness + gpuUtil)))
  const now = Date.now()
  let dt = lastLight ? (now - lastLight) / 1000 : 0
  if (dt > 2) dt = 2
  lastLight = now
  if (smoothLight === 0) smoothLight = raw
  else smoothLight += (raw - smoothLight) * Math.min(0.12, dt * 0.05)
  smoothLight = Math.min(100, Math.max(0, smoothLight))
  return Math.round(smoothLight)
}

function pushEnv() {
  const s = state.system
  state.env.push({ t: Date.now(), cpu: s.cpu, mem: s.mem, light: calcLight(), busyness: Math.round(busyness) || 0, networkKBs: Math.round(networkKBs * 100) / 100 || 0, igpu: s.igpu == null ? null : Math.round(s.igpu), dgpu: s.dgpu == null ? null : Math.round(s.dgpu) })
  if (state.env.length > ENV_MEM_CAP) state.env = state.env.slice(-ENV_MEM_CAP)   // 内存上限(历史口粮靠文件回溯)
}

function pctOf(arr, p) {
  if (!arr.length) return 0
  const a = arr.slice().sort((x, y) => x - y)
  const i = Math.min(Math.round(p * (a.length - 1)), a.length - 1)
  return Math.round(a[i] * 100) / 100
}

function analyze() {
  const keys = ['cpu', 'mem', 'light', 'busyness', 'networkKBs', 'igpu', 'dgpu']
  const out = { count: state.env.length }
  if (state.env.length) {
    out.spanSec = Math.round((state.env[state.env.length - 1].t - state.env[0].t) / 1000)
    for (const k of keys) {
      const arr = state.env.map(e => e[k] == null ? 0 : e[k])
      const sorted = arr.slice().sort((x, y) => x - y)
      out[k] = { min: sorted[0], max: sorted[sorted.length - 1], avg: Math.round(arr.reduce((a, b) => a + b, 0) / arr.length * 100) / 100, p10: pctOf(arr, 0.1), p25: pctOf(arr, 0.25), p50: pctOf(arr, 0.5), p75: pctOf(arr, 0.75), p90: pctOf(arr, 0.9), p99: pctOf(arr, 0.99) }
    }
    const hist = function (key) {
      const bins = new Array(10).fill(0)
      for (const e of state.env) { let v = e[key] == null ? 0 : e[key]; if (v > 100) v = 100; if (v < 0) v = 0; bins[Math.min(9, Math.floor(v / 10))]++ }
      return { bins }
    }
    out.hist = { cpu: hist('cpu'), mem: hist('mem'), light: hist('light'), busyness: hist('busyness') }
  }
  return out
}

﻿// 3 · 持久化 store:env / layout / log 三种落盘共用同一模式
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


// 4 · 页面 pages:读取/缓存/回退(farmd-page / farm-game / farm-env-chart / phaser)
// 页面与插件解耦:HTML 在盘,由 HTTP 即时读入;缺失回退内置紧凑页。

const INLINE = '<!doctype html><html lang="zh"><body style="background:#0b0e14;color:#eee;font-family:sans-serif;padding:20px"><h1>📊 仪表盘</h1><p>未找到 farmd-page.html</p></body></html>'
const INLINE_GAME = '<!doctype html><html lang="zh"><body style="background:#0b0e14;color:#eee;font-family:sans-serif;padding:20px"><h1>🌾 农场预览</h1><p>未找到 farm-game.html 或 phaser.min.js</p></body></html>'
const INLINE_ENV = '<!doctype html><html lang="zh"><body style="background:#0b0e14;color:#eee;font-family:sans-serif;padding:20px"><h1>📈 环境曲线</h1><p>未找到 farm-env-chart.html</p></body></html>'

let cachedPage = ''; let tried = false; let cachedGame = ''; let gameTried = false; let cachedEnv = ''; let envTried = false; let phaserJs = ''; let phaserTried = false; let gameJs = ''; let gameJsTried = false

async function readPage() {
  if (tried) return cachedPage || INLINE
  tried = true
  const fs = ctx.get('fs')
  if (fs !== undefined) { try { const target = await fs.resolve('F:/trae1/大肥鱼农场/farmd-page.html'); const txt = await fs.readText(target); if (typeof txt === 'string' && txt.length > 0) cachedPage = txt } catch (e) { console.log('farm: page load failed ' + String((e && e.message) || e)) } }
  return cachedPage || INLINE
}

async function readGame() {
  if (gameTried) return cachedGame || INLINE_GAME
  gameTried = true
  const fs = ctx.get('fs')
  if (fs !== undefined) { try { const target = await fs.resolve('F:/trae1/大肥鱼农场/farm-game.html'); const txt = await fs.readText(target); if (typeof txt === 'string' && txt.length > 0) cachedGame = txt } catch (e) { console.log('farm: game load failed ' + String((e && e.message) || e)) } }
  return cachedGame || INLINE_GAME
}

async function readEnvChart() {
  if (envTried) return cachedEnv || INLINE_ENV
  envTried = true
  const fs = ctx.get('fs')
  if (fs !== undefined) { try { const target = await fs.resolve('F:/trae1/大肥鱼农场/farm-env-chart.html'); const txt = await fs.readText(target); if (typeof txt === 'string' && txt.length > 0) cachedEnv = txt } catch (e) { console.log('farm: env chart load failed ' + String((e && e.message) || e)) } }
  return cachedEnv || INLINE_ENV
}

async function readPhaser() {
  if (phaserTried) return phaserJs
  phaserTried = true
  const fs = ctx.get('fs')
  if (fs !== undefined) { try { const target = await fs.resolve('F:/trae1/大肥鱼农场/phaser.min.js'); const txt = await fs.readText(target); if (typeof txt === 'string') phaserJs = txt } catch (e) { console.log('farm: phaser load failed ' + String((e && e.message) || e)) } }
  return phaserJs
}

// readGameJs:读"游戏主体"文件(game.js,单一 bundle)—— 供 /farmgame/game.js 返回;缺失回退空字符串(页面会白屏提示)。
async function readGameJs() {
  if (gameJsTried) return gameJs
  gameJsTried = true
  const fs = ctx.get('fs')
  if (fs !== undefined) { try { const target = await fs.resolve('F:/trae1/大肥鱼农场/game.js'); const txt = await fs.readText(target); if (typeof txt === 'string') gameJs = txt } catch (e) { console.log('farm: game.js load failed ' + String((e && e.message) || e)) } }
  return gameJs
}

// 5 · 行为 behavior:Agent 状态/工具/LLM 流管道 + 计数 + 状态序列化
// 只改 state.behaviors 与 state.history 等纯数据;不碰 IO/HTTP。

function resetCounters() {
  state.behaviors.toolCalls = 0; state.behaviors.tools = {}; state.behaviors.tokensInput = 0; state.behaviors.tokensOutput = 0; state.behaviors.tokensCacheRead = 0; state.behaviors.tokensCacheWrite = 0; state.behaviors.errors = 0; state.behaviors.think = 0; state.behaviors.thinkTokens = 0
}

// 仪表盘/后端共用的实时快照(live 数据一律剥离,只出纯数值 JSON)
function serState() {
  const top = Object.keys(state.behaviors.tools).map(k => ({ name: k, count: state.behaviors.tools[k] })).sort((a, b) => b.count - a.count).slice(0, 10)
  const s = state.system
  const light = calcLight()
  const farm = { temp: s.cpu, humidity: s.mem, busyness: Math.round(busyness) || 0, networkKBs: Math.round(networkKBs * 100) / 100 || 0, gpuUtil: Math.round(Math.max(s.igpu || 0, s.dgpu || 0) * 100) / 100 || 0, light }
  return { system: { ...s }, behaviors: { ...state.behaviors, tools: top }, history: state.history, farm, envCount: state.env.length, envSpanSec: state.env.length ? Math.round((state.env[state.env.length - 1].t - state.env[0].t) / 1000) : 0, envFileLen: state.envFileLen, envWriteErr: state.envWriteErr }
}

// 6 · 路由 routes:全部 HTTP 路由 + 页面服务 + 布局/log POST 接收
// 只做转发/序列化/调用 store;不碰采集与天气派生细节。
// 容错注册:某路径已被占用时(其他实例/残留),跳过而不崩,保证本插件仍能启动。

if (web !== undefined) {
  ctx.effect(() => {
    const jh = function (req, res) {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        try { state.layout = JSON.parse(body) } catch (e) { state.layoutErr = 'bad json' }
        persistLayout()
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify({ ok: true }))
      })
    }
    const lh = function (req, res) {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        let line = body
        try { const j = JSON.parse(body); if (j && typeof j.line === 'string') line = j.line } catch (e) { /* raw */ }
        logAppend(String(line).slice(0, 500))
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify({ ok: true }))
      })
    }
    const regs = []                      // 收集已注册的路由用于清理
    const reg = function (route) {
      try { regs.push(web.register(route)) } catch (e) { logAppend('route-skip ' + route.path) }
    }
    reg({ kind: 'exact', path: '/farmd/state', handler: (req, res) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(serState())) } })
    reg({ kind: 'exact', path: '/farmd/reset', handler: (req, res) => { resetCounters(); res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify({ ok: true })) } })
    reg({ kind: 'exact', path: '/farmd/env', handler: (req, res) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(analyze())) } })
    reg({ kind: 'exact', path: '/farmd/env/raw', handler: (req, res) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(state.env)) } })
    reg({ kind: 'exact', path: '/farmd/envclear', handler: async (req, res) => {
      state.env = []; envWrote = 0
      const fs2 = ctx.get('fs')
      if (fs2 !== undefined) { try { const t2 = await fs2.resolve('farmd-env.json', { cwd: ws }); await fs2.writeText(t2, '[]'); await copyToFarm(fs2, t2, 'farmd-env.json') } catch (e) { /* ignore */ } }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify({ cleared: true }))
    } })
    reg({ kind: 'exact', path: '/farmd/log', handler: lh })
    // 图标兜底:客户端可要求「壳随 DSH 起来」(幂等;壳有单实例锁,防叠窗)
    reg({ kind: 'exact', path: '/farmd/shellup', handler: (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ ok: true }))
      try { ensureShell() } catch (e) { /* ignore */ }
    } })
    // 本实例独有的数据命名空间(即使 /farmd* 被其他实例占用,曲线页也能从这里拿全历史)
    reg({ kind: 'exact', path: '/farmh/env', handler: (req, res) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(analyze())) } })
    reg({ kind: 'exact', path: '/farmh/env/raw', handler: (req, res) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(state.env)) } })
    reg({ kind: 'exact', path: '/farmh/envclear', handler: async (req, res) => {
      state.env = []; envWrote = 0
      const fs2 = ctx.get('fs')
      if (fs2 !== undefined) { try { const t2 = await fs2.resolve('farmd-env-full.json', { cwd: ws }); await fs2.writeText(t2, '[]'); await copyToFarm(fs2, t2, 'farmd-env-full.json') } catch (e) { /* ignore */ } }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify({ cleared: true }))
    } })
    reg({ kind: 'exact', path: '/farmgame/layout', handler: async (req, res) => {
      if (req.method === 'POST') { jh(req, res); return }
      // GET 每次从磁盘重读,不走进程内存缓存:防止"内存里旧的 772 被存回文件→重启再吸入"的永动污染。
      // (曾坏档:玩家打开读到内存 772 → 一保存把 772 写回文件 → DSH 重启又把 772 读进内存,怎么清都白清。)
      const fs3 = ctx.get('fs')
      if (fs3 !== undefined) {
        try {
          const target = await fs3.resolve('farm-layout.json', { cwd: ws })
          const txt = await fs3.readText(target)
          if (typeof txt === 'string' && txt.length > 0) {
            const j = JSON.parse(txt)
            if (j) state.layout = j
          }
        } catch (e) { /* 保持内存值(首启/读失败) */ }
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(state.layout || { buildings: [] }))
    } })
    reg({ kind: 'exact', path: '/farmd', handler: async (req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(await readPage()) } })
    reg({ kind: 'exact', path: '/farmgame', handler: async (req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(await readGame()) } })
    reg({ kind: 'exact', path: '/farmenv', handler: async (req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(await readEnvChart()) } })
    // 本实例独有的曲线页入口(不受外部 /farmenv 占用影响,页面总是最新合并版)
    reg({ kind: 'exact', path: '/farmhenv', handler: async (req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(await readEnvChart()) } })
    reg({ kind: 'exact', path: '/farmgame/phaser.min.js', handler: async (req, res) => { res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' }); res.end(await readPhaser()) } })
    // 游戏主体(单一 bundle):让 farm-game.html 的 <script src="/farmgame/game.js"> 能拿到 game.js —— 否则白屏
    reg({ kind: 'exact', path: '/farmgame/game.js', handler: async (req, res) => { res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' }); res.end(await readGameJs()) } })
    return () => { for (let i = 0; i < regs.length; i++) regs[i]() }
  })
}

// 7 · 生命周期收尾:轮询采样、行为事件钩子、harness RPC、日志定时落盘
// 事件与定时器皆归属当前 fiber,stop/update 时靠 Cordis 生命周期自动拆除。

ctx.interval(async () => { await flushLog() }, 2500)

ctx.interval(async () => {
  if (samplingNow) return
  samplingNow = true
  try {
    await sampleSystem()
    await sampleGpu()
    calcLight()
    pushHist(state.system.cpu, state.system.mem)
    envAccum += 1500
    if (envAccum >= ENV_INTERVAL) {
      envAccum = 0
      if (state.behaviors.status === 'running') pushBusySample(true)
      pushEnv()
      if (Date.now() - lastPersist > 15000) writeEnv()
    }
  } finally {
    samplingNow = false
  }
}, 1500)
if (ws) sampleGpu()

ctx.on('tools/result', (exec, result) => {
  state.behaviors.toolCalls++
  const name = (exec && exec.name) || 'unknown'
  state.behaviors.tools[name] = (state.behaviors.tools[name] || 0) + 1
})
ctx.on('agent/status', (payload) => {
  if (payload && payload.status) {
    state.behaviors.status = payload.status
    if (payload.status === 'running') state.behaviors.running++
    else if (payload.status === 'idle') state.behaviors.idle++
  }
})
ctx.on('agent/error', () => { state.behaviors.errors++ })
ctx.on('llm/stream', (options, next) => {
  if (next === undefined) return
  const src = next()
  async function *countUsage(source) {
    let sawThink = false
    for await (const chunk of source) {
      if (chunk && chunk.type === 'usage' && chunk.usage) {
        state.behaviors.tokensInput += (chunk.usage.inputTokens || 0)
        state.behaviors.tokensOutput += (chunk.usage.outputTokens || 0)
        state.behaviors.tokensCacheRead += (chunk.usage.cacheReadTokens || 0)
        state.behaviors.tokensCacheWrite += (chunk.usage.cacheWriteTokens || 0)
        if (chunk.usage.reasoningTokens) state.behaviors.thinkTokens += chunk.usage.reasoningTokens
      }
      if (chunk && chunk.type === 'reasoning-delta') sawThink = true
      yield chunk
    }
    if (sawThink) state.behaviors.think++
  }
  return countUsage(src)
})

// 启动时恢复布局存档 + 历史环境记录(曲线可看全部)
loadLayout()
loadEnv()

// Client 私有 RPC(dash/*) 已移除:插件上下文里没有 harness 变量,客户端也未调用这些 RPC
// (数据接口由上方 /farmd/state 等 HTTP 路由提供)

  // 8 · 壳启动:随 DSH 自动拉起 Electron 窗口宿主(:3481)。
  //    用 powershell Start-Process 彻底解耦:调用立刻返回、不阻塞 DSH 启动;失败只记日志。
  //    壳有单实例锁,重复拉起也只留一个窗口;绝不影响 DSH 启动/持久化。
  let ensureShellStarted = false
  async function ensureShell() {
    const sub = ctx.get('subprocess')
    if (sub === undefined) return 'no-subprocess'
    try {
      const exe = 'F:\\trae1\\dafhaoyu-farm-app\\node_modules\\electron\\dist\\electron.exe'
      const app = 'F:\\trae1\\dafhaoyu-farm-app'
      const ps = "Start-Process -FilePath '" + exe + "' -ArgumentList '" + app + "' -WorkingDirectory 'F:\\trae1\\dafhaoyu-farm-app'"
      logAppend('shell-start')
      const pexe = await sub.resolveExecutable('powershell')
      const handle = sub.spawn({ argv: [pexe, '-NoProfile', '-NonInteractive', '-Command', ps], cwd: ws || app, stdio: { stdin: 'ignore', stdout: { maxBytes: 1024 }, stderr: { maxBytes: 1024 } }, graceMs: 30000 })
      const o = await handle.done
      logAppend('shell-spawn-exit ' + (o && o.exitCode))
      ensureShellStarted = true
      return 'spawned'
    } catch (e) {
      logAppend('shell-start-fail ' + String((e && e.message) || e))
      return 'fail'
    }
  }
  if (!ensureShellStarted) { try { ensureShell() } catch (e) { /* 保底不阻断 */ } }

  }, // end apply(ctx)
}


