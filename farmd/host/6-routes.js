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
