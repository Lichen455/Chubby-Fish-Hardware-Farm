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
