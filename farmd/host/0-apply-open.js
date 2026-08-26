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
  