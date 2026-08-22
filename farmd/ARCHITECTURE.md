# 大肥鱼农场 · 架构文档(ARCHITECTURE)

> 读者:任何接手这个项目的 agent。这是"它是什么/长什么样"的权威说明。
> 配套「怎么在上面干活」见 `AGENTS.md`(SOP、诊断、雷区)。

## 1. 一句话
大肥鱼农场是一款"主机负载=天气、Agent 行为=农事"的半自动经营小游戏:
- Host 半体采集系统负载 + Agent 行为 → 派生天气/忙度/光 → 落盘 + 通过 HTTP 服务给页面。
- Client 半体在聊天输入栏放三个按钮 📊🌾📈,弹出独立窗口。
- 页面层有三张窗口(仪表盘 / Phaser 农场地图 / 环境曲线)。地图内置发动机级可复用分层。

## 2. 运行形态(关键前提)
- 插件 = **动态 Cordis 插件 `farmd-1`**(进程级):代码来自会话定义,DSH 重启即失。
- 页面与数据 = **在盘文件**,插件路由从磁盘即时读入提供(`cache-control: no-store`)。
- 因此"重启恢复"由 `farmd\build.js` + `deploy.ps1` 兜底(源码树 → 打包 → define → run)。
- 数据(env/layout/log)永远在 `F:\trae1\大肥鱼农场\`。

## 3. 五层总览

```
┌─⑤ 数据/存档层  在盘 F:\trae1\大肥鱼农场\
│    farmd-env.json · farm-layout.json · farmd-game.log
│    farmd-page.html · farm-game.html · farm-env-chart.html · phaser.min.js
├─④ 页面层(独立窗口)  仪表盘 📊 · 农场地图 🌾(Phaser) · 环境曲线 📈
├─③ Host 半体(farmd-1)  采样/天气/行为/持久化/路由/页面/日志
├─② Client 半体  输入栏三个按钮(React, conversation.input.left 槽)
└─① 宿主运行时 DSH  webServer 路由 · harness RPC · ctx 事件总线 · subprocess/fs
```

## 4. Host 半体(`farmd\host\`,build.js 按名序拼接)

| 文件 | 职责 | 产出 |
|---|---|---|
| `0-apply-open.js` | 组装入口:环境约束、共享 `state`、常量 | — |
| `1-sampler.js` | PowerShell 采集(CPU/内存/磁盘/GPU/网络,1.5s) | `state.system`/网络速率/忙度采样 |
| `2-weather.js` | 忙度 EMA、光 EMA(按真实经过时间)、env 记录器(5s)、统计/直方图 | `state.env[]`、farm 快照、`analyze()` |
| `3-store.js` | 统一持久化(`copyToFarm`:工作区写+Copy-Item→大肥鱼农场) | 落盘文件 |
| `4-pages.js` | 页面读取/进程内缓存/回退内置紧凑页 | HTML |
| `5-behavior.js` | 行为事件管道 + 计数 + `serState()` | `state.behaviors`/快照 |
| `6-routes.js` | 全部 HTTP 路由(只序列化) | HTTP 响应 |
| `7-apply-close.js` | 轮询定时器、事件钩子、`harness.handle` RPC、启动 `loadLayout()` | — |

唯一共享态 `state`(进程内纯数据):
```
state = { system{...}, behaviors{...}, history[], env[], layout, logLines, ... }
```

## 5. 数据流

**冷路径(负载→天气→存档→页面)**
```
sampleSystem/sampleGpu → state.system ─┐
                                       ├→ calcLight(busy+GPU, EMA) → farm
agent running ─────────→ 忙度采样 ──────┘
                                     ↓ 每5s
                            pushEnv → state.env[] → store→farmd-env.json
                                     ↓
  GET /farmd/env → analyze() → 曲线页 📈   |   GET /farmd/state → 仪表盘 📊
```

**热路径(行为→计数→展示)**
```
tools/result · agent/status · agent/error · llm/stream(usage+reasoning→思考)
      ↓ ctx.on
 state.behaviors → serState() → GET /farmd/state → 仪表盘
