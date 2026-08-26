# 大肥鱼农场 · Agent 操作手册(AGENTS.md)

> 读者:接手的 agent(不带会话记忆时先读这篇 + `ARCHITECTURE.md`)。
> 这篇是「怎么在上面干活」:诊断流程、改动流程、重建流程、雷区清单、契约清单。

## 0. 接手的命令
1. `powershell -ExecutionPolicy Bypass -File F:\trae1\大肥鱼农场\farmd\deploy.ps1`
   → 校验源码树 → `node build.js` 打包 → `node --check` 语法校验。
2. 把 `farmd\build\host.js` 和 `farmd\build\client.js` 的内容喂给 `cordis_define`(kind:new, idPrefix=`farmd`, 插件 `farmd-1`)。
3. `cordis_run`(mode run, packageId 如 `farmd-1/pkg-1`);可能需用户批准激活。
4. 验证:`GET http://127.0.0.1:3080/farmd/state`、`/farmgame`、`/farmgame/layout`、`/farmd/env`。

## 1. 页面窗口与缓存(用户最容易"看起来没改"的根因)
- 三个窗口是 `window.open` 独立浏览器窗口;**同名窗口重复打开不会重载旧 URL**(只有 URL 变化才导航)。
- Client 已加 `?t=时间戳` 强制新页——但如果改了 HTML 用户还是看到旧的,先让他**彻底关闭旧窗口重开**,或手动新标签打开完整地址。
- 服务端路由一律 `cache-control: no-store`;页面从磁盘每次读入,改页面**不用**重定义插件,只要**重启插件(run 同包重读)**。

## 2. 改页面文件(Host 读盘,即时生效)
- 改 `F:\trae1\大肥鱼农场\farm-*.html` 或 `phaser.min.js` → 仅重启插件(run 同包)重新读入即可;无需重 build。

## 3. 改插件逻辑(源码树流程,禁止手改运行态大字符串)
1. 改 `F:\trae1\大肥鱼农场\farmd\host\*.js` 或 `farmd\client\index.js`。
2. `node build.js`(或 `deploy.ps1`)→ 产出 `build\host.js` / `build\client.js`。
3. 用这两份内容 `cordis_define`(existing? 插件若已定义用 kind:existing 追加新包;重启后丢失则 kind:new)。
4. `cordis_run`(run 或 update)。

## 4. 诊断流程(按数据修,不盲猜)
- 页面自带诊断:`window.onerror` 显示到左上角 `#boot`;各日志 POST 到 `/farmd/log`。
- **日志落盘** `F:\trae1\大肥鱼农场\farmd-game.log`(Host 聚合,2.5s 冲刷,16k 上限)。
  - 地图页关键日志:`PAGE-LOAD`(Phaser 版本)、`CREATE`、`FRAME x,y`(建筑取景/范围)、`LOAD`(存档 or 默认+建筑数)、
    `HIT/GRAB/MISS`(每次点击:世界坐标、命中建筑、box 范围、zoom/scroll)、`ZOOM`、`UP snap`。
- 环境曲线有问题 → `GET /farmd/env/raw` + `/farmd/env` 看原始与统计。
- 用户报"拖不了"时,先看日志是 `MISS`(点没落进 box:多半坐标换算/取景/版本)还是 `HIT` 但没动(拖动应用逻辑)。

