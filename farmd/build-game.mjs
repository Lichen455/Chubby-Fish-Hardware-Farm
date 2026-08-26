// build-game.mjs —— L2 打包器(零依赖):把 farmd/game-src/ 源码顺序拼接成单一游戏 bundle。
//   产物:农场根目录 game.js —— DSH 版(farm-game.html 引 /farmgame/game.js)
//         与独立版(farm-standalone.html 引 ./game.js)共用这一个文件。
//   另存 farmd/build/game.bundle.js 备查。
//   用法:node build-game.mjs
import fs from 'fs'
import path from 'path'

const ROOT = 'F:/trae1/大肥鱼农场'
const SRC = path.join(ROOT, 'farmd', 'game-src')
const names = ['config.js', 'inventory.js', 'math.js', 'buildings.js', 'drag.js', 'commands.js', 'camera.js', 'world.js', 'storage.js', 'main.js']
const bundle = names.map((n) => fs.readFileSync(path.join(SRC, n), 'utf8')).join('')

// 统一产物头(也提示这不是手写文件)
const head = '/* 大肥鱼农场 · 游戏主体 (由 build-game.mjs 从 farmd/game-src/ 生成) — 不要手改,改 game-src/ 再 build */'
const out = head + '\n' + bundle

fs.writeFileSync(path.join(ROOT, 'game.js'), out, 'utf8')
fs.mkdirSync(path.join(ROOT, 'farmd', 'build'), { recursive: true })
fs.writeFileSync(path.join(ROOT, 'farmd', 'build', 'game.bundle.js'), out, 'utf8')
console.log('game.js written (root)  len=' + out.length)
console.log('game.bundle.js written (farmd/build)')

// 校验:DSH 版 HTML 主 <script> 应是指向 /farmgame/game.js 的引用,不是内联大块
const html = fs.readFileSync(path.join(ROOT, 'farm-game.html'), 'utf8')
const expect = '<script src="/farmgame/game.js"></script>'
if (html.indexOf(expect) >= 0) console.log('OK: farm-game.html 主脚本 = 外部引用 ' + expect)
else console.warn('WARN: farm-game.html 主脚本不是外部引用,请检查(它当前引用:)\n' + (html.match(/<script[^>]*src="[^"]*game[^"]*"[^>]*>/g) || ['<无匹配>']).join(' | '))