```

**玩家交互(地图)**
```
/open /farmgame → 页面 GET /farmgame/layout → 渲染+取景
拖建筑 → POST /farmgame/layout → state.layout → store→farm-layout.json
重开 → loadLayout() → 原位恢复
```

**日志**
```
页面 onerror/HIT/GRAB/MISS/ZOOM/LOAD → POST /farmd/log → logAppend → store→farmd-game.log
```

## 6. 天气/忙度/光公式(已锁定)
- 温度=CPU%;湿度=内存%;光=`clamp(round(忙度+GPU),0,100)`。
- 光 EMA 对称、按真实经过秒(≤2s)平滑:`smooth += (raw-smooth)*min(0.12, dt*0.05)`,与采样频率无关。
- 忙度=近 10 次采样中「网络速率>5KB/s 或 agent status='running'」的比例×100。
- env 记录:每 5s `{t,cpu,mem,light,busyness,networkKBs,igpu,dgpu}`,上限 4000 条,约 15s 落盘。

## 7. HTTP 契约(全)
| 路由 | 说明 |
|---|---|
| `GET /farmd /farmgame /farmenv` | 三张页面(即时读盘,no-store) |
| `GET /farmgame/phaser.min.js` | vendor 的 Phaser 3.80.1(离线) |
| `GET /farmd/state` | 实时快照 `{system,behaviors,history,farm,envCount,...}` |
| `GET/POST /farmd/reset` | 归零行为计数 |
| `GET /farmd/env` / `GET /farmd/env/raw` | 环境统计 / 原始记录数组 |
| `POST /farmd/envclear` | 清空环境记录 |
| `GET/POST /farmgame/layout` | 读/存建筑布局 JSON |
| `POST /farmd/log` | 页面日志(聚合落盘 farmd-game.log) |

Client 私有 RPC:`harness.handle('dash/state|reset|url|gameurl|envurl|env|envraw')` / `host.call(...)`。

## 8. Client / 页面
- **Client**:三个按钮注册 `conversation.input.left`,`window.open` 独立窗口;**每次打开追加 `?t=时间戳` 强制新页**(避开同名窗口旧缓存)。
- **仪表盘** `farmd-page.html`:轮询 state,天气行+CPU/核显/独显/内存+忙度+思考计数。
- **曲线** `farm-env-chart.html`:index 轴连续绘制(断时隙自动接续)、自动 y、~8 刻度、点击开关曲线、拖/滚轮/滑块。
- **地图** `farm-game.html`(Phaser,内部发动机分层):
```
① 配置 DEFAULTS  ② 纯网格数学 footprintCells/cellsOverlap/tilesInRect
③ BuildingController add/loadFrom/snapAndSave/rebuildOcc/rectClear
④ DragController  AABB命中→18px抓取→持偏移跟随→松手落格
⑤ CameraController 滚轮锚定光标缩放 / 跟随·平移·保持+clamp
⑥ buildWorld 地形  ⑦ 场景接线(坐标统一 pointer.worldX/worldY)
```

## 9. 持久化与沙箱
- fs 只能直写**工作区根** `F:\DeepSeek harness\dsh-desktop`;大肥鱼农场目录经 **PowerShell `Copy-Item`**。
- 统一函数 `copyToFarm(fs, srcTarget, destName)`,env/layout/log 三份共用。

## 10. 工程铁律(防史山)
1. 分层契约:sampler/weather/behavior 只产纯数据;store 只 IO;routes 只序列化。
2. 序列化边界:跨 RPC/HTTP 只输出纯数值 JSON,live 对象不出进程。
3. 所有权:定时器/事件/路由归属当前 fiber,可自动拆除。
4. 单一事实源:逻辑只在 `farmd\*.js` + 页面文件;运行态由 build.js 生成。
5. 坐标唯一来源:Phaser 页面统一 `pointer.worldX/worldY`。

## 11. 周边
- 设计文档:`F:\trae1\大肥鱼农场\farmd\策划案-v1.txt`(用户共创)。
- 本文件配套 `AGENTS.md` 含全套 SOP / 诊断 / 雷区。
