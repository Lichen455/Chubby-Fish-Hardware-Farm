# 大肥鱼农场 · DSH 窗口承载壳(仅渲染)

- 用途:DSH 图标(📊🌾📈)点击后,让 Electron 窗口打开农场页面。
- 数据/采样/落盘全部在 DSH 插件那侧(/farmd /farmgame /farmhenv),
  本壳只"开窗口 + 加载页面",零写盘、零采样。

## 运行(先装一次依赖;用国内镜像)
cd F:\trae1\dafhaoyu-farm-app
npm install --registry=https://registry.npmmirror.com
npm start
# 默认打开 /farmd(仪表盘);点 DSH 图标会自动切到对应页面

## 与 DSH 的接线
- DSH 插件 client 按钮会先 fetch http://127.0.0.1:3481/open?page=...
  壳收到 → 打开/复用窗口并加载 http://127.0.0.1:3080/<page>
- 壳没在跑(fetch 失败)→ 自动回退成浏览器弹窗(照旧可用)

## 注意
- 壳不写任何文件,不会碰 farm-layout.json/farmd-env-full.json。
- 想彻底关掉壳:直接关窗口即可退出(单实例)。
