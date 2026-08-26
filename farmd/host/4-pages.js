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
