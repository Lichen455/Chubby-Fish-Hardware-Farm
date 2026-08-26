// gen-farm-pkg.mjs — 把 farm 打包成可装载的 Cordis 包(常驻用)
// 产物:D:\\nodejs\\node_modules\\@deepseek-ai\\dsh-farm-farmd\\
// 依据 band-notify(已常驻)的形态:index.js = ESM 默认导出 { name, inject?, apply };
// client.js = window.__ModuleLoader__.load 包裹,react 用 require("react"),slots 用 ctx.get。
// 注意:本脚本产出 host 来自 build/host.js(须先跑 node build.js);
// 组装后请 node --check 两份产物,并把同份内容同步到
// C:\\Users\\24251\\.dsh\\profiles\\node_modules\\@deepseek-ai\\dsh-farm-farmd\\ 保持两份一致。
import fs from "fs"
import path from "path"

const ROOT = "F:\\trae1\\大肥鱼农场"
const HOST = fs.readFileSync(path.join(ROOT, "farmd", "build", "host.js"), "utf8")
const CLIENT = fs.readFileSync(path.join(ROOT, "farmd", "build", "client.js"), "utf8")
const OUT = "D:\\nodejs\\node_modules\\@deepseek-ai\\dsh-farm-farmd"

// ---- index.js(Host):build/host.js 是 "return { inject,apply }",去掉 "return " 即成 ESM 默认导出 ----
let host = HOST
const ri = host.indexOf("return {")
if (ri >= 0) host = host.slice(ri + 6) // 去 "return "
const indexJs = "// 大肥鱼农场 · 常驻插件(Host 半体)\nexport default " + host.trimStart() + "\n"

// ---- client.js(Client 半体):手写干净版,镜像 band-notify 的 ModuleLoader 形态 ----
// react=require("react");slots=ctx.get("slots");id 必须=包全名(@deepseek-ai/dsh-farm-farmd);
// 按钮点击:Electron 壳(:3481)优先 → 失败先让 DSH 插件拉起壳,耐心轮询(~3.6s)等壳冷启动
//  → 仍失败才 window.open 兜底(罕见)。
const clientJs = `window.__ModuleLoader__.load({
	id: "@deepseek-ai/dsh-farm-farmd",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		var react = require("react");
		exports.apply = function(ctx) {
			var slots = ctx.get("slots");
			if (slots === undefined) return;
			var BT = { display: "inline-flex", alignItems: "center", justifyContent: "center", background: "transparent", border: "1px solid var(--dsw-alias-border-l1,#333)", borderRadius: "8px", padding: "2px 9px", fontSize: "15px", cursor: "pointer", lineHeight: "1.6", color: "var(--dsw-alias-label-primary,#eee)" };
			function Widget(props) {
				var u = window.location.origin + props.url;
				function open() {
					var p = props.page || "farmd";
					tryShell(p, 0);
				}
				function tryShell(p, attempt) {
					fetch("http://127.0.0.1:3481/open?page=" + p).then(function (r) { if (!r.ok) throw 0; }).catch(function () {
						if (attempt === 0) {
							// 壳没起来:先命 DSH 插件拉起壳
							try { fetch("http://" + window.location.host + "/farmd/shellup?page=" + p).catch(function () {}); } catch (e2) {}
							setTimeout(function () { tryShell(p, 1); }, 600);
						} else if (attempt < 6) {
							// 耐心等待壳冷启动(约 3.6s),避免刚落回丑陋浏览器弹窗
							setTimeout(function () { tryShell(p, attempt + 1); }, 600);
						} else {
							fallbackOpen();
						}
					});
				}
				function fallbackOpen() { if (u) { var base = u.split("?")[0]; window.open(base + "?t=" + Date.now(), props.winKey, "popup=yes,width=" + props.w + ",height=" + props.h + ",resizable=yes,scrollbars=yes"); } }
				return react.createElement("button", { style: BT, onClick: open, title: props.title }, props.label);
			}
			slots.inject("conversation.input.left", () => slots.register({ name: "conversation.input.left", id: "farmd-openwin", order: 70 }, () => react.createElement(Widget, { label: "📊", page: "farmd", url: "/farmd", winKey: "farmd", w: 460, h: 700, title: "仪表盘窗口" })));
			slots.inject("conversation.input.left", () => slots.register({ name: "conversation.input.left", id: "farmd-gameopen", order: 71 }, () => react.createElement(Widget, { label: "🌾", page: "farmgame", url: "/farmgame", winKey: "farmgame", w: 1180, h: 760, title: "大肥鱼农场 · 地图" })));
			slots.inject("conversation.input.left", () => slots.register({ name: "conversation.input.left", id: "farmd-envopen", order: 72 }, () => react.createElement(Widget, { label: "📈", page: "farmhenv", url: "/farmhenv", winKey: "farmenv", w: 900, h: 620, title: "环境数据曲线" })));
		};
		return module.exports;
	}
});
`

const pkgJson = {
  name: "@deepseek-ai/dsh-farm-farmd",
  version: "0.2.1",
  type: "module",
  main: "index.js",
  exports: {
    ".": "./index.js",
    "./client": "./client.js",
    "./package.json": "./package.json",
  },
  dsh: { client: { platform: "web" } },
  private: true,
}

fs.mkdirSync(OUT, { recursive: true })
fs.writeFileSync(path.join(OUT, "index.js"), indexJs, "utf8")
fs.writeFileSync(path.join(OUT, "client.js"), clientJs, "utf8")
fs.writeFileSync(path.join(OUT, "package.json"), JSON.stringify(pkgJson, null, 2), "utf8")
console.log("written:", OUT)
console.log("index.js", indexJs.length, "chars")
console.log("client.js", clientJs.length, "chars")
