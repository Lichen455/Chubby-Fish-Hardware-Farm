// build.js —— 把 farmd/ 源码树打包成定义可吃的一体插件源码
// 用法:node build.js
// 产物:build/host.js(完整插件函数体)、build/client.js、build/manifest.json
// 之后把 build/host.js、build/client.js 的内容喂给 cordis_define(kind:new 或 existing)。
const fs = require('fs')
const path = require('path')

const root = __dirname
const hostFiles = ['0-apply-open.js', '1-sampler.js', '2-weather.js', '3-store.js', '4-pages.js', '5-behavior.js', '6-routes.js', '7-apply-close.js']

let hostBody = ''
for (const f of hostFiles) {
  const p = path.join(root, 'host', f)
  if (!fs.existsSync(p)) { console.error('missing ' + p); process.exit(1) }
  hostBody += fs.readFileSync(p, 'utf8') + '\n'
}
const clientBody = fs.readFileSync(path.join(root, 'client', 'index.js'), 'utf8')

fs.mkdirSync(path.join(root, 'build'), { recursive: true })
fs.writeFileSync(path.join(root, 'build', 'host.js'), hostBody, 'utf8')
fs.writeFileSync(path.join(root, 'build', 'client.js'), clientBody, 'utf8')
fs.writeFileSync(path.join(root, 'build', 'manifest.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  hostChars: hostBody.length,
  clientChars: clientBody.length,
  hostFiles: hostFiles.map(f => path.join('host', f)),
  clientFiles: ['client/index.js'],
}, null, 2), 'utf8')

// 快速冒烟:跳过注释后第一行必须是 return {;括号必须闭合
const lines = hostBody.split('\n')
let firstCode = ''
for (const ln of lines) { if (ln.trim() && !ln.trim().startsWith('//')) { firstCode = ln.trim(); break } }
if (!/^return\s*\{/.test(firstCode)) { console.error('host body first code line is: ' + firstCode); process.exit(1) }
let depth = 0, inStr = null, esc = false
for (const ch of hostBody) {
  if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === inStr) inStr = null; continue }
  if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue }
  if (ch === '{') depth++
  else if (ch === '}') depth--
}
console.log('depth at EOF = ' + depth + ' (expect 0)')
if (depth !== 0) { console.error('unbalanced braces!'); process.exit(1) }
console.log('build ok: host=' + hostBody.length + ' client=' + clientBody.length)
