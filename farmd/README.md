# 大肥鱼农场 · 技术基础(Foundation / 整理版)

> 阶段封装:目前跑通的「农场仪表盘 + 环境曲线 + 2D 农场地图(可拖建筑/存档)」作为大肥鱼农场的地基。
> 定位:Host 采集系统负载 + Agent 行为;Client/独立窗口展示;地图为可玩原型。

## 当前状态(截至整理)
- 动态插件 `farmd-1`,当前 **pkg-6**(动态插件为进程级,重启 DSH 会消失 → 需重新 define+run;页面/数据在盘,重启后自动恢复)
- 三个页面(仪表盘 📊 `/farmd` · 农场地图 🌾 `/farmgame` · 环境曲线 📈 `/farmenv|/farmhenv`)都由 DSH 插件服务;
  **B · 打开方式**:DSH 聊天图标点击 → Electron 窗口承载壳 `F:\trae1\dafhaoyu-farm-app`(随 DSH 自动拉起,`:3481`)渲染对应 DSH 页面,不再用浏览器 popup。

## 已建立的数据管道(全部实测可用)
| 数据 | 来源 | 说明 |
|---|---|---|
| CPU% | Win32_Perf 处理器 `_Total` | 失败回退 LoadPercentage;1.5s 采样 + EMA 平滑 |
| 内存% | Win32_OperatingSystem Total/Free | 稳定 |
| 磁盘读/写 | PerfDisk PhysicalDisk | B/s |
| GPU(所有卡) | \GPU Engine(*)\Utilization 按 LUID 分组 | 厂商无关;`gdi render`=主显示/核显,`AdapterRAM`>0 配对型号,排除虚拟/远程 |
| Agent 忙碌/空闲 | 事件 `agent/status` | 计数+当前状态(online 判定参与 忙度) |
| 工具调用 | 事件 `tools/result` | 总数+Top 榜 |
| token 输入/输出/缓存 | 事件 `llm/stream` 拦 usage | input/output/cacheRead/cacheWrite/think+thinkTokens |
| 思考次数 | `reasoning-delta` 计数 + `reasoningTokens` | 仪表盘显示 思考 计数 |

## 天气/忙度/光 映射(已定)
- 温度 = CPU;湿度 = 内存;光 = clamp(round(忙度 + GPU),0,100),EMA 按真实 dt(秒)对称平滑(独立于调用频率)
- 忙度 = 近 10 次采样中「网络速率 >5KB/s 或 agent status=running」的比例×100
- 环境记录:每 5s 存 `{t,cpu,mem,light,busyness,networkKBs,igpu,dgpu}`,落盘 `farmd-env.json`(4000 条内)
- 环境数据按样本 index 绘连续曲线:断时隙自动接续、自动缩放 y、约 8 个 x 刻度、点击开关曲线、拖/滚轮/滑块平移

## HTTP 接口(webServer 动态路由)
- `GET /farmd` `/farmgame` `/farmenv` → 三个窗口页面(磁盘即时读入,缺失回退内置紧凑页;`cache-control: no-store`)
- `GET /farmgame/phaser.min.js` → 本地 vendor 的 Phaser 3.80.1(离线可用)
- `GET /farmd/state` → 实时快照 `{system, behaviors, history, farm:{temp,humidity,busyness,light,...}}`
- `GET/POST /farmd/reset` → 归零行为计数
- `GET /farmd/env` `GET /farmd/env/raw` → 环境统计/原始记录
- `POST /farmd/envclear` → 清空环境记录
- `GET/POST /farmgame/layout` → 读/存建筑布局 `{buildings:[{id,name,color,tw,th,gx,gy}]}`;落盘 `farm-layout.json`
- `POST /farmd/log` → 页面日志 POST,Host 聚合落盘 `farmd-game.log`(页面 `onerror`/HIT/GRAB/MISS/ZOOM/LOAD 等)
- `GET /farmd/shellup` → 幂等通知 DSH 拉起 Electron 壳(`ensureShell`;壳已在则单实例锁挡住;无副作用)

## 落盘策略(沙箱约束)
- fs 只能直接写工作区根;所有档统一「工作区 cwd 写 → PowerShell `Copy-Item` 到 `F:\trae1\大肥鱼农场\...`」:
  - `farmd-env.json`、`farm-layout.json`、`farmd-game.log`、页面文件 `farm-*.html`/`phaser.min.js`

## 地图引擎(整理版 · farm-game.html)—— 发动机级可复用分层
文件按「分层」组织,以下 API 均可直接复用:
1. **纯网格数学(无场景依赖,可单测)**
   - `footprintCells(b,gx,gy)` — 建筑占用的格子集合
   - `cellsOverlap(csA,csB)` — 两组格子是否相交
   - `tilesInRect(ax,ay,aw,ah)` — 像素 AABB 覆盖的格子范围
2. **BuildingController(scene,{TILE,MW,MH,solid,defaults})**
   - `.buildings` — 建筑列表
   - `.add(def)` — 新建建筑(容器+视觉+AABB 边框+名字),返回 b
   - `.loadFrom(j)` — 从存档/默认加载,自动取景对准建筑中心
   - `.snapAndSave(c)` — 拖完落格(网格对齐+占用校验)+ POST 存档
   - `.rebuildOcc()` — 重算占用表
   - `.rectClear(ax,ay,aw,ah)` — 像素 AABB 是否可通行(玩家碰撞)
3. **DragController(scene)**
   - `.grab` — 抓取宽容(18px 世界单位)
   - `.pick(wx,wy)` — 注入命中策略(返回 `pickBuilding` 结果)
   - `.onDrop(c)` — 注入落格回调
   - `.downHandler(p)/upHandler(p)/update()` — AABB 命中→抓取→持偏移跟随→松手落格
   - `pickBuilding(buildings,wx,wy)` — 从最上层找命中,否则最近箱子
4. **CameraController(scene,{worldW,worldH})**
   - `.zoom` — 当前缩放
   - `.setZoomAtPointer(p,dy)` — 滚轮缩放,锚定光标(世界点不动)
   - `.update(moving,panning,px,py,pointer)` — 走路跟随/按住平移/默认保持 + 边界 clamp
5. **buildWorld(scene)** — 地形数据+绘制(草地/水/树/石头/小路),返回 `{map,solid}`
6. **场景接线** — `init/create/update` 只做组装;关键:坐标一律读 **`pointer.worldX/worldY`**(Phaser 引擎自算,与渲染完全对齐,缩放/平移下不偏移)

## 本文件
- 页面: `F:\trae1\大肥鱼农场\farmd-page.html`、`farm-game.html`、`farm-env-chart.html`、`phaser.min.js`
- **唯一入口 = DSH 聊天界面里的 📊🌾📈 图标**(点击 → Electron 壳窗口渲染对应 DSH 页面;壳只是窗口宿主,绝不采样/绝不写任何农场数据文件 —— 数据/采样/落盘唯一在 DSH 插件,单一数据源不变):
  - 壳工程 `F:\trae1\dafhaoyu-farm-app\main.js`:单实例锁(DSH 反复重启不叠窗)、CORS(允许 3080 页面跨域通知)、健康检查(DSH 停止后壳自退不留孤儿)、`/open?page=` 承载 `/farmd|/farmgame|/farmhenv`
  - 连接链:图标 → `fetch :3481/open?page=` → 失败先 `POST /farmd/shellup` 让 DSH 拉起壳并重试(×2)→ 仍失败才 `window.open` 兜底(罕见)
  - Host 侧 `ensureShell()`:apply 启动时随 DSH 自动拉起壳(powershell `Start-Process`,fire-and-forget + try/catch,try 里只 `logAppend` 日志,绝不阻塞/绝不崩 DSH);`/farmd/shellup` 为图标兜底触发
  - **改完已同步两张 npm 副本**(`D:\nodejs\node_modules\@deepseek-ai\dsh-farm-farmd\` 与 `C:\Users\24251\.dsh\profiles\node_modules\@deepseek-ai\dsh-farm-farmd\`),`node --check` + ESM import 已通过;上线需**重启 DSH** 才加载新常驻代码(panel 图标流程:冷 DSH → 壳自动起 → 点图标 → Electron 窗口)
- **常驻(自动启动)**:farm 已打包为 `@deepseek-ai/dsh-farm-farmd`(装于 `D:\nodejs\node_modules\@deepseek-ai\` 与 `C:\Users\24251\.dsh\profiles\node_modules\`),
  并由 `C:\Users\24251\.dsh\profiles\web\cordis.patch.yml` 的 insert 挂载 → **DSH 重启即自动加载,无需手动 deploy/批准**。
  - 回滚:删 patch 里 `- id: dsh-farm-farmd` 那段 insert 即可
- 插件源码树:`farmd\host\*` + `farmd\client\index.js`,打包:`farmd\build.js`,一键恢复:`farmd\deploy.ps1`
- 文档:架构蓝图 `farmd\ARCHITECTURE.md` · Agent 操作手册 `farmd\AGENTS.md` · **代码地图 `farmd\代码地图.md` · 逐文件说明 `farmd\代码结构.md`**

## 本插件最新接口与持久化(本轮新增)
- **曲线页合并入口** `GET /farmhenv` — 本实例独有(不受外部 /farmenv 占用影响),页面会**合并** `/farmh/env/raw`(本实例全历史)与 `/farmd/env/raw`(外部/旧实例累积)两份数据并按时间去重 → 一次看到所有历史;**向左拖 / 滚轮向下 = 更早**。
- **本实例数据命名空间** `/farmh/env` `/farmh/env/raw` `/farmh/envclear` — 与外部 /farmd* 共存不冲突。
- **全历史持久化** `farmd-env-full.json`(追加式,独立文件,不被外部覆盖;内存上限 6 万条≈3 天、文件 20 万条≈11 天)。
- **路由容错**:register 包 try/catch,路径被其他实例占用时跳过并记 `route-skip`,插件照常启动。

## 重载 / 一键恢复(源码树方案)
- 本插件已正式化为源码树:`farmd\`(host 分 7 层 + client + build.js + deploy.ps1),由 `build.js` 拼成一体插件体。
- **DSH 重启后丢失动态插件?不再手打**:在 `farmd\` 目录跑一次 `deploy.ps1`(或 `node build.js`)
  → 产出 `build\host.js` / `build\client.js`(自带括号/语法冒烟校验)
  → 把这两份内容喂给 `cordis_define`(kind:new,idPrefix=`farmd`) → `cordis_run`(run)。
- 改页面文件 → 重启插件(run 同包)即自动读入;改插件逻辑 → 改 `farmd\` 对应文件 → deploy → 重新定义。
- 数据文件在 `F:\trae1\大肥鱼农场\`(env/layout/log),重启后由 `loadLayout()`/env 落盘自动恢复。