## 5. 雷区清单(教训,别重踩)
1. **动态插件重启即失**:不要以为运行态还在,数据文件会留、插件不留;恢复用 deploy.ps1 流程。
2. **fs 不能直写大肥鱼农场**:只能工作区写 + PowerShell Copy-Item(`copyToFarm`)。直接 `fs.writeText` 绝对路径会被沙箱拒绝(静默失败或报错)。
3. **独立函数 vs 场景方法**:Phaser 页面里顶层 `function fn` 必须 `.call(this,...)` 调用;写成 `this.fn(...)` 会 "not a function"(还常被 .catch 静默吞掉)。
4. **Phaser API 以 vendored 版本为准**:`screenToWorld` 在 3.80.1 不存在、`getWorldPoint` 返回 `.x/.y`;统一用 **`pointer.worldX/worldY`**(引擎自算、与渲染对齐)。别凭记忆写坐标换算。
5. **Container 命中/拖拽坑**:别用 InputPlugin 对 Container 子物体的 drag 坐标(错),也别依赖 setInteractive 的默认命中区;用 `AABB 数学 + grab 宽容 + 世界坐标`(地图引擎第④⑤层就是这么做的)。
6. **窗口旧缓存**:测试前让用户开新窗口/加 `?t=`。
7. **PowerShell/UTF-8**:写 `.ps1` 用纯 ASCII 消息,否则 Windows PowerShell 以 GBK 读会乱码甚至语法错;写文件用 UTF-8 BOM 或避免中文脚本文案。
8. **`processPath` / 转义**:Copy-Item 路径要 `split('\\').join('\\\\')` 双转义。
9. **live 对象不跨 RPC/HTTP**:跨边界一律纯 JSON(`serState()` 风格),序列化 live 对象会把宿主拖坏。
10. **插件宿主没有凭空 `harness` 变量**:能力一律 `ctx.get('subprocess'|'webServer'|'fs'|...)`;写 `harness.*` 会在启动时抛 `harness is not defined`,**卡死整个插件树并连累别的插件**(2026-08 实坑,当时把 dsh-session-log-export 一起拖崩)。
11. **client 注册名必须等于包全名**:`client.js` 用 `window.__ModuleLoader__.load({ id: '包全名', ... })`;id 必须与 npm 包名**完全一致**(如 `@deepseek-ai/dsh-farm-farmd`,不能写裸名),否则浏览器报 `loaded without registering`。
12. **常驻包/配置改动要"禁用→验证→启用"**:别直接改着上线;先临时把 patch 条目或包停掉、确认启动树正常,再启用;备份永远留一份(如 Documents\Codex\...\work\bak)。
13. **两个常驻 npm 副本在工作区沙箱外**:`D:\nodejs\node_modules\@deepseek-ai\dsh-farm-farmd\` 与 `C:\Users\24251\.dsh\profiles\node_modules\@deepseek-ai\dsh-farm-farmd\` 不在工作区(`F:\trae1\大肥鱼农场\`)。在线写它们会报 `EPERM / Access denied`——**那是沙箱拦截,不是"进程锁"**,别再指望"停 DSH 后再同步"这类方案(你是 DSH 里的 agent,停了就没你了)。要更新:要么在维护期用 danger 级权限一次性同步,要么保持页面在根目录、只改不影响运行态的东西。
14. **页面整理现状**:三张页面 + `phaser.min.js` 仍在农场根目录(未挪到 `pages\`,避免动常驻包);根目录已清理临时/诊断/测试目录,备份只留 `farm-layout-clean-before-2026.json` + `farm-game-progress-20260824-221730.html` 两份保命件。

## 6. 关键代码位置
- 插件逻辑:`F:\trae1\大肥鱼农场\farmd\host\*`(j 0-7 顺次拼接)`client\index.js`
- 打包/校验:`farmd\build.js`(骨架校验:首行 return {、括号闭合)、`farmd\deploy.ps1`
- 页面:`farmd-page.html`(仪表盘)、`farm-game.html`(地图+发动机分层)、`farm-env-chart.html`(曲线)、`phaser.min.js`
- 数据:`farmd-env.json`、`farm-layout.json`、`farmd-game.log`(都在 `F:\trae1\大肥鱼农场\`)
- 文档:README(索引)、ARCHITECTURE(蓝图)、本文件(SOP)

## 7. 常用端口/地址
- 服务在 `http://127.0.0.1:3080`(webServer 同一实例,端口以实际为准)。
- 仪表盘 `/farmd` · 地图 `/farmgame` · 曲线 `/farmenv`。

## 8. 下一步扩展提示
- 经营层(作物/资源/科技):在地图引擎的 BuildingController 同级加 PlantController / InventoryController,页面加 UI,数据走既有 store/routes 模板。
- 想免掉"重启重定义":把 `farmd\` 逻辑写进 host 组合 `cordis.yml`(常驻自动加载)。
