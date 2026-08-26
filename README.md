# Chubby-Fish-Hardware-Farm · 大肥鱼农场

DSH 硬件农场：把**机器负载当农场天气**、Agent 行为当农场资源的酷炫小游戏，作为 DeepSeek Harness（DSH）的常驻 Cordis 插件运行。

- 天气 = 硬件：**温度=CPU%** · **湿度=内存%** · **光=忙度+GPU%**（EMA 按真实时间平滑）
- 页面：📊 仪表盘（`/farmd`）· 🌾 农场地图（`/farmgame`，可拖建筑/落格/存档）· 📈 环境曲线（`/farmhenv`，全历史合并）
- 唯一入口 = DSH 聊天界面里的 📊🌾📈 图标，点击在 **Electron 壳窗口**渲染对应页（壳只当窗口宿主，不采样、不写农场数据）

## 目录结构
```
farmd/                    插件源码树(Host 七层 + Client + build/deploy/gen)
  host/                   0-apply-open … 7-apply-close(采样/天气/落盘/路由/行为/壳启动)
  client/index.js         Client 半体(输入栏三个按钮)
  build.js                打包 farmd/ → build/host.js + build/client.js
  gen-farm-pkg.mjs        打常驻 npm 包(读 build/,产出 dsh-farm-farmd)
  README/ARCHITECTURE/AGENTS/代码地图/代码结构
farm-*.html + phaser.min.js  页面(由插件从盘即时读入)
dafhaoyu-farm-app/        Electron 壳(main.js 窗口承载:记忆大小位置、小窗 400x300、随 DSH 起)
```

## 运行
1. 插件：`node farmd/build.js` → 用 build/ 产物定义动态插件；常驻形态即 npm 包 `@deepseek-ai/dsh-farm-farmd` 挂 `cordis.patch.yml`
2. 壳：`cd dafhaoyu-farm-app && npm install --registry=https://registry.npmmirror.com`（DSH 插件会在启动时自动拉起它）
3. 数据/日志均在本地农场目录（`farm-layout.json`、`farmd-env-full.json`、`farmd-game.log`），不入库

## 文档
- 架构蓝图：`farmd/ARCHITECTURE.md` · 操作手册：`farmd/AGENTS.md`（含雷区清单）
- 插件说明：`farmd/README.md`