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
