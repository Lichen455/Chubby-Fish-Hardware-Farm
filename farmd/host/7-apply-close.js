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

