/* 大肥鱼农场 · 游戏主体 (由 build-game.mjs 从 farmd/game-src/ 生成) — 不要手改,改 game-src/ 再 build */

/* ============================================================
   大肥鱼农场 · 地图引擎(整理版)
   分层:
   1. 配置
   2. 纯网格数学(无场景依赖 —— 可单独复用/单测)
   3. BuildingController 建筑控制器(占用判定/加载/落格/取景)
   4. DragController  拖动控制器(引擎式 AABB + grab 抓取)
   5. CameraController 相机控制器(跟随/平移/缩放锚定光标)
   6. World 地形构建(离屏数据 + 绘制)
   7. Phaser 场景接线(init/create/update)
   ============================================================ */
/* 读懂本文件的三把钥匙:
   A. 建筑=空壳+NBT(数据):NBT 存名字/颜色/占地/门/作物/uid…;图形是"壳",每次代码重画、不存盘。
   B. 单位:一格 TILE=40 像素;建筑 b.gx/gy 是"左上格号",玩家 px/py 是"中心像素";换算像素=格号×40。
   C. 数据流:页面改数据 → saveFull() → POST /farmgame/layout → 落盘 farm-layout.json(单源)。
      运行时快照 occ/doorHoles(rebuildOcc)与 activeTriggers(门触发)要在增删/移动建筑后同步,否则"门进不去"。
      操作键:左键拖/放置/平移,中键收建筑进背包,右键收获作物,E 背包,WASD 走,/:命令。 */
/* ---------- 1. 配置 ---------- */
var TILE=40, MW=48, MH=36, MAPW=MW*TILE, MAPH=MH*TILE;
var MAX_ZOOM=3;                      // 放大上限(鼠标为中心的缩放,到顶截停)
// 图层阶梯:谁盖谁 = depth(大在上)。地形<建筑<玩家<提示<遮罩;拖拽建筑临时升到 DRAG,松手回 BUILDING
var DEPTHS={ TERRAIN:0, GROUND:1, BUILDING:2, DOOR:3, PLAYER:5, FACE:6, DRAG:10, HINT:100, FADE:500 };
var DOOR_HIT=TILE*0.6;                 // 门判定区边长:门标色块=判定区,同一常数,绝不拆开
var G1=0x5b9f3e, G2=0x6aa944, GD=0x4e8a36, WATER=0x3d7fd6, ROCK=0x9aa0a6, PATHC=0xc89a62, TREE=0x2f7d3b;
var CUID=1e3;                           // 建筑实例计数器:uid 就写在 nbt.uid 里,跨场景/重启唯一
// 建筑定义表(建筑ID = key)。以后加新建筑只加这一行即可:/spawn、初始布局、障碍、空气墙全走它
// DEFS = 每种建筑的"默认 NBT 模板"(名字/颜色/尺寸/门…都在里面;实例 NBT 覆盖它=任意建筑)
// 每条通用字段:tw/th=占几格;color=16 进制色;movable:false=玩家拖不动(树/石头);ghost:true=空气墙(仅 admin 显边界);label:false=不显示名字。
var DEFS={
  house:  {id:'house',  name:'民居',  color:0x8f5a2e, tw:3, th:3,
           door:{ local:{x:2*TILE+TILE/2, y:1*TILE+TILE/2},       // 门标在容器内的局部坐标(0.2格)
                  to:{scene:'house', enterX:8*TILE+TILE/2, enterY:16*TILE+TILE/2} }},  // 进门生成点(室内)
  store:  {id:'store',  name:'仓库',  color:0x6b4a2b, tw:2, th:2},
  green:  {id:'green',  name:'温室',  color:0x6fb98a, tw:2, th:2},
  well:   {id:'well',   name:'水井',  color:0x5c7a99, tw:2, th:2},
  field:  {id:'field',  name:'已耕地',color:0x8a5a32, tw:1, th:1},
  tree:   {id:'tree',   name:'树',    color:0x2f7d3b, tw:1, th:1, movable:false, label:false},
  rock:   {id:'rock',   name:'岩石',  color:0x9aa0a6, tw:1, th:1, movable:false, label:false},
  airwall:{id:'airwall',name:'空气墙',color:0x8899bb, tw:1, th:1, movable:true, ghost:true, label:false}
};
// 民居室内默认家具(可拖,持久化进民居场景的 building 列表)
var HOUSE_DEFAULTS=[
  {id:'bed',   name:'床',   color:0xc98fd0, tw:2, th:2, gx:9,  gy:10, movable:false},
  {id:'table', name:'方桌', color:0xc8a05a, tw:2, th:1, gx:15, gy:13, movable:false},
  {id:'stove', name:'灶台', color:0x9a8f8f, tw:1, th:1, gx:21, gy:20, movable:false},
  {id:'rug',   name:'地毯', color:0x8a5fa8, tw:2, th:2, gx:12, gy:19, movable:false}
];
// 室内场景:木地板房间(格子 rx0..rx1, ry0..ry1)+墙体;墙上的门格 = 出口(踩回农场)
var HOUSE_ROOM={ rx0:6, rx1:24, ry0:8, ry1:22, doorX:6, doorY:16 };
var FLOOR=0x9a6b3f, WALL=0x6b6f76, VOID=0x212830;
// 初始布局(玩家模式开局就有的建筑)
var DEFAULTS=[
  {id:'house',name:'民居',color:0x8f5a2e,tw:3,th:3,gx:19,gy:13},
  {id:'store',name:'仓库',color:0x6b4a2b,tw:2,th:2,gx:24,gy:14},
  {id:'green',name:'温室',color:0x6fb98a,tw:2,th:2,gx:19,gy:19},
  {id:'well', name:'水井',color:0x5c7a99,tw:2,th:2,gx:24,gy:19},
  {id:'field',name:'已耕地',color:0x8a5a32,tw:1,th:1,gx:22,gy:17}
];

// ---------- 1b. 物品系统(Item 类 + 物品栏) ----------
// 物品注册表:加新物品=加一行。
//   字段:kind=tool(工具,只持一件)/material(材料,叠 99)/build(收捡的"可放置物件",系统生成);
//   stack:false=不可合并(每格只一件);max=单格叠加上限;use(s)=E 键使用它的行为钩子;state=同 id 的物品共享小袋(作物熟度等)。
var ITEMS = {
  hoe: {
    id: 'hoe',
    name: '锄头',
    icon: '🪓',
    kind: 'tool',
    max: 1,
    desc: '开垦耕地',
    use: function (s) {
      if (s.hintT) s.hintT.setText('锄头:选一块可耕地块使用(待接入种地)')
    },
  },
  water: {
    id: 'water',
    name: '水壶',
    icon: '🫗',
    kind: 'tool',
    max: 1,
    desc: '浇水灌溉',
    use: function (s) {
      if (s.hintT) s.hintT.setText('水壶:给作物浇一级水(待接入)')
    },
  },
  wheat: {
    id: 'wheat',
    name: '小麦',
    icon: '🌾',
    kind: 'material',
    stack: true,
    max: 99,
    use: null,
  },
}
// 作物注册表:加新作物=加一行。
//   rate = 每秒 growth.progress 增量(成熟=progress 1);阈值 stages(0..1)= 每个阶段到哪算过
//   frames = 每阶段"材质色";harvest = 熟了收什么;legacySec = 老档(plantedAt 时间制)折进度的参考秒数
// 生长权威数据就是 progress:阶段由它现算、不存;plantedAt 只用于迁移,见到会被删。
var CROPS = {
  wheat: {
    name: "小麦",
    rate: 1 / 50,   // 每秒进度 1/50 → 50s 成熟
    stages: [0.2, 0.4, 0.6, 0.8, 1.0],   // 推进度到这界就换一阶段(苗→…→熟)
    frames: [0x427a2f, 0x5a9140, 0x86c05a, 0xe6c94f, 0xffd94f],
    legacySec: 50,
    harvest: { item: "wheat", n: 3 },
  },
}
// 纯函数:作物阶段 = 由 growth.progress(0..1) 现算(阶段不存,永远由进度推)
// 返回 -1=没种; 0..stages.length-1=阶段; stages.length=成熟
function growthStage(g) {
  if (!g || !g.crop || typeof g.progress !== 'number' && !g.plantedAt) return -1
  var st = (CROPS[g.crop] && CROPS[g.crop].stages) || []
  var s = 0
  for (var i = 0; i < st.length; i++) if (g.progress >= st[i]) s++
  return s
}
// 迁移/兜底:老档只有 plantedAt(时间制) → 折成进度;缺 progress → 0
function ensureGrowthProgress(g) {
  if (!g) return
  if (typeof g.progress !== 'number' && g.plantedAt) {
    var sec = (CROPS[g.crop] && CROPS[g.crop].legacySec) || 5 * 10
    g.progress = Math.min(1, Math.max(0, (Date.now() - g.plantedAt) / 1000 / sec))
  }
  if (typeof g.progress !== 'number') g.progress = 0
  g.progress = Math.round(g.progress * 10000) / 10000   // 4 位小数
  if (g.progress > 1) g.progress = 1
  if (g.progress < 0) g.progress = 0
}
// Item 实例:同 id 在物品栏里合并;count 是当前数量,state 存该品类进度(如作物熟度)
function Item(id, count, state) {
  var d = ITEMS[id] || { id: id, name: id, icon: '❓', kind: 'material', stack: true, max: 99, desc: '' }
  var it = {
    id: d.id,
    name: d.name,
    icon: d.icon,
    kind: d.kind || 'material',
    stack: d.stack !== false,
    max: d.max || 99,
    count: Number(count) || 0,
    state: state || {},
    def: d,
  }
  // "可放置物件":id 形如 build-<uid>,状态里包着整包 NBT —— 存档恢复时据此认出它
  if (id.slice(0, 6) === 'build-' && state && state.nbt) {
    it.name = (state.nbt.name || state.nbt.type || id)
    it.icon = '📦'
    it.kind = 'build'
    it.stack = false
    it.max = 1
    it.def = {
      id: id,
      name: it.name,
      icon: '📦',
      kind: 'build',
      stack: false,
      max: 1,
      desc: '中键收起 · 左键放置',
      use: function (s) {
        if (s.hintT) s.hintT.setText('这是建筑物件:选中后 左键 放到场景(有幽灵预览+碰撞检查),右键=取消')
      },
    }
  }
  return it
}
// 把一栋建筑的整包 NBT 打包成一个"可放置物件"物品(收进物品栏那件)
// 物品 id 必须唯一:场景里可能 uid 撞号,靠 uid 会导致多个 📦 同 id → 放置时 remove 按 id 误删别的格
makeBuildItem.seq = (makeBuildItem.seq || 0)
function makeBuildItem(nbt) {
  var n = clonePlain(nbt || {})
  makeBuildItem.seq++
  var key = (n.uid || ('b' + (CUID++)))
  var id = 'build-' + key + '-' + makeBuildItem.seq
  var it = Item(id, 1, { nbt: n })
  return it
}
// InventoryController:全局物品栏(跨场景共用)。
//   items[0..9] = 快捷栏(底部条)、box[0..19] = 大背包(E 键打开);格位固定,"停在哪格就是哪格",空格显示空槽。
//   装备 = 快捷栏第 0 格(hand());E 键 = 开/关背包 + 使用装备(update 里判)。
//   每次改动 commit() 防抖 150ms 落盘;存档格式 {bar:[{id,count,state}], box:[...]}。
function InventoryController(scene) {
  var ic = this
  this.items = new Array(10)   // 固定 10 格(undefined=空)——物品停在哪个格就是哪个格,不自动左整理
  this.box = new Array(20)   // 固定 20 格
  this.dom = null
  this.lastSel = 0
  this.BARMAX = 10
  this.BOXMAX = 20
  this.bpkEl = null
  this.barRow = null
  this.bkGrid = null
  this.bpkOpen = false
  // —— P4 背包窗口 DOM(一次性) ——
  if (!document.getElementById('bpk')) {
    var bp = document.createElement('div')
    bp.id = 'bpk'
    bp.style.display = 'none'
    bp.innerHTML =
      '<div class="h">🎒 背包 <span class="x">E 关闭</span></div>' +
      '<div class="cols">' +
      '<div><div class="lbl">快捷栏</div><div class="vbar"></div></div>' +
      '<div><div class="lbl">背包(20)</div><div class="bk-cols"></div></div>' +
      '</div>' +
      '<div class="hint">把物品拖到另一格(快速栏↔背包都行);停在哪格就是哪格</div>'
    document.body.appendChild(bp)
    this.bpkEl = bp
    this.barRow = bp.querySelector('.vbar')
    this.bkGrid = bp.querySelector('.bk-cols')
  }
  // 加物品:先叠已有同类,没放完再开第一个空槽;快捷栏满则不收。
  this.add = function (id, n, state) {
    n = Number(n) || 0
    if (n <= 0) return 0
    if ((ITEMS[id] && ITEMS[id].stack === false) && this.count(id) > 0) return 0   // 工具类只能持一件
    var took = 0   // 这次实际加进去了多少
    // 步 1:先找"快捷栏 10 格"里已有的同类堆,往里叠(count 累加,受 max 堆上线限制)
    for (var i = 0; i < 10 && n > 0; i++) {
      var it = this.items[i]
      if (!it) continue
      if (it.id === id) {
        var add = Math.min(n, (it.max || 99) - it.count)
        it.count += add
        took += add
        n -= add
        if (state) Object.assign(it.state, state)
      }
    }
    // 步 2:还没放完 → 找第一个空槽,新建一格 Item 放进去(每格先塞满一叠,再开下一格)
    for (var i2 = 0; i2 < 10 && n > 0; i2++) {
      if (this.items[i2] !== undefined) continue
      var cap = Math.min(n, (ITEMS[id] && ITEMS[id].max) || 99)
      this.items[i2] = Item(id, cap, state)
      took += cap
      n -= cap
    }
    if (n > 0 && scene.hintT) scene.hintT.setText('快速栏已满(10格)')   // 还没放完→栏满了提示
    this.render()
    try { logl('ITEM +' + id + ' x' + took + ' total=' + this.count(id)) } catch (e) { /* ignore */ }
    this.commit()
    return took
  }
  // 扣物品:先扣快捷栏,不足再扣背包(全库存);同 id 分散多格时从尾格往前扣
  this.remove = function (id, n) {
    n = Number(n) || 0
    for (var i = 0; i < 10 && n > 0; i++) {
      var it = this.items[i]
      if (!it || it.id !== id) continue
      var take = Math.min(it.count, n)
      it.count -= take
      n -= take
      if (it.count <= 0) this.items[i] = undefined   // 这格扣空→清成空槽
    }
    for (var j = 0; j < 20 && n > 0; j++) {
      var jt = this.box[j]
      if (!jt || jt.id !== id) continue
      var take2 = Math.min(jt.count, n)
      jt.count -= take2
      n -= take2
      if (jt.count <= 0) this.box[j] = undefined
    }
    this.render()
    if (this.bpkOpen) this.renderBox()
    this.commit()
    return n   // 返回"还差几件扣不动"(0=够扣)
  }
  this.count = function (id) {
    var c = 0
    for (var i = 0; i < 10; i++) {
      var it = this.items[i]
      if (it && it.id === id) c += it.count
    }   // 快捷栏
    for (var j = 0; j < 20; j++) {
      var jt = this.box[j]
      if (jt && jt.id === id) c += jt.count
    }   // 背包
    return c   // 全局库存 = 两区相加
  }
  // 按"对象引用"移除(放置建筑用):不依赖 id,即使两个物品 id 相同也只删目标对象本身
  this.removeObj = function (obj) {
    if (!obj) return
    for (var i = 0; i < 10; i++) {
      if (this.items[i] === obj) {
        this.items[i] = undefined
        break
      }
    }
    for (var j = 0; j < 20; j++) {
      if (this.box[j] === obj) {
        this.box[j] = undefined
        break
      }
    }
    this.render()
    if (this.bpkOpen) this.renderBox()
    this.commit()
  }
  // 直接塞一件已构好的物品(收捡的建筑件):限 10 格,塞进第一个空位并选中
  this.placeItem = function (obj) {
    if (!obj) return null
    var slot = -1
    for (var i = 0; i < 10; i++) {
      if (this.items[i] === undefined) {
        slot = i
        break
      }
    }
    if (slot < 0) {
      if (scene.hintT) scene.hintT.setText('快速栏已满(10格)')
      return null
    }
    this.items[slot] = obj
    this.lastSel = slot
    this.render()
    if (this.bpkOpen) this.renderBox()
    this.commit()
    return obj
  }
  // 背包一变即落盘(防抖 150ms):/give、右键收获、clear 都立刻继承,关窗口重开不丢
  this.commit = function () {
    try {
      if (scene.saveFull) {
        if (scene.invCommitTimer) clearTimeout(scene.invCommitTimer)
        scene.invCommitTimer = setTimeout(function () {
          try { scene.saveFull() } catch (e) { /* ignore */ }
        }, 150)
      }
    } catch (e) { /* ignore */ }
  }
  this.hand = function () {
    return this.items[0] || null
  }
  // 槽位互换(快速栏内部,固定格):目标格有物→交换;空→移到那格,其它格不动
  this.moveItem = function (from, to) {
    if (from === to || from < 0 || from >= 10 || to < 0 || to >= 10 || this.items[from] === undefined) return
    if (this.items[to] === undefined) {
      this.items[to] = this.items[from]
      this.items[from] = undefined
    } else {
      var tmp = this.items[from]
      this.items[from] = this.items[to]
      this.items[to] = tmp
    }
    this.render()
    if (this.bpkOpen) this.renderBox()
    this.commit()
  }
  // 背包↔快速栏(固定格:格与格直接换/移,其它格不动)
  this.swapBarBox = function (barIdx, boxIdx) {
    if (barIdx < 0 || barIdx >= 10 || boxIdx < 0 || boxIdx >= 20) return
    var a = this.items[barIdx]
    var b = this.box[boxIdx]
    if (!a && !b) return
    if (a && b) {
      this.items[barIdx] = b
      this.box[boxIdx] = a
    } else if (b) {
      this.items[barIdx] = b
      this.box[boxIdx] = undefined
    } else {
      this.box[boxIdx] = a
      this.items[barIdx] = undefined
    }
    this.render()
    if (this.bpkOpen) this.renderBox()
    this.commit()
  }
  // 背包内部移动/交换(固定格)
  this.moveBox = function (from, to) {
    if (from === to || from < 0 || from >= 20 || to < 0 || to >= 20 || this.box[from] === undefined) return
    if (this.box[to] === undefined) {
      this.box[to] = this.box[from]
      this.box[from] = undefined
    } else {
      var tb = this.box[from]
      this.box[from] = this.box[to]
      this.box[to] = tb
    }
    this.renderBox()
    this.commit()
  }
  // E 开/关背包窗口(游戏暂停由场景处理)
  this.openBackpack = function () {
    this.bpkOpen = true
    if (this.bpkEl) {
      this.bpkEl.style.display = 'block'
      this.renderBox()
    }
    logl('BPK-OPEN')
  }
  this.closeBackpack = function () {
    this.bpkOpen = false
    if (this.bpkEl) this.bpkEl.style.display = 'none'
    logl('BPK-CLOSE')
  }
  // 快速栏第 i 格点击:只是选中(装备提示);互换全靠"拖到格子"
  this.selSlot = function (i) {
    this.lastSel = i
    this.render()
    if (this.bpkOpen) this.renderBox()
    var it = this.items[i]
    if (scene.hintT) scene.hintT.setText(it ? ('装备: ' + it.icon + ' ' + it.name + ' — ' + (it.def.desc || '')) : ('空槽 ' + (i + 1)))
  }
  // 统一 drop:放进快速栏第 i 格 或 背包第 j 格
  this.dropToBar = function (i, e) {
    e.preventDefault()
    var d = e.dataTransfer.getData('text/plain')
    if (String(d).slice(0, 4) === 'bar-') {
      ic.moveItem(parseInt(String(d).slice(4), 10), i)
      return
    }
    if (String(d).slice(0, 4) === 'box-') {
      ic.swapBarBox(i, parseInt(String(d).slice(4), 10))
      return
    }
    var f = parseInt(d, 10)
    if (!isNaN(f)) ic.moveItem(f, i)
  }
  this.dropToBox = function (j, e) {
    e.preventDefault()
    var d = e.dataTransfer.getData('text/plain')
    if (String(d).slice(0, 4) === 'bar-') {
      ic.swapBarBox(parseInt(String(d).slice(4), 10), j)
      return
    }
    if (String(d).slice(0, 4) === 'box-') {
      ic.moveBox(parseInt(String(d).slice(4), 10), j)
      return
    }
  }
  this.useHand = function () {
    var it = this.hand()
    if (!it) return
    var u = it.def.use
    if (typeof u === 'function') u(scene)
  }
  // 底部快捷栏(fixed 10 格;没东西的槽就空着)
  this.render = function () {
    if (!this.dom) return
    var w = this.dom.querySelector('[id="slot-row"]')
    if (!w) return
    while (w.firstChild) w.removeChild(w.firstChild)
    for (var i = 0; i < 10; i++) {
      var it = this.items[i]
      var el = document.createElement('div')
      el.className = 'slot' + (i === this.lastSel ? ' sel' : '') + (it ? '' : ' empty')
      el.innerHTML = '<span class="idx">' + (i + 1) + '</span>' +
        (it ? ('<span class="k-kind ' + it.kind + '"></span><span class="ic">' + it.icon + '</span>' + (it.stack ? '<span class="ct">' + it.count + '</span>' : '')) : '')
      el.title = it ? (it.name + ' · ' + (it.def.desc || '')) : '空槽'
      el.onclick = (function (i) {
        return function () { ic.selSlot(i) }
      })(i)
      // 槽位拖拽:有物的槽可拖去别的槽(空/有物都能接收),放下即交换顺序
      el.draggable = !!it
      if (it) {
        el.ondragstart = (function (i) {
          return function (e) {
            e.dataTransfer.setData('text/plain', 'bar-' + i)
            e.dataTransfer.effectAllowed = 'move'
          }
        })(i)
      }
      el.ondragover = function (e) { e.preventDefault() }
      el.ondrop = (function (i) {
        return function (e) { ic.dropToBar(i, e) }
      })(i)
      w.appendChild(el)
    }
  }
  // 背包窗口内两排(E 打开时)
  this.renderBox = function () {
    if (!this.bpkEl || !this.barRow || !this.bkGrid) return
    var wb = this.barRow
    while (wb.firstChild) wb.removeChild(wb.firstChild)
    for (var i = 0; i < 10; i++) {
      var it = this.items[i]
      var el = document.createElement('div')
      el.className = 'slot' + (i === this.lastSel ? ' sel' : '') + (it ? '' : ' empty')
      el.innerHTML = (it ? ('<span class="k-kind ' + it.kind + '"></span><span class="ic">' + it.icon + '</span>' + (it.stack ? '<span class="ct">' + it.count + '</span>' : '')) : '')
      el.title = it ? (it.name + ' · ' + (it.def.desc || '')) : '空槽'
      el.onclick = (function (i) {
        return function () { ic.selSlot(i) }
      })(i)
      el.draggable = !!it
      if (it) {
        el.ondragstart = (function (i) {
          return function (e) {
            e.dataTransfer.setData('text/plain', 'bar-' + i)
            e.dataTransfer.effectAllowed = 'move'
          }
        })(i)
      }
      el.ondragover = function (e) { e.preventDefault() }
      el.ondrop = (function (i) {
        return function (e) { ic.dropToBar(i, e) }
      })(i)
      wb.appendChild(el)
    }
    var wx = this.bkGrid
    while (wx.firstChild) wx.removeChild(wx.firstChild)
    var colsAB = []
    for (var z = 0; z < 2; z++) {
      var vc = document.createElement('div')
      vc.className = 'vcol'
      wx.appendChild(vc)
      colsAB.push(vc)
    }
    for (var j = 0; j < 20; j++) {
      var tg = colsAB[(j < 10) ? 0 : 1]
      var it2 = this.box[j]
      var el2 = document.createElement('div')
      el2.className = 'slot' + (it2 ? '' : ' empty')
      el2.innerHTML = (it2 ? ('<span class="k-kind ' + it2.kind + '"></span><span class="ic">' + it2.icon + '</span>' + (it2.stack ? '<span class="ct">' + it2.count + '</span>' : '')) : '')
      el2.title = it2 ? (it2.name + ' · ' + (it2.def.desc || '')) : '空槽'
      el2.draggable = !!it2
      if (it2) {
        el2.ondragstart = (function (j) {
          return function (e) {
            e.dataTransfer.setData('text/plain', 'box-' + j)
            e.dataTransfer.effectAllowed = 'move'
          }
        })(j)
      }
      el2.ondragover = function (e) { e.preventDefault() }
      el2.ondrop = (function (j) {
        return function (e) { ic.dropToBox(j, e) }
      })(j)
      tg.appendChild(el2)
    }
  }
}
/* ---------- 2. 纯网格数学(可复用、可单测) ---------- */
// 建筑 footprint 占用的格子集合 [[x,y],...]
function footprintCells(b, gx, gy) {
  var cs = []
  for (var yy = 0; yy < b.th; yy++) {
    for (var xx = 0; xx < b.tw; xx++) cs.push([gx + xx, gy + yy])
  }
  return cs
}
// 两组格子是否有交集
function cellsOverlap(csA, csB) {
  for (var i = 0; i < csA.length; i++) {
    var a = csA[i][0]
    var c = csA[i][1]
    for (var j = 0; j < csB.length; j++) {
      if (csB[j][0] === a && csB[j][1] === c) return true
    }
  }
  return false
}
// 两像素矩形交集;无交集返回 null
function rectOverlap(a, b) {
  var x1 = Math.max(a.x, b.x)
  var y1 = Math.max(a.y, b.y)
  var x2 = Math.min(a.x + a.w, b.x + b.w)
  var y2 = Math.min(a.y + a.h, b.y + b.h)
  if (x2 < x1 || y2 < y1) return null
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}
// 取世界坐标到像素单位矩形 -> 命中它需检查的格子范围(玩家移动用)
function tilesInRect(ax, ay, aw, ah) {
  return {
    x0: Math.floor((ax - aw / 2) / TILE),
    y0: Math.floor((ay - ah / 2) / TILE),
    x1: Math.floor((ax + aw / 2) / TILE),
    y1: Math.floor((ay + ah / 2) / TILE),
  }
}
// 合并建筑定义:传入 纯ID / 含ID的对象 都会并入 DEFS 表的基础属性(id/名字/颜色/尺寸/movable/ghost...)
function mergeDef(def) {
  if (typeof def === 'string') {
    var dd = DEFS[def] || { id: def, name: def, color: 0x777777, tw: 1, th: 1 }
    return Object.assign({}, dd, { gx: 0, gy: 0 })
  }
  var base = (def && def.id && DEFS[def.id]) ? DEFS[def.id] : {}
  return Object.assign({}, base, def || {})
}
// 深拷贝纯数据(壳/函数不适用)
function clonePlain(o) {
  try {
    return JSON.parse(JSON.stringify(o))
  } catch (e) {
    return Object.assign({}, o)
  }
}
// makeNBT:把"输入的散装 def"合成完整 NBT。
//   规则:先整包照抄 d.nbt(若有),再用 `defl` 只补"缺失"字段 —— 已有的一律不覆盖。
//   含义:NBT 永远优先、散装字段只兜底;所以 /nbt 或 /mk 写过的字段重载后不变。
function makeNBT(d) {
  if (typeof d === 'string') d = { id: d }
  var id0 = (d.id) || (d.nbt && d.nbt.type) || 'custom'   // 没 ID → 通用模板(无模板的建筑叫 custom)
  var base = DEFS[id0] || {}
  var N = {}
  if (d.nbt && typeof d.nbt === 'object') {
    try { N = clonePlain(d.nbt) } catch (e) { N = {} }
  }
  function defl(k, v) {
    if (N[k] === undefined) N[k] = v
  }
  defl('type', id0)
  defl('name', (d.name !== undefined ? d.name : base.name) || 'custom')
  defl('color', d.color !== undefined ? d.color : (base.color == null ? 0x777777 : base.color))
  defl('size', { tw: (d.tw || base.tw || 1), th: (d.th || base.th || 1) })
  // 门:优先已经存的 nbt.door;否则从旧散装(enterCell/enter 或 door/enter)推算
  if (N.door == null && base.door) N.door = clonePlain(base.door)
  var doorLocal0 = null
  var doorTo0 = null
  if (d.door && typeof d.door.x === 'number' && d.enter) {
    doorLocal0 = { x: d.door.x, y: d.door.y }
    doorTo0 = { scene: d.enter.scene, enterX: d.enter.enterX, enterY: d.enter.enterY }
  } else if (d.enterCell && d.enter) {
    doorLocal0 = { x: d.enterCell.dx * TILE + TILE / 2, y: d.enterCell.dy * TILE + TILE / 2 }
    doorTo0 = { scene: d.enter.scene, enterX: d.enter.enterX, enterY: d.enter.enterY }
  }
  if (doorLocal0 && !N.door.local) N.door.local = doorLocal0
  if (doorTo0 && !N.door.to) N.door.to = doorTo0
  defl('movable', d.movable !== undefined ? d.movable : (base.movable !== false))
  defl('ghost', d.ghost !== undefined ? !!d.ghost : !!base.ghost)
  defl('label', d.label !== undefined ? d.label : (base.label !== false))
  if (typeof N.pos !== 'object' || N.pos == null) N.pos = { gx: 0, gy: 0 }
  return N
}

// 把 {…} 原始 NBT 文本安全解析成对象(MC 风格;支持字符串/数字/0x/布尔/嵌套{});失败返回 null
function parseRawNBT(str) {
  str = String(str || '').trim()
  if (!str || str.charAt(0) !== '{') return null
  var pos = 1
  var L = str.length
  var err = false
  var root = {}
  var openDepth = 1   // 根 '{' 已在 pos0,初始 1
  function skip() {
    while (pos < L && (str.charAt(pos) === ' ' || str.charAt(pos) === '\t' || str.charAt(pos) === '\n' || str.charAt(pos) === '\r')) pos++
  }
  function parseVal(depth) {
    if (depth > 12 || err) return null
    skip()
    if (pos >= L) return null
    var c = str.charAt(pos)
    if (c === '{') {
      openDepth++
      var o = {}
      pos++
      parseObj(o, depth + 1)
      return o
    }
    if (c === '"') {
      var i = pos + 1
      var buf = ''
      while (i < L) {
        var qc = str.charAt(i)
        if (qc === '\\') {
          buf += str.charAt(i + 1)
          i += 2
          continue
        }
        if (qc === '"') break
        buf += qc
        i++
      }
      pos = i + 1
      return buf
    }
    var m = /^(?:0x[0-9a-fA-F]+|-?[0-9]+(?:\.[0-9]+)?|true|false|null)/.exec(str.slice(pos))
    if (m) {
      var rw = m[0]
      pos += rw.length
      if (rw === 'true') return true
      if (rw === 'false') return false
      if (rw === 'null') return null
      if (/^0x[0-9a-fA-F]+$/.test(rw)) return parseInt(rw.slice(2), 16)
      return parseFloat(rw)
    }
    return null
  }
  function parseObj(node, depth) {
    if (err || depth > 12) return
    while (pos < L) {
      skip()
      if (pos >= L) break
      var c = str.charAt(pos)
      if (c === '}') {
        openDepth--
        pos++
        return
      }
      if (c === ',') {
        pos++
        continue
      }
      var key = null
      if (c === '"') {
        var q = pos + 1
        while (q < L) {
          if (str.charAt(q) === '\\') {
            q += 2
            continue
          }
          if (str.charAt(q) === '"') {
            key = str.slice(pos + 1, q)
            q++
            break
          }
          q++
        }
        pos = q
      } else {
        var km = /^([A-Za-z0-9_\.\-]+)\s*:/.exec(str.slice(pos))
        if (km) {
          key = km[1]
          pos += km[1].length
        }
      }
      if (key == null) {
        err = true
        pos++
        continue
      }
      skip()
      if (str.charAt(pos) === ':') pos++
      if (key.indexOf('.') >= 0) assignPath(node, key, parseVal(depth))
      else node[key] = parseVal(depth)
    }
  }
  parseObj(root, 0)
  if (openDepth !== 0) err = true
  if (err) return null
  return root
}
// 把 a.b.c = v 写成嵌套(对象尽量用 {} 嵌套,这个是顺手的简写)
function assignPath(node, key, val) {
  var ks = key.split('.')
  var t = node
  for (var j = 0; j < ks.length - 1; j++) {
    t[ks[j]] = (t[ks[j]] === Object(t[ks[j]]) && !Array.isArray(t[ks[j]])) ? t[ks[j]] : {}
    t = t[ks[j]]
  }
  t[ks[ks.length - 1]] = val
}
// 命令寻址:@p=最近;uid/type 精确匹配;找不到返回 null
function resolveTarget(s, arg) {
  var bc = (s && s.buildingsCtrl) || null
  if (!bc) return null
  var a = String(arg == null ? '' : arg).trim()
  if (!a || a === '@p' || a === '@nearest') {
    var best = null
    var bd = 1e9
    for (var i = 0; i < bc.buildings.length; i++) {
      var b = bc.buildings[i]
      var d = (b.c.x - s.px) * (b.c.x - s.px) + (b.c.y - s.py) * (b.c.y - s.py)
      if (d < bd) {
        bd = d
        best = b
      }
    }
    return best
  }
  for (var j = 0; j < bc.buildings.length; j++) {
    var bb = bc.buildings[j]
    var u = (bb.nbt && bb.nbt.uid)
    if (u === a || bb.id === a) return bb
  }
  return null
}

// 找空位:偏上(北)优先 —— 锚点 (ax,ay)(网格) 选距其最近的可放格;拿不到就用站在场景中心的 fallback
function findFreeNear(s, def, ax, ay, maxR) {
  var bc = (s && s.buildingsCtrl) || null
  if (!bc || !bc.canPlaceHere || typeof s.px !== 'number') return null
  var best = null
  var bd = 1e9
  for (var r = 0; r <= maxR; r++) {
    for (var dy = -r; dy <= r; dy++) {
      for (var dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) + Math.abs(dy) !== r) continue
        var gx = Math.floor(s.px / TILE) + dx
        var gy = Math.floor(s.py / TILE) + dy
        if (!bc.canPlaceHere(def, gx, gy)) continue
        var d0 = (gx - ax) * (gx - ax) + (gy - ay) * (gy - ay)
        if (d0 < bd) {
          bd = d0
          best = { gx: gx, gy: gy }
        }
      }
    }
  }
  return best
}
/* ---------- 3. BuildingController ---------- */
// 建筑控制器:玩家世界里"所有建筑"的管家。
//   - 数据:来一栋(存档/命令/放置)都走 add(),按 NBT 物化成壳;走 rematerialize() 就地重画。
//   - 两张跟建筑走的内存表:occ(格子占用,玩家能不能踩)与 doorHoles(门标洞,玩家能不能穿),都由 rebuildOcc() 一并重算。
//   - 对外:canPlaceHere(能否放)、rectClear(玩家碰撞)、serialize(把壳同步回 NBT 再落盘)、snapAndSave(拖完落格)。
function BuildingController(scene, o) {
  var TILE2 = o.TILE
  var MW2 = o.MW
  var MH2 = o.MH
  var solid = o.solid
  var occ = []
  var y, x
  for (y = 0; y < MH2; y++) {
    occ[y] = new Array(MW2)
    for (x = 0; x < MW2; x++) occ[y][x] = false
  }
  var self = this
  this.buildings = []
  this.doorHoles = []   // 子格通行孔:中心=门标,宽=一格,让玩家从门标所在处穿过

  // (b, gx, gy) 是否可放置:在地图内、不压实体地形、不压其他建筑(跳过自身)
  function occupiable(b, gx, gy) {
    var cs = footprintCells(b, gx, gy)
    for (var k = 0; k < cs.length; k++) {
      var xx = cs[k][0]
      var yy = cs[k][1]
      if (xx < 0 || yy < 0 || xx >= MW2 || yy >= MH2) return false
      if (solid[yy][xx]) return false
    }
    for (var i = 0; i < self.buildings.length; i++) {
      var o2 = self.buildings[i]
      if (o2 === b) continue   // 关键:自己不算重叠,允许原地/贴边挪
      if (cellsOverlap(cs, footprintCells(o2, o2.gx, o2.gy))) return false
    }
    return true
  }
  // 重算占用表(全 footprint 占用;门的通行靠"子格孔"在 rectClear 豁免,不在这里挖格)
  this.rebuildOcc = function () {
    for (y = 0; y < MH2; y++) for (x = 0; x < MW2; x++) occ[y][x] = false
    for (var i = 0; i < self.buildings.length; i++) {
      var b = self.buildings[i]
      var cs = footprintCells(b, b.gx, b.gy)
      for (var k = 0; k < cs.length; k++) occ[cs[k][1]][cs[k][0]] = true
    }
    // 重算通行孔:中心 = 门标世界位置(子格精度),宽 = 整数格(物理洞)
    self.doorHoles = []
    for (var j = 0; j < self.buildings.length; j++) {
      var bb = self.buildings[j]
      if (bb.doorLocal) self.doorHoles.push({ x: bb.gx * TILE2 + bb.doorLocal.x, y: bb.gy * TILE2 + bb.doorLocal.y, s: TILE2 })
    }
  }
  // 抛弃当前场景全部建筑 UI(切场景用)
  this.clearUI = function () {
    self.doorHoles = []   // 门孔随建筑一起清
    for (var i = self.buildings.length - 1; i >= 0; i--) {
      var b = self.buildings[i]
      if (b.c && b.c.destroy) {
        try { b.c.destroy() } catch (e) { /* ignore */ }
      }
    }
    self.buildings.length = 0
    this.rebuildOcc()
  }
  // 新增一栋建筑(引擎式工厂):返回建筑对象 b
  // def 可为:对象{id,gx,gy,...} 或 纯ID字符串;自动并入 DEFS 表基础属性
  // movable:false = 固定障碍/装饰(玩家模式不可拖、不进存档);ghost = 空气墙(仅 admin 显边界)
  this.add = function (def) {
    var d = (typeof def === 'string') ? mergeDef(def) : (def || {})   // 允许输入"纯 ID 字符串"或"带散装字段的 def 对象"
    var N = makeNBT(d)   // 合成完整 NBT:整包优先 + DEFS 默认只补缺失
    // 作物字段只允许落在"田"上:树/石头/房子等非田建筑若有 till/growth 一律裁掉(防"树上收小麦")
    if (N.type !== 'field' && N.type !== undefined) {
      if (N.till) delete N.till
      if (N.growth) delete N.growth
    }
    var b = {}   // b = 这一栋的"壳"(运行时对象,不存盘)
    // uid 必唯一:档里给了 uid 且当前场景没占用 → 保留(收捡/放置要保原 uid);
    // 没给、或同 uid 已被本场其它建筑占用(撞号/复制残留) → 强制发新号(全局永不重复)
    {
      var u0 = N.uid
      var clashAll = false
      if (u0) {
        for (var zz = 0; zz < self.buildings.length; zz++) {
          var ob = self.buildings[zz]
          if (ob.nbt && ob.nbt.uid === u0) {
            clashAll = true
            break
          }
        }   // 扫描本场已有 uid
      }
      N.uid = (u0 && !clashAll) ? u0 : (scene.allocUid ? scene.allocUid() : ('b' + (CUID++)))   // 保留 or 派新号
      if (scene.uidTaken && scene.uidTaken.add) scene.uidTaken.add(N.uid)   // 记入历史,后续发号不再重复
    }
    // 落格坐标:优先外部给的 gx/gy,其次 NBT.pos,最后兜底放中央格
    var gx = (d.gx != null) ? d.gx : ((N.pos && N.pos.gx != null) ? N.pos.gx : Math.floor(MW2 / 2))
    var gy = (d.gy != null) ? d.gy : ((N.pos && N.pos.gy != null) ? N.pos.gy : 12)
    N.pos = N.pos || {}
    N.pos.gx = Math.floor(gx)
    N.pos.gy = Math.floor(gy)   // 写回 NBT,存档才有坐标
    // 壳 ← 从 NBT 物化:把数据翻译成"图形怎么画"
    b.nbt = N
    b.id = N.type || N.uid   // id=类型名(供命中/命令按 type 找)
    b.name = N.name || ''
    b.color = (N.color == null ? 0x8f5a2e : N.color)
    b.tw = (N.size && N.size.tw) || 1
    b.th = (N.size && N.size.th) || 1   // 占地格数
    b.movable = (N.movable !== false)
    b.ghost = !!N.ghost
    b.label = (N.label !== false)
    b.gx = N.pos.gx
    b.gy = N.pos.gy
    if (!occupiable(b, b.gx, b.gy)) {
      b.gx = Math.floor(MW2 / 2)
      b.gy = 12
      N.pos.gx = b.gx
      N.pos.gy = b.gy
    }   // 放不下→兜底到中央(不二次校验)
    var w = b.tw * TILE2
    var h = b.th * TILE2
    b.w = w
    b.h = h   // 像素尺寸=格数×40
    b.c = scene.add.container(b.gx * TILE2, b.gy * TILE2)   // 容器放"左上格"坐标(container 原点=左上)
    b.fill = scene.add.rectangle(0, 0, w, h, b.color).setOrigin(0, 0)   // 底矩形(origin=左上,和格子对齐)
    if (N.till && N.till.tilled) b.fill.setFillStyle(0x9a6b3f, 1)   // 田且翻过 → 换个浅褐色
    b.outline = scene.add.rectangle(0, 0, w, h, 0x000000, 0)
      .setStrokeStyle(2, b.movable ? 0xddff88 : 0x999999, 0.9).setOrigin(0, 0)   // 描边:可拖=亮绿,固定=灰
    b.c.add(b.fill)
    b.c.add(b.outline)
    if (b.label && b.name) {
      b.nameText = scene.add.text(4, 4, b.name, { font: '13px "Segoe UI"', fill: '#f5d9b0' })
      b.c.add(b.nameText)
    }   // 名字标签
    if (b.ghost) {
      b.fill.alpha = 0
      b.outline.alpha = (scene.mode === 'admin') ? 0.6 : 0
    }   // 空气墙:admin 才显边框
    b.c.__b = b
    b.c.setDepth(DEPTHS.BUILDING)
    self.buildings.push(b)   // 记回建筑列表(命中/存档都遍历它)
    // 作物层:有 nbt.growth → 叠作物小块(材质按阶段换,GrowthSystem 每帧重算)
    b._growStage = -1   // 上次的阶段标记,-1=未初始化,第一帧必换色
    if (N.growth && N.growth.crop && CROPS[N.growth.crop]) {
      b.cropMark = scene.add.rectangle(TILE2 / 2, TILE2 / 2, TILE2 - 12, TILE2 - 12, 0x427a2f, 1)   // 田中央小方块=作物
      b.c.add(b.cropMark)
    }
    // 门(来自 NBT) → 门标/判定/洞窗 + enterCell
    if (N.door && N.door.to) {
      var lx0
      var ly0
      if (N.door.local && typeof N.door.local.x === 'number') {
        lx0 = N.door.local.x
        ly0 = N.door.local.y
      } else {
        lx0 = TILE2 / 2
        ly0 = TILE2 / 2
      }   // 门标在"这栋容器"内的局部坐标;缺省:正中
      b.doorLocal = { x: lx0, y: ly0 }
      b.enter = { scene: N.door.to.scene, enterX: N.door.to.enterX, enterY: N.door.to.enterY }   // 进门去哪(场景+落点像素)
      var eci0 = Math.floor(lx0 / TILE2)
      var ecj0 = Math.floor(ly0 / TILE2)   // 门标映射到"这栋内部的第几格"
      b.enterCell = { cx: b.gx + eci0, cy: b.gy + ecj0 }   // 世界格号 = 建筑左上格 + 门标格号
      b.doorMark = scene.add.rectangle(lx0, ly0, DOOR_HIT, DOOR_HIT, 0x000000, 0).setStrokeStyle(2, 0xffdd66, 1)   // 亮黄判定框(也=触发区)
      b.doorFill = scene.add.rectangle(lx0, ly0, DOOR_HIT - 8, DOOR_HIT - 8, 0xe6c87a, 0.95)   // 门标本体(小黄块)
      b.doorHitMark = scene.add.rectangle(lx0, ly0, DOOR_HIT, DOOR_HIT, 0, 0).setStrokeStyle(1, 0xffffff, 0.55)   // 调试:判定白框
      b.doorHoleMark = scene.add.rectangle(lx0, ly0, TILE2, TILE2, 0, 0).setStrokeStyle(2, 0xffffff, 0.35)   // 通行洞(玩家能穿过这格)
      b.c.add(b.doorFill)
      b.c.add(b.doorMark)
      b.c.add(b.doorHitMark)
      b.c.add(b.doorHoleMark)
      logl('DOOR ' + b.id + ' @' + b.enterCell.cx + ',' + b.enterCell.cy + ' -> ' + b.enter.scene)
    }
    // 障碍单栋日志:批量加载期间(loadFrom)不逐栋打,免得一次 772 栋刷爆日志;末尾有统计一行。
    if ((b.id === 'tree' || b.id === 'rock' || b.id === 'airwall') && !scene._bulkVoid)
      logl('ADD ' + b.id + ' movable=' + b.movable + ' @' + b.gx + ',' + b.gy)
    return b
  }
  // 改 nbt 后就地重建:名字/颜色/尺寸/可拖/幽灵/门 → 重画+重算占地+刷新触发
  this.rematerialize = function (bb) {
    if (!bb || !bb.c || !bb.nbt) return
    var N = bb.nbt
    bb.name = N.name || ''
    bb.color = (N.color == null ? 0x8f5a2e : N.color)
    bb.tw = (N.size && N.size.tw) || 1
    bb.th = (N.size && N.size.th) || 1
    bb.w = bb.tw * TILE2
    bb.h = bb.th * TILE2
    bb.movable = (N.movable !== false)
    bb.ghost = !!N.ghost
    bb.label = (N.label !== false)
    if (bb.fill) {
      bb.fill.setFillStyle(bb.color, 1)
      bb.fill.setSize(bb.w, bb.h)
      if (bb.nbt && bb.nbt.till && bb.nbt.till.tilled) bb.fill.setFillStyle(0x9a6b3f, 1)
    }   // 翻地变色(就地/重启都生效)
    if (bb.outline) {
      bb.outline.setSize(bb.w, bb.h)
      bb.outline.setStrokeStyle(2, bb.movable ? 0xddff88 : 0x999999, 0.9)
    }
    if (bb.ghost) {
      bb.fill.alpha = 0
      bb.outline.alpha = (scene.mode === 'admin') ? 0.6 : 0
    } else {
      bb.fill.alpha = 1
      bb.outline.alpha = 1
    }
    // 名字标签
    if (bb.nameText) {
      try { bb.nameText.destroy() } catch (e) { /* ignore */ }
      bb.nameText = null
    }
    if (bb.label && bb.name) {
      bb.nameText = scene.add.text(4, 4, bb.name, { font: '13px "Segoe UI"', fill: '#f5d9b0' })
      bb.c.add(bb.nameText)
    }
    // 门
    if (N.door && N.door.to) {
      var lx = (N.door.local && typeof N.door.local.x === 'number') ? N.door.local.x : TILE2 / 2
      var ly = (N.door.local && typeof N.door.local.y === 'number') ? N.door.local.y : TILE2 / 2
      if (!bb.doorLocal) bb.doorLocal = { x: lx, y: ly }
      else { bb.doorLocal.x = lx; bb.doorLocal.y = ly }
      bb.enter = { scene: N.door.to.scene, enterX: N.door.to.enterX, enterY: N.door.to.enterY }
      var eci2 = Math.floor(lx / TILE2)
      var ecj2 = Math.floor(ly / TILE2)
      if (!bb.enterCell) bb.enterCell = { cx: bb.gx + eci2, cy: bb.gy + ecj2 }
      else { bb.enterCell.cx = bb.gx + eci2; bb.enterCell.cy = bb.gy + ecj2 }
      if (!bb.doorMark) {
        bb.doorMark = scene.add.rectangle(lx, ly, DOOR_HIT, DOOR_HIT, 0x000000, 0).setStrokeStyle(2, 0xffdd66, 1)
        bb.doorFill = scene.add.rectangle(lx, ly, DOOR_HIT - 8, DOOR_HIT - 8, 0xe6c87a, 0.95)
        bb.doorHitMark = scene.add.rectangle(lx, ly, DOOR_HIT, DOOR_HIT, 0, 0).setStrokeStyle(1, 0xffffff, 0.55)
        bb.doorHoleMark = scene.add.rectangle(lx, ly, TILE2, TILE2, 0, 0).setStrokeStyle(2, 0xffffff, 0.35)
        bb.c.add(bb.doorFill)
        bb.c.add(bb.doorMark)
        bb.c.add(bb.doorHitMark)
        bb.c.add(bb.doorHoleMark)
      } else {
        bb.doorMark.x = lx
        bb.doorMark.y = ly
        bb.doorFill.x = lx
        bb.doorFill.y = ly
        bb.doorHitMark.x = lx
        bb.doorHitMark.y = ly
        bb.doorHoleMark.x = lx
        bb.doorHoleMark.y = ly
      }
    } else {
      if (bb.doorMark) {
        try { bb.doorMark.destroy() } catch (e) { /* ignore */ }
        bb.doorMark = null
      }
      if (bb.doorFill) {
        try { bb.doorFill.destroy() } catch (e) { /* ignore */ }
        bb.doorFill = null
      }
      if (bb.doorHitMark) {
        try { bb.doorHitMark.destroy() } catch (e) { /* ignore */ }
        bb.doorHitMark = null
      }
      if (bb.doorHoleMark) {
        try { bb.doorHoleMark.destroy() } catch (e) { /* ignore */ }
        bb.doorHoleMark = null
      }
      bb.doorLocal = null
      bb.enter = null
      bb.enterCell = null
    }
    // 作物层:按 nbt.growth 建/删作物小块
    bb._growStage = -1
    if (bb.nbt && bb.nbt.growth && bb.nbt.growth.crop && CROPS[bb.nbt.growth.crop]) {
      // 迁移/现算:进度兜底 + 阶段镜像
      try {
        ensureGrowthProgress(bb.nbt.growth)
        bb.nbt.growth.stage = growthStage(bb.nbt.growth)
      } catch (e) { /* ignore */ }
      if (!bb.cropMark) {
        bb.cropMark = scene.add.rectangle(TILE2 / 2, TILE2 / 2, TILE2 - 12, TILE2 - 12, 0x427a2f, 1)
        bb.c.add(bb.cropMark)
      }
    } else if (bb.cropMark) {
      try { bb.cropMark.destroy() } catch (e) { /* ignore */ }
      bb.cropMark = null
    }
    this.rebuildOcc()
    if (scene.activeTriggers != null && scene.collectTriggers) scene.activeTriggers = scene.collectTriggers()
    if (scene.saveFull) scene.saveFull()
  }
  // 按模式切换可见性(空气墙 ghost:仅 admin 显边界)
  this.setMode = function (m) {
    var admin = (m === 'admin')
    for (var i = 0; i < self.buildings.length; i++) {
      var b = self.buildings[i]
      if (b.ghost) {
        b.fill.alpha = 0
        b.outline.alpha = admin ? 0.6 : 0
      }
    }
  }
  // (def,gx,gy) 能否就地放下:占用合法 && 不盖玩家
  this.canPlaceHere = function (def, gx, gy) {
    if (!occupiable(def, gx, gy)) return false
    var pr = {
      x0: Math.floor((scene.px - 18) / TILE2),
      y0: Math.floor((scene.py - 18) / TILE2),
      x1: Math.floor((scene.px + 18) / TILE2),
      y1: Math.floor((scene.py + 18) / TILE2),
    }
    var cs = footprintCells(def, gx, gy)
    for (var k = 0; k < cs.length; k++) {
      var x = cs[k][0]
      var y = cs[k][1]
      if (x >= pr.x0 && x <= pr.x1 && y >= pr.y0 && y <= pr.y1) return false
    }
    return true
  }
  // 玩家周围环形搜索最近可放置格(召唤用)
  this.findNearestFree = function (def, maxR) {
    var ccx = Math.floor(scene.px / TILE2)
    var ccy = Math.floor(scene.py / TILE2)
    for (var r = 0; r <= maxR; r++) {
      for (var dy = -r; dy <= r; dy++) {
        for (var dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) + Math.abs(dy) !== r) continue
          var gx = ccx + dx
          var gy = ccy + dy
          if (this.canPlaceHere(def, gx, gy)) return { gx: gx, gy: gy }
        }
      }
    }
    return null
  }
  // 从存档/默认加载,并自动取景对准全部建筑中心
  // 障碍:一点都不自动生成 —— 存档里有什么就有什么;没有就没有(用户要求:不要没事生成东西)
  this.loadFrom = function (j, spawnOver) {
    var saved = !!(j && j.buildings && j.buildings.length)
    var bl = saved ? j.buildings.slice() : o.defaults
    scene._bulkVoid = true   // 批量期间:不逐栋打 ADD,免得障碍多时刷爆日志(末尾有统计)
    for (var i = 0; i < bl.length; i++) {
      var rr = bl[i]
      // 统一交给 makeNBT:优先整包 nbt,缺的用散装字段补(兼容新旧两种存档,位置/门不会丢)
      this.add(rr)
    }
    scene._bulkVoid = false
    this.rebuildOcc()
    // 批量加载统计:A=该场景建筑总数,B=含堆叠/兜底 @(24,12) 的障碍数(≥1 即异常,提示查树堆/脏档)
    {
      var A = self.buildings.length
      var B = 0
      var C = 0
      for (var st = 0; st < self.buildings.length; st++) {
        var sb2 = self.buildings[st]
        if (sb2.gx === 24 && sb2.gy === 12 && (sb2.id === 'tree' || sb2.id === 'rock')) B++
        if (sb2.id === 'tree' || sb2.id === 'rock' || sb2.id === 'airwall') C++
      }
      if (C > 0) logl('LOADSET ' + (scene.active || '?') + ' buildings=' + A + (saved ? ' saved' : ' default') + ' obstacles=' + C + (B > 0 ? ' pile@24,12=' + B : '') + (B > 0 ? ' !!' : ''))
    }
    var minx = 1e9
    var maxx = -1e9
    var miny = 1e9
    var maxy = -1e9
    for (var i2 = 0; i2 < self.buildings.length; i2++) {
      var b2 = self.buildings[i2]
      var xx = b2.c.x
      var yy = b2.c.y
      if (xx < minx) minx = xx
      if (xx + b2.w > maxx) maxx = xx + b2.w
      if (yy < miny) miny = yy
      if (yy + b2.h > maxy) maxy = yy + b2.h
    }
    if (self.buildings.length) {
      var cxx = (minx + maxx) / 2
      var cyy = (miny + maxy) / 2
      if (scene.player) {
        scene.px = cxx
        scene.py = cyy
        scene.player.setPosition(cxx, cyy)
      }
      if (scene.face) scene.face.setPosition(cxx, cyy)
      var cam = scene.cameras.main
      var zz = scene.zoom || 1
      cam.scrollX = Math.max(0, cxx - cam.width / 2)
      cam.scrollY = Math.max(0, cyy - cam.height / 2)
      logl('FRAME ' + Math.round(cxx) + ',' + Math.round(cyy))
    }
    // 若从传送点进入:在指定生成点生成玩家并居中(覆盖存档位置)
    if (spawnOver && typeof spawnOver.x === 'number' && typeof spawnOver.y === 'number' && !isNaN(spawnOver.x)) {
      var sx = Math.max(0, Math.min(MW2 * TILE2, spawnOver.x))
      var sy = Math.max(0, Math.min(MH2 * TILE2, spawnOver.y))
      if (scene.player) {
        scene.px = sx
        scene.py = sy
        scene.player.setPosition(sx, sy)
      }
      if (scene.face) scene.face.setPosition(sx, sy)
      var cam3 = scene.cameras.main
      var zz3 = scene.zoom || 1
      cam3.scrollX = Math.max(0, sx - cam3.width / 2)
      cam3.scrollY = Math.max(0, sy - cam3.height / 2)
      logl('SCENE-IN ' + Math.round(sx) + ',' + Math.round(sy))
    }
    // 若存档带玩家位置,恢复玩家出生点并将其做成取景中心(覆盖默认中心)
    else if (j && j.player && typeof j.player.x === 'number' && typeof j.player.y === 'number' &&
      j.player.x >= 0 && !isNaN(j.player.x) && j.player.y >= 0 && !isNaN(j.player.y)) {
      var qx = Math.max(0, Math.min(MW2 * TILE2, j.player.x))
      var qy = Math.max(0, Math.min(MH2 * TILE2, j.player.y))
      if (scene.player) {
        scene.px = qx
        scene.py = qy
        scene.player.setPosition(qx, qy)
      }
      if (scene.face) scene.face.setPosition(qx, qy)
      var cam2 = scene.cameras.main
      var zz2 = scene.zoom || 1
      cam2.scrollX = Math.max(0, qx - cam2.width / 2)
      cam2.scrollY = Math.max(0, qy - cam2.height / 2)
      logl('PLAYER-RESTORE ' + Math.round(qx) + ',' + Math.round(qy))
    }
    // 首次存档:把默认建筑固化进存档(不再补撒任何障碍)
    if (!saved) {
      try { this.saveQuiet() } catch (e) { /* ignore */ }
      logl('SEED-SAVED buildings=' + self.buildings.length)
    }
  }
  // 序列化:一袋 NBT 定一栋(先把壳的位置/门同步回 nbt,再整包存)
  this.serialize = function () {
    for (var si = 0; si < self.buildings.length; si++) {
      var sb = self.buildings[si]
      var SN = sb.nbt || {}
      SN.pos = { gx: sb.gx, gy: sb.gy }
      if (sb.doorLocal) {
        SN.door = SN.door || {}
        SN.door.local = { x: Math.round(sb.doorLocal.x * 2) / 2, y: Math.round(sb.doorLocal.y * 2) / 2 }
      } else if (SN.door) {
        delete SN.door.local
      }
      if (sb.enter) {
        SN.door = SN.door || {}
        SN.door.to = { scene: sb.enter.scene, enterX: sb.enter.enterX, enterY: sb.enter.enterY }
      } else if (SN.door) {
        delete SN.door.to
      }
    }
    return {
      savedAt: Date.now(),
      player: { x: Math.round(scene.px), y: Math.round(scene.py) },
      buildings: self.buildings.map(function (x) { return { nbt: clonePlain(x.nbt) } }),
    }
  }
  // 低频静默保存(玩家位置节流用):不改变建筑,只更新玩家坐标
  this.saveQuiet = function () {
    try {
      if (scene.saveFull) scene.saveFull()
      else {
        fetch('/farmgame/layout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.serialize()),
        }).catch(function () { /* ignore */ })
      }
    } catch (e) { /* ignore */ }
  }
  // 拖完落格:clamp -> 可放置 && 不盖玩家 -> 提交 -> 重算占用 -> 保存(含玩家位置)
  // 返回 false 表示被拒(盖住玩家),调用方可提示
  this.snapAndSave = function (c) {
    var b = c.__b
    var gx = Math.round(c.x / TILE2)
    var gy = Math.round(c.y / TILE2)
    var hiX = MW2 - b.tw
    var hiY = MH2 - b.th
    gx = Math.max(0, Math.min(hiX, gx))
    gy = Math.max(0, Math.min(hiY, gy))
    // 玩家占据格子(以玩家中心 scene.px/py 向四周 ~18px)
    var pr = {
      x0: Math.floor((scene.px - 18) / TILE2),
      y0: Math.floor((scene.py - 18) / TILE2),
      x1: Math.floor((scene.px + 18) / TILE2),
      y1: Math.floor((scene.py + 18) / TILE2),
    }
    var blocked = false
    if (occupiable(b, gx, gy)) {
      var cs = footprintCells(b, gx, gy)
      for (var k2 = 0; k2 < cs.length; k2++) {
        var cxx = cs[k2][0]
        var cyy = cs[k2][1]
        if (cxx >= pr.x0 && cxx <= pr.x1 && cyy >= pr.y0 && cyy <= pr.y1) {
          blocked = true
          break
        }
      }
      if (!blocked) {
        b.gx = gx
        b.gy = gy
      }
    }
    c.x = b.gx * TILE2
    c.y = b.gy * TILE2
    if (b.enterCell && b.doorLocal) {
      // 建房被拖走后,门格跟着建筑新位置走
      b.enterCell.cx = b.gx + Math.floor(b.doorLocal.x / TILE2)
      b.enterCell.cy = b.gy + Math.floor(b.doorLocal.y / TILE2)
    }
    this.rebuildOcc()
    // 拖完落格:门标判定/触发器也要跟着刷新(否则旧门格留在原地,新位置无判定)
    if (scene.collectTriggers && scene.activeTriggers != null) scene.activeTriggers = scene.collectTriggers()
    if (blocked) return false
    try {
      if (scene.saveFull) scene.saveFull()
      else {
        fetch('/farmgame/layout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.serialize()),
        }).catch(function () { /* ignore */ })
      }
    } catch (e) { /* ignore */ }
    return true
  }
  // 像素 AABB 是否完全可走(玩家碰撞;越界/实体/建筑都挡)
  // 子格孔:被挡的格子若与玩家矩形的交集,被某个 doorHole 完整覆盖 → 允许通过(洞中心=门标,不吸附整格)
  this.rectClear = function (ax, ay, aw, ah) {
    var r = tilesInRect(ax, ay, aw, ah)
    var playerR = { x: ax - aw / 2, y: ay - ah / 2, w: aw, h: ah }
    for (var yy = r.y0; yy <= r.y1; yy++) for (var xx = r.x0; xx <= r.x1; xx++) {
      if (xx < 0 || yy < 0 || xx >= MW2 || yy >= MH2) return false
      if (solid[yy][xx]) return false
      if (occ[yy][xx]) {
        var cellR = { x: xx * TILE2, y: yy * TILE2, w: TILE2, h: TILE2 }
        var inter = rectOverlap(cellR, playerR)
        if (inter) {
          var covered = false
          for (var k = 0; k < self.doorHoles.length; k++) {
            var h = self.doorHoles[k]
            var hs = h.s / 2
            var hR = { x: h.x - hs, y: h.y - hs, w: h.s, h: h.s }
            if (inter.x >= hR.x && inter.x + inter.w <= hR.x + hR.w && inter.y >= hR.y && inter.y + inter.h <= hR.y + hR.h) {
              covered = true
              break
            }
          }
          if (!covered) return false
        }
      }
    }
    return true
  }
}
/* ---------- 4. DragController(引擎式 AABB 抓取-拖动) ---------- */
// 命中策略:从最上层往下找,指针在可移动建筑 AABB 内 -> 命中;否则距最近可移动箱子 <= grab -> 抓取;
// 点在不可拖但可见的障碍上 -> {im:true}(提示"无法移动");admin 模式可拖一切(除隐形空气墙)。
function pickBuilding(buildings, wx, wy, admin) {
  var nb = -1
  var nd = 1e9
  var imm = null
  for (var i = buildings.length - 1; i >= 0; i--) {
    var b = buildings[i]
    if (b.ghost && !admin) continue   // 空气墙:仅 admin 可见
    var dragOK = admin || b.movable !== false
    var c = b.c
    var w = b.w
    var h = b.h
    if (wx >= c.x && wx <= c.x + w && wy >= c.y && wy <= c.y + h) {
      if (dragOK) return { hit: true, b: b, c: c }
      if (!imm) imm = b
      continue
    }
    if (!dragOK) continue
    var cxp = Math.max(c.x, Math.min(c.x + w, wx))
    var cyp = Math.max(c.y, Math.min(c.y + h, wy))
    var dd = (wx - cxp) * (wx - cxp) + (wy - cyp) * (wy - cyp)
    if (dd < nd) {
      nd = dd
      nb = i
    }
  }
  if (imm) return { hit: false, im: true, b: imm, c: imm.c, dist: 0 }
  if (nb < 0) return { hit: false }
  var b2 = buildings[nb]
  var c2 = b2.c
  var cxp2 = Math.max(c2.x, Math.min(c2.x + b2.w, wx))
  var cyp2 = Math.max(c2.y, Math.min(c2.y + b2.h, wy))
  return { hit: false, b: b2, c: c2, dist: Math.sqrt((wx - cxp2) * (wx - cxp2) + (wy - cyp2) * (wy - cyp2)) }
}
// 悬浮提示:返回指针下最上层的可见建筑(空气墙在玩家模式不可见)
function findHover(buildings, wx, wy, admin) {
  for (var i = buildings.length - 1; i >= 0; i--) {
    var b = buildings[i]
    var c = b.c
    if (b.ghost && !admin) continue
    if (wx >= c.x && wx <= c.x + b.w && wy >= c.y && wy <= c.y + b.h) return b
  }
  return null
}
// DragController:左键"拖建筑"的引擎式实现。
//   按下:pick(命中策略)给结果 → 命中/抓取则记录"抓住,follow 指针偏移"。
//   移动:update() 每帧把被抓容器贴到指针(门工具则是门标 0.2 格吸附)。
//   抬起(upHandler)三种去向:① 门工具→保存门位;② 松手在物品栏→收起进背包;③ 否则落格(snapAndSave)。
function DragController(scene) {
  var drag = null
  var door = null
  var down = 0
  var hit = 0
  this.grab = 18   // 抓取宽容(像素,世界单位)
  this.pick = null   // (wx,wy) -> pickBuilding 结果,由场景注入
  this.onDrop = null   // (c) 落格回调,由场景注入
  this.hint = null   // (text) 提示回调
  this.logf = null   // 出现需要的东西时打日志(由场景注入)
  this.dbgBox = null   // DOM 诊断(可选)
  this.onObstacle = null   // 点中固定障碍时回调(场景用于禁止本次镜头平移)
  this.active = function () {
    return !!drag
  }
  this.isDoor = function () {
    return !!door
  }
  this.currentDrag = function () {
    return drag ? drag.c : null
  }
  this.clearDrag = function () {
    drag = null
  }
  this.downHandler = function (p) {
    down++
    // 门工具:管理员把带门建筑上的门标拖到建筑内部任意格(吸附到格心)
    if (scene.tool === 'door') {
      var wx0 = p.worldX
      var wy0 = p.worldY
      var bls = scene.buildingsCtrl ? scene.buildingsCtrl.buildings : []
      for (var i0 = bls.length - 1; i0 >= 0; i0--) {
        var b0 = bls[i0]
        if (b0.enterCell && b0.doorMark && wx0 >= b0.c.x && wx0 <= b0.c.x + b0.w && wy0 >= b0.c.y && wy0 <= b0.c.y + b0.h) {
          door = { b: b0 }
          if (this.hint) this.hint('门工具:拖动 ● 门标 (松手吸附到格)')
          if (this.logf) this.logf('DOOR-PICK ' + b0.id)
          if (this.dbgBox) this.dbgBox.textContent = 'door-edit'
          return
        }
      }
      if (this.hint) this.hint('门工具:点在带门的建筑内部')
      return
    }
    var wx = p.worldX
    var wy = p.worldY
    var r = this.pick ? this.pick(wx, wy) : null
    // 硬闸(不依赖 pick 判定):玩家模式下 movable:false 的建筑一律不允许拖起
    if (r && r.b && scene.mode !== 'admin' && r.b.movable === false) {
      if (this.hint) this.hint('固定障碍 ' + (r.b.name || '') + ' · 无法移动')
      if (this.logf) this.logf('BLOCK-FIXED ' + r.b.name + ' @ ' + Math.round(wx) + ',' + Math.round(wy))
      if (this.dbgBox) this.dbgBox.textContent = 'down:' + down + ' hit:' + hit
      if (this.onObstacle) this.onObstacle()
      return
    }
    if (r && r.hit) {
      hit++
      drag = { c: r.c, ox: r.c.x - wx, oy: r.c.y - wy }
      r.c.setDepth(DEPTHS.DRAG)
      if (this.hint) this.hint('拖动 ' + (r.b.name || '') + '…')
      if (this.logf) this.logf('HIT ' + r.b.name + ' @ ' + Math.round(wx) + ',' + Math.round(wy) + ' box=' + Math.round(r.c.x) + ',' + Math.round(r.c.y))
      if (this.dbgBox) this.dbgBox.textContent = 'down:' + down + ' hit:' + hit
      return
    }
    if (r && r.im) {
      if (this.hint) this.hint('固定障碍 ' + (r.b.name || '') + ' · 无法移动')
      if (this.logf) this.logf('TAP-FIXED ' + r.b.name)
      if (this.dbgBox) this.dbgBox.textContent = 'down:' + down + ' hit:' + hit
      if (this.onObstacle) this.onObstacle()
      return
    }
    if (r && !r.hit && r.b && r.dist != null && r.dist <= this.grab) {
      hit++
      drag = { c: r.c, ox: r.c.x - wx, oy: r.c.y - wy }
      r.c.setDepth(DEPTHS.DRAG)
      if (this.hint) this.hint('抓取 ' + (r.b.name || '') + '…')
      if (this.logf) this.logf('GRAB ' + r.b.name + ' d=' + Math.round(r.dist))
      if (this.dbgBox) this.dbgBox.textContent = 'down:' + down + ' hit:' + hit
      return
    }
    if (this.logf && r && r.b) this.logf('MISS down=' + down + ' ' + (r.dist != null ? ('d=' + Math.round(r.dist)) : '') + ' near=' + Math.round(r.c.x) + ',' + Math.round(r.c.y))
    if (this.dbgBox) this.dbgBox.textContent = 'down:' + down + ' hit:' + hit
  }.bind(this)
  this.upHandler = function (p) {
    // 门工具:松手→门标已落在 0.2 格吸附位,保存并刷新触发
    if (door) {
      var bd = door.b
      door = null
      bd.enterCell.cx = bd.gx + Math.floor(bd.doorLocal.x / TILE)
      bd.enterCell.cy = bd.gy + Math.floor(bd.doorLocal.y / TILE)
      if (scene.buildingsCtrl) scene.buildingsCtrl.rebuildOcc()
      if (scene.saveFull) scene.saveFull()
      if (scene.collectTriggers) scene.activeTriggers = scene.collectTriggers()
      if (this.logf) this.logf('DOOR-MOVE ' + bd.id + ' @' + bd.enterCell.cx + ',' + bd.enterCell.cy)
      if (this.hint) this.hint('门已移: (' + bd.enterCell.cx + ',' + bd.enterCell.cy + ') 踩格可进出')
      if (this.dbgBox) this.dbgBox.textContent = 'door:' + bd.enterCell.cx + ',' + bd.enterCell.cy
      return
    }
    // 普通拖动:先判"已被 mouseup 收进背包"→ 直接结束;再判"松手在物品栏 → 收进背包";否则落格
    if (drag) {
      var c = drag.c
      var bbU = c.__b
      logl('UP-DRAG px=' + Math.round(p.x) + ' py=' + Math.round(p.y) + ' movable=' + (bbU && bbU.movable) + ' drag=' + !!drag)
      // 已被 document 全局 mouseup 收进背包(建筑已不在场景)→ 直接结束,别重复落格
      if (bbU && scene.buildingsCtrl && scene.buildingsCtrl.buildings.indexOf(bbU) < 0) {
        logl('UP-ALREADY-PICKED')
        drag = null
        return
      }
      // 拖进物品栏 → 收起进背包(在落格之前):把"拖动中的建筑"松手在底部栏上
      if (scene.pickUpFromDrag && scene.pickUpFromDrag(p, c)) {
        c.setDepth(DEPTHS.BUILDING)
        drag = null
        return
      }
      c.setDepth(DEPTHS.BUILDING)
      drag = null
      var ok = true
      if (this.onDrop) ok = this.onDrop(c) !== false
      if (this.hint) this.hint(ok ? '' : '不能盖住玩家')
      if (this.logf) this.logf('UP ' + (ok ? 'snap' : 'reject-player'))
    }
  }.bind(this)
  // 每帧:持偏移跟随指针(引擎式);门工具=门标 0.2格吸附拖拽
  this.update = function () {
    if (door) {
      var ap2 = scene.input.activePointer
      var b2 = door.b
      var rawX = ap2.worldX - b2.c.x
      var rawY = ap2.worldY - b2.c.y
      var step = TILE * 0.2
      var half = TILE / 2   // 0.2 格吸附
      var lx = Math.round((rawX - half) / step) * step + half
      var ly = Math.round((rawY - half) / step) * step + half
      lx = lx < half ? half : (lx > b2.w - half ? b2.w - half : lx)
      ly = ly < half ? half : (ly > b2.h - half ? b2.h - half : ly)
      b2.doorLocal = { x: lx, y: ly }
      if (b2.doorMark) {
        b2.doorMark.x = lx
        b2.doorMark.y = ly
      }
      if (b2.doorFill) {
        b2.doorFill.x = lx
        b2.doorFill.y = ly
      }
      if (b2.doorHitMark) {
        b2.doorHitMark.x = lx
        b2.doorHitMark.y = ly
      }
      if (b2.doorHoleMark) {
        b2.doorHoleMark.x = lx
        b2.doorHoleMark.y = ly
      }
      return
    }
    if (drag) {
      var ap = scene.input.activePointer
      drag.c.setPosition(ap.worldX + drag.ox, ap.worldY + drag.oy)
    }
  }
}
/* ---------- 5. 命令系统 CommandSystem(可插拔命令注册表) ---------- */
// 加命令 = 在 CMDS 加一个 {help, run(scene,args)} 即可;/help 自动罗列。
// 约定:run(scene,args) 里 scene=当前场景(能拿到 buildingsCtrl/inv/dragCtrl/saveFull…),args=命令后面的参数数组;
// 反馈用 setHint(scene,'文字');关键操作一定要按需刷新 activeTriggers(带门建筑)/rebuildOcc/saveFull。
// 命令表里已有的:/help /mode /door /spawn /mk /nbt /give /plant /clear /destroy。
var CMDS = {}

// ─────────── /help ─────────────────────────────────────────────
CMDS.help = {
  help: '/help — 显示全部命令与建筑/物品ID表',
  run: function (s, args) {
    var cm = Object.keys(CMDS).map(function (k) { return CMDS[k].help; }).join('\n')
    var ids = Object.keys(DEFS).join(', ')
    var its = Object.keys(ITEMS).join(', ')
    var crops = Object.keys(CROPS).join(', ')
    setHint(s, '【命令】\n' + cm + '\n\n【建筑ID】\n' + ids + '\n【物品】\n' + its + '\n【作物】\n' + crops)
  },
}

// ─────────── /mode ─────────────────────────────────────────────
// 切管理员(可拖一切/看空气墙)/玩家模式
CMDS.mode = {
  help: '/mode <admin|player> — 切换管理员/玩家模式',
  run: function (s, args) {
    var m = (args && args[0] && args[0].toLowerCase()) || ''
    if (m === 'admin' || m === 'player') {
      s.mode = m
      s.buildingsCtrl.setMode(m)
      setHint(s, '模式: ' + m + ' · ' + (m === 'admin' ? '可移动所有建筑、空气墙显边界' : '只能移动可移动建筑'))
      if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('MODE ' + m)
      return
    }
    setHint(s, '用法: /mode admin|player')
  },
}

// ─────────── /door ─────────────────────────────────────────────
// 管理员进出"编辑门"工具:在带门建筑内拖门标(0.2 格吸附)
CMDS.door = {
  help: '/door — 管理员:进入/退出"编辑门"工具(在带门建筑内拖门标,0.2格吸附)',
  run: function (s, args) {
    if (s.mode !== 'admin') {
      setHint(s, '需要 /mode admin 才能编辑门')
      return
    }
    s.tool = (s.tool === 'door' ? 'move' : 'door')
    setHint(s, '工具: ' + (s.tool === 'door' ? '✚ 编辑门 — 在带门建筑内部拖那个门标(0.2格吸附)' : '移动建筑（默认）'))
    if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('TOOL ' + s.tool)
  },
}

// ─────────── /spawn ────────────────────────────────────────────
// 在玩家附近召唤一栋"已知模板"建筑(缺项走 DEFS 默认)
CMDS.spawn = {
  help: '/spawn <建筑ID> — 在玩家附近召唤一栋建筑',
  run: function (s, args) {
    var id = (args && args[0]) || ''
    if (!DEFS[id]) {
      setHint(s, '未知建筑ID。可用: ' + Object.keys(DEFS).join(', '))
      return
    }
    var def = mergeDef(id)
    var cell = s.buildingsCtrl.findNearestFree(def, 6)
    if (!cell) {
      setHint(s, '附近没有空地可放 ' + def.name)
      return
    }
    var placed = Object.assign({}, def, cell)
    s.buildingsCtrl.add(placed)
    s.buildingsCtrl.rebuildOcc()
    s.buildingsCtrl.saveQuiet()
    // 带门建筑生成后必须重建触发快照(同 /mk)
    if (s.activeTriggers != null && s.collectTriggers) s.activeTriggers = s.collectTriggers()
    setHint(s, '召唤 ' + def.name + ' 于格 ' + cell.gx + ',' + cell.gy + ' (' + id + ')')
    if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('SPAWN ' + id + ' @' + cell.gx + ',' + cell.gy)
  },
}

// ─────────── /mk ───────────────────────────────────────────────
// 用一包 NBT 直接生成建筑:支持 {…} 整包,或 <类型> key=val… 覆盖
CMDS.mk = {
  help: '/mk {…} 或 /mk <类型> [key=val…] — 用一包 NBT 直接生成建筑(缺项走默认)',
  run: function (s, args) {
    var joined = String(args.join(' ')).trim()
    var nbt = null
    if (joined.charAt(0) === '{') {
      // 整包 NBT 文本(MC 风格),解析失败直接提示
      nbt = parseRawNBT(joined)
      if (!nbt) {
        setHint(s, '/mk {…} 解析失败 — 检查引号/逗号/括号')
        return
      }
    } else {
      // 模板名 + key=val 覆盖
      var first = (args && args[0]) || ''
      if (!DEFS[first]) {
        setHint(s, '未知模板: ' + first + '。可用: ' + Object.keys(DEFS).join(', ') + ' 或直接 /mk {…}')
        return
      }
      nbt = { type: first }
      for (var i = 1; i < args.length; i++) {
        var seg = args[i].split('=')
        if (seg.length < 2) continue
        var v0 = seg.slice(1).join('=')
        var num = (v0.length && v0.charAt(0) === '0' && v0.charAt(1) === 'x') ? Number(v0) : parseFloat(v0)
        assignPath(nbt, seg[0].trim(), (String(num) === v0) ? num : v0)
      }
    }
    // 落点:写了 pos 用 pos;否则偏上(北)找身边空格
    var cell = null
    if (nbt.pos && typeof nbt.pos.gx === 'number' && typeof nbt.pos.gy === 'number') {
      cell = { gx: nbt.pos.gx, gy: nbt.pos.gy }
    } else {
      var fdef = { tw: (nbt.size && nbt.size.tw) || 1, th: (nbt.size && nbt.size.th) || 1 }
      cell = findFreeNear(s, fdef, Math.floor(s.px / TILE), Math.floor(s.py / TILE) - 2, 8)   // 偏上一两个格
      if (!cell) cell = s.buildingsCtrl.findNearestFree(fdef, 8)
    }
    if (!cell) {
      setHint(s, '附近没有空地可放')
      return
    }
    var b = s.buildingsCtrl.add({ nbt: nbt, gx: cell.gx, gy: cell.gy })
    s.buildingsCtrl.rebuildOcc()
    if (s.saveFull) s.saveFull()
    // 带门建筑生成后必须重建触发快照,否则门格没有任何判定(踩了不切场景)
    if (s.activeTriggers != null && s.collectTriggers) s.activeTriggers = s.collectTriggers()
    setHint(s, '生成 uid=' + (b.nbt && b.nbt.uid) + ' type=' + ((b.nbt && b.nbt.type) || 'custom') + ' @' + b.gx + ',' + b.gy + ' · 缺项走默认')
    if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('MK ' + JSON.stringify(b.nbt))
  },
}

// ─────────── /nbt ──────────────────────────────────────────────
// 读/写任意建筑的 NBT:@p 最近 / uid / 类型;单键写、点路径、set {…} 批量
CMDS.nbt = {
  help: '/nbt [list|<uid>|@p] [键 值|set {…}] — 查看/写 NBT;@p=最近;set 一次写多个键',
  run: function (s, args) {
    var t0 = args && args[0]
    var id = String(t0 == null ? '' : t0).trim()
    var rest = args.slice(1)
    // 子命令 list:列出全部 uid / 类型 / 坐标
    if (id === 'list') {
      var out = []
      for (var li = 0; li < s.buildingsCtrl.buildings.length; li++) {
        var lb = s.buildingsCtrl.buildings[li]
        out.push((lb.nbt && lb.nbt.uid || lb.id) + ' ' + lb.id + ' @' + lb.gx + ',' + lb.gy)
      }
      setHint(s, '建筑(uid 类型 坐标):\n' + (out.join('\n') || '无'))
      return
    }
    var target = resolveTarget(s, id)   // @p / uid / 类型 / 空=最近
    if (!target) {
      setHint(s, '找不到目标: ' + (id || '@p'))
      return
    }
    target.nbt = target.nbt || {}
    if (!target.nbt.uid) target.nbt.uid = 'b' + (CUID++)
    var key = rest && rest[0]
    // set {…}:一次写多个键(uid/type 受保护)
    if (key === 'set') {
      var raw = String(rest.slice(1).join(' ')).trim()
      var obj = parseRawNBT(raw)
      if (!obj) {
        setHint(s, 'set 需要 {…} 格式(引号/逗号)。如 /nbt @p set {name:"小屋", color:0x8f5aee}')
        return
      }
      var changed = []
      for (var k2 in obj) {
        if (k2 === 'uid' || k2 === 'type') continue
        target.nbt[k2] = obj[k2]
        changed.push(k2)
      }
      if (s.buildingsCtrl && s.buildingsCtrl.rematerialize) s.buildingsCtrl.rematerialize(target)
      setHint(s, '[' + target.nbt.uid + '] nbt 更新: ' + changed.join(', ') + ' · 已生效+存档')
      if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('NBT-SET ' + target.nbt.uid + ' ' + JSON.stringify(obj))
      return
    }
    // 写单个键(支持点路径 size.tw = 嵌套写)
    if (key && key !== '') {
      if (key === 'uid' || key === 'type') {
        setHint(s, key + ' 受保护(ID/类型别覆盖)')
        return
      }
      var val = rest.slice(1).join(' ') || ''
      var num = (val.charAt(0) === '0' && val.charAt(1) === 'x') ? Number(val) : parseFloat(val)
      var outv = (String(num) === val) ? num : val
      // 点路径(size.tw 4 = 嵌套写),否则会写出一个字面键 'size.tw'
      if (key.indexOf('.') > 0) assignPath(target.nbt, key, outv)
      else target.nbt[key] = outv
      if (s.buildingsCtrl && s.buildingsCtrl.rematerialize) s.buildingsCtrl.rematerialize(target)
      setHint(s, '写入 [' + target.nbt.uid + '] nbt.' + key + ' = ' + JSON.stringify(outv) + ' · 已生效+存档')
      if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('NBT-SET ' + target.nbt.uid + ' ' + key + '=' + outv)
      return
    }
    // 无参数:查看整包 NBT
    setHint(s, 'NBT [' + target.nbt.uid + '/' + target.id + ' @' + target.gx + ',' + target.gy + ']: ' + JSON.stringify(target.nbt))
    if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('NBT ' + target.nbt.uid + ' ' + JSON.stringify(target.nbt))
  },
}

// ─────────── /give ─────────────────────────────────────────────
CMDS.give = {
  help: '/give <物品ID> [数量] — 往物品栏添加物品',
  run: function (s, args) {
    var id = (args && args[0]) || ''
    var n = parseInt((args && args[1]) || '1', 10) || 1
    if (!ITEMS[id]) {
      setHint(s, '未知物品: ' + id + '。可用: ' + Object.keys(ITEMS).join(', '))
      return
    }
    if (!s.inv) {
      setHint(s, '物品栏未就绪')
      return
    }
    s.inv.add(id, n)
    setHint(s, '获得 ' + ITEMS[id].icon + ' ' + ITEMS[id].name + ' ×' + n + ' (现有 ' + s.inv.count(id) + ')')
    if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('GIVE ' + id + ' +' + n)
  },
}

// ─────────── /plant ────────────────────────────────────────────
// 给最近一块"已耕的田"播种(只认 field;作物 5 阶段·progress 生长)
CMDS.plant = {
  help: '/plant <作物ID> — 给最近一块已耕的田播种(田=id:field,作物 5 阶段·progress 生长)',
  run: function (s, args) {
    var c = String((args && args[0]) || '').trim() || 'wheat'
    if (!CROPS[c]) {
      setHint(s, '未知作物: ' + c + '。可用: ' + Object.keys(CROPS).join(', '))
      return
    }
    // 只认"田"(id=field);没有田直接提示,绝不让树/房子被播种
    var target = null, best = null, bd = 1e9, bc = s.buildingsCtrl.buildings
    for (var j = 0; j < bc.length; j++) {
      var b2 = bc[j]
      var d2 = (b2.c.x - s.px) * (b2.c.x - s.px) + (b2.c.y - s.py) * (b2.c.y - s.py)
      if (b2.id === 'field' && d2 < bd) {
        bd = d2
        best = b2
      }
    }
    target = best
    if (!target) {
      setHint(s, '附近没有田(已耕地) — 先 /mk field 开一块田再种')
      return
    }
    target.nbt.till = target.nbt.till || {}
    target.nbt.till.tilled = true
    target.nbt.growth = { crop: c, progress: 0, watered: false, stage: 0 }
    if (s.buildingsCtrl && s.buildingsCtrl.rematerialize) s.buildingsCtrl.rematerialize(target)
    if (s.saveFull) s.saveFull()   // 播种也立刻落盘:种完关窗不丢
    setHint(s, '种下 ' + CROPS[c].name + ' @' + (target.nbt.uid || '') + ' · 5 阶段 progress 生长(熟后右键收获)')
    if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('PLANT ' + c + ' ' + target.nbt.uid)
  },
}

// ─────────── /clear ────────────────────────────────────────────
// 清背包:默认清"当前选中格子";all 清空;或指定物品
CMDS.clear = {
  help: '/clear [all|<物品ID> [数量]] — 默认清"当前选中格子";all 清空栏;或清单个物品',
  run: function (s, args) {
    if (!s.inv) {
      setHint(s, '物品栏未就绪')
      return
    }
    if (s.ghostHide) s.ghostHide()
    var a0 = String((args && args[0]) || '').trim()
    // all:清空快速栏 + 背包
    if (a0 === 'all') {
      s.inv.items = new Array(10)
      s.inv.box = new Array(20)
      if (s.inv.lastSel) s.inv.lastSel = 0
      if (s.inv.renderBox) s.inv.renderBox()
      s.inv.render()
      if (s.saveFull) s.saveFull()
      setHint(s, '物品栏与背包已清空')
      if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('CLEAR all')
      return
    }
    // 指定物品 id[: 清它(可带数量)
    if (a0) {
      var n = (args && args[1] && parseInt(args[1], 10)) || 0
      if (n > 0) s.inv.remove(a0, n)
      else s.inv.remove(a0, s.inv.count(a0))
      if (s.saveFull) s.saveFull()
      setHint(s, '移除 ' + (ITEMS[a0] ? ITEMS[a0].icon + ' ' : '') + a0 + (n > 0 ? (' ×' + n) : ' (全部)'))
      if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('CLEAR ' + a0 + ' x' + (n > 0 ? n : s.inv.count(a0)))
      return
    }
    // 默认:清理"当前选中格子"的物品(选中槽为空则提示无事可清)
    var it = null, idx = -1
    if (s.inv.items.length && s.inv.lastSel != null) {
      idx = Math.min(s.inv.lastSel, 9)
      it = s.inv.items[idx]
    }
    if (!it) {
      setHint(s, '没有可清理的物品(物品栏空)')
      return
    }
    var nm = it.icon + ' ' + it.name + ' ×' + it.count
    var uid2 = it.id
    s.inv.items[idx] = undefined   // 固定格:清掉这一格(其它格不动)
    if (s.inv.bpkOpen && s.inv.renderBox) s.inv.renderBox()
    s.inv.render()
    if (s.saveFull) s.saveFull()
    setHint(s, '清理选中: ' + nm)
    if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('CLEAR-SEL ' + uid2)
  },
}

// ─────────── /destroy ──────────────────────────────────────────
// 删建筑:/destroy 删离玩家最近; /destroy all 全清(含固定障碍)
CMDS.destroy = {
  help: '/destroy [all] — 删除离玩家最近的一栋;/destroy all 全清(含固定障碍)',
  run: function (s, args) {
    var all = String((args && args[0]) || '').toLowerCase() === 'all'
    // all:全清(含固定障碍)
    if (all) {
      var before = 0
      for (var i = s.buildingsCtrl.buildings.length - 1; i >= 0; i--) {
        s.buildingsCtrl.buildings[i].c.destroy()
        s.buildingsCtrl.buildings.splice(i, 1)
        before++
      }
      s.buildingsCtrl.rebuildOcc()
      s.buildingsCtrl.saveQuiet()
      // 删除后刷新触发快照:否则旧门判定残留,玩家会在空气里被传送
      if (s.activeTriggers != null && s.collectTriggers) s.activeTriggers = s.collectTriggers()
      setHint(s, '全清 ' + before + ' 栋建筑(含固定障碍)')
      if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('DESTROY all x' + before)
      return
    }
    // 默认:删离玩家最近的一栋(movable 优先,实在没有再看最近)
    var bc = s.buildingsCtrl.buildings
    var best = null
    var bd = 1e9
    for (var j = 0; j < bc.length; j++) {
      var b2 = bc[j]
      var d2 = (b2.c.x - s.px) * (b2.c.x - s.px) + (b2.c.y - s.py) * (b2.c.y - s.py)
      if (d2 < bd) {
        bd = d2
        best = b2
      }
    }
    if (!best) {
      setHint(s, '没有建筑可删除')
      return
    }
    var uid = best.nbt && best.nbt.uid || best.id
    best.c.destroy()
    bc.splice(bc.indexOf(best), 1)
    s.buildingsCtrl.rebuildOcc()
    s.buildingsCtrl.saveQuiet()
    // 删除后刷新触发快照(同 all 分支):删门的房子别留着幽灵门的判定
    if (s.activeTriggers != null && s.collectTriggers) s.activeTriggers = s.collectTriggers()
    setHint(s, '删除最近建筑 ' + uid + ' (' + best.id + ' @' + bd + ')')
    if (s.dragCtrl && s.dragCtrl.logf) s.dragCtrl.logf('DESTROY ' + uid)
  },
}

// ─────────── 执行一条 / 命令 ──────────────────────────────────
function execCommand(s, raw) {
  var tx = String(raw || '').trim().replace(/^\//, '')
  if (!tx) {
    setHint(s, '输入 /help 查看命令')
    return
  }
  var parts = tx.split(/\s+/)
  var name = (parts[0] || '').toLowerCase()
  var args = parts.slice(1)
  if (CMDS[name]) {
    try { CMDS[name].run(s, args) }
    catch (e) { setHint(s, '命令出错: ' + (e && e.message || e)) }
  } else {
    setHint(s, '未知命令 /' + name + ' —— 输入 /help')
  }
}

// ─────────── 命令反馈:写到 DOM #hint(自动消失)───────────────
// 反馈条在左下角;#hint 具备"默认文案恢复"data-def,超时后恢复原提示
function setHint(s, t) {
  var h = document.getElementById('hint')
  if (h) {
    if (!h.hasAttribute('data-def')) h.setAttribute('data-def', h.textContent)
    h.textContent = String(t || '')
    h.style.opacity = 1
    clearTimeout(h._t)
    h._t = setTimeout(function () {
      h.style.opacity = 0
      var d = h.getAttribute('data-def')
      if (d) h.textContent = d
    }, 4200)
  } else if (s && s.hintT) {
    s.hintT.setText(t)
  }
}
/* ---------- 5. CameraController ---------- */
function CameraController(scene, o){
  this.zoom=1;
  this.zoomTarget=1; this.zoomAnchor=null; this.zoomAnimRate=0.18;  // 平滑缩放:目标 + 锚点 + 阻尼
  // 最小缩放 = 地图刚好铺满屏幕(横/竖取大),保证任何缩放下都看不到地图外
  this.minZoom=function(){
    var cam=scene.cameras.main;
    return Math.max(cam.width/o.worldW, cam.height/o.worldH);
  };
  // 屏幕坐标( sx, sy )为鼠标真实位置(由 create 从 wheel 的 DOM 事件算好)
  this.setZoomAtPointer=function(sx, sy, dy){
    var cam=scene.cameras.main, z=isFinite(this.zoom)?this.zoom:1;
    if(!isFinite(sx)) sx=0; if(!isFinite(sy)) sy=0;
    // Phaser 相机缩放锚定视口中心(preRender: worldView 居中于 scroll+宽/2, origin=0.5)
    // 屏幕↔世界必须带 cam.width/2(纵向 cam.height/2)修正项,否则滚轮钉不住鼠标点
    var hw=cam.width/2, hh=cam.height/2;
    // 这一帧只"设目标缩放",并记下鼠标下的世界锚点;实际变化由 update() 缓动逼近 → 平滑缩放
    var raw=z*(dy>0?0.86:1.14);
    var nz=Phaser.Math.Clamp(raw,0.4,MAX_ZOOM);
    var mz=this.minZoom();
    if(nz<mz) nz=mz;                       // 放大有上限、缩小不可出地图
    if(nz>MAX_ZOOM) nz=MAX_ZOOM;
    if(!isFinite(nz)){ nz=z; }             // 防御:非法缩放不用
    this.zoomTarget=nz;
    this.zoomAnchor={
      wx: cam.scrollX + hw + (sx - cam.x - hw)/z,
      wy: cam.scrollY + hh + (sy - cam.y - hh)/z,
      sx: sx, sy: sy
    };
  };
  // 每帧:先强制最小缩放(覆盖窗口 resize 后 minZoom 变大),再做边界 clamp
  this.update=function(moving, panning, px, py, pointer){
    var cam=scene.cameras.main, z=this.zoom, mz=this.minZoom();
    if(z<mz){ z=this.zoom=mz; cam.setZoom(mz); }
    // 平滑缩放:每帧向目标缩放缓动,期间持续钉住"滚轮瞬间的鼠标世界锚点"
    if(this.zoomAnchor && Math.abs(this.zoomTarget - z) > 0.001){
      var nz = z + (this.zoomTarget - z) * this.zoomAnimRate;
      if(Math.abs(this.zoomTarget - nz) < 0.001) nz = this.zoomTarget;
      this.zoom = nz; cam.setZoom(nz); z = nz;
      var hw=cam.width/2, hh=cam.height/2, an=this.zoomAnchor;
      cam.scrollX = Phaser.Math.Clamp(an.wx - hw - (an.sx - cam.x - hw)/nz, 0, Math.max(o.worldW-cam.width/nz,0));
      cam.scrollY = Phaser.Math.Clamp(an.wy - hh - (an.sy - cam.y - hh)/nz, 0, Math.max(o.worldH-cam.height/nz,0));
      if(nz === this.zoomTarget) this.zoomAnchor = null;
    }
    scene.zoom = this.zoom;               // 同步给场景(轮播/生成等读 scene.zoom)
    // clamp 上限安全化:地图比窗口小时上限为 0(整图可见,不露地图外)
    var mx=Math.max(o.worldW-cam.width/z,0), my=Math.max(o.worldH-cam.height/z,0);
    if(!this.dragOn && panning){ cam.scrollX-=pointer.movementX/z; cam.scrollY-=pointer.movementY/z; }
    else if(!this.dragOn && moving){ this.easeTo(px, py, 0.25); }  // 移动时快档过渡回中(不再瞬间硬跳)
    cam.scrollX=Phaser.Math.Clamp(cam.scrollX,0,mx);
    cam.scrollY=Phaser.Math.Clamp(cam.scrollY,0,my);
  };
  // 空闲缓回:镜头慢慢把角色带回屏幕正中(0.12 阻尼,贴近 0.5px 即吸附到位;边界压制不露地图外)
  this.easeTo=function(px,py,rate){
    var cam=scene.cameras.main, z=this.zoom;
    var mx=Math.max(o.worldW-cam.width/z,0), my=Math.max(o.worldH-cam.height/z,0);
    var tx=Phaser.Math.Clamp(px-cam.width/2,0,mx), ty=Phaser.Math.Clamp(py-cam.height/2,0,my);
    var r=(typeof rate==='number')?rate:0.12;
    cam.scrollX=(Math.abs(tx-cam.scrollX)<0.5)?tx:(cam.scrollX+(tx-cam.scrollX)*r);
    cam.scrollY=(Math.abs(ty-cam.scrollY)<0.5)?ty:(cam.scrollY+(ty-cam.scrollY)*r);
  };
}

/* ---------- 6. World 地形构建(数据 + 绘制 + 固定障碍列表) ---------- */
// 障碍物(树/岩石)= 建筑( movable:false ):占用表/碰撞/渲染全走建筑体系,玩家与建筑都不能踩/叠。
// 避开默认建筑区(gx17..27, gy11..21)与水面,以免把默认建筑或玩家挤走。
function buildWorld(scene){
  var map=[],solid=[], y,x, i;
  for(y=0;y<MH;y++){ map[y]=new Array(MW); solid[y]=new Array(MW); for(x=0;x<MW;x++){ map[y][x]=G1; solid[y][x]=false; } }
  for(i=0;i<600;i++){ var xx=(i*7)%MW, yy=(i*13)%MH; map[yy][xx]=((i%3)===0?G2:((i&7)===0?GD:G1)); }
  for(y=20;y<27;y++)for(x=5;x<13;x++){ map[y][x]=(((y+x)%3)?0x6aa9f0:WATER); solid[y][x]=true; }
  // 不自动生成树/石头(用户要求:不要没事生成东西);要装饰自己 /mk tree|rock 摆
  var obstacles=[];
  for(x=0;x<MW;x++) if(!solid[12][x]) map[12][x]=PATHC;
  // 绘制地形(树/石头由建筑层画,这里只画地底)
  var tg=scene.add.graphics(); for(y=0;y<MH;y++)for(x=0;x<MW;x++){ tg.fillStyle(map[y][x],1); tg.fillRect(x*TILE,y*TILE,TILE,TILE); }
  scene.terrainG=tg;               // 记住地形画布,换场景时销毁重建
  return { map:map, solid:solid, obstacles:obstacles };
}

/* ---------- 6b. 民居室内场景(buildHouseWorld) ---------- */
// 室内:整图界 48x36,可走区域 = 木地板房间框;墙=固体边框;墙上的门格=出口(踩回农场)。
// 房间外全部铺"虚空"固体,玩家走不出去;地形靠 map 纯色 + solid 表,建筑体系复用。
function buildHouseWorld(scene){
  var R=HOUSE_ROOM, map=[],solid=[],y,x;
  for(y=0;y<MH;y++){ map[y]=new Array(MW); solid[y]=new Array(MW);
    for(x=0;x<MW;x++){ map[y][x]=VOID; solid[y][x]=true; } }
  // 房间地板(带一点地板纹理)
  for(y=R.ry0;y<=R.ry1;y++)for(x=R.rx0;x<=R.rx1;x++){ solid[y][x]=false; map[y][x]=(((x+y)%3===0)?FLOOR:0x9f7047); }
  // 墙(房间边框,含门格挖开的那一格外全部固体)
  function inWall(x,y){ return x===R.rx0||x===R.rx1||y===R.ry0||y===R.ry1; }
  for(y=R.ry0;y<=R.ry1;y++)for(x=R.rx0;x<=R.rx1;x++){
    if(inWall(x,y) && !(x===R.doorX&&y===R.doorY)){ solid[y][x]=true; map[y][x]=WALL; }
    else if(x===R.doorX&&y===R.doorY){ solid[y][x]=false; map[y][x]=0xa05a2c; }
  }
  // 绘制室内地形
  var tg=scene.add.graphics();
  for(y=0;y<MH;y++)for(x=0;x<MW;x++){ tg.fillStyle(map[y][x],1); tg.fillRect(x*TILE,y*TILE,TILE,TILE); }
  scene.terrainG=tg;
  return { map:map, solid:solid, obstacles:[] };
}

// storage.js —— 存档存取适配器(双通道):
//   在 http(s)(DSH 宿主)下:读/写仍是 /farmgame/layout(与旧版完全一致);
//   在 file: 协议(独立版,双击打开)下:改用 localStorage,无服务器也能存档/读档。
//   main.js 的 saveFull / 加载只调 storeSave / storeLoad,行为差异全收敛在这里。
function storeSave(data){
  try{
    if (location.protocol === 'file:') {
      localStorage.setItem('farm.layout', JSON.stringify(data))
      return
    }
    fetch('/farmgame/layout', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }).catch(function(){})
  }catch(e){ /* 忽略 */ }
}

function storeLoad(){
  try{
    if (location.protocol === 'file:') {
      const raw = localStorage.getItem('farm.layout')
      if (raw == null || raw === '') return Promise.resolve(null)
      return Promise.resolve(JSON.parse(raw))
    }
    return fetch('/farmgame/layout', { cache:'no-store' }).then(function(r){ return r.json() })
  }catch(e){ return Promise.resolve(null) }
}
/* ---------- 7. Phaser 场景接线 ---------- */
// init():Phaser 在 create 之前调一次,只做"字段清零/默认值"。
function init() {
  this.map = []
  this.solid = []
  this.px = 0
  this.py = 0
  this.zoom = 1
  this.speed = 230
  this.keys = null
  this.plAcc = 0
  this.plLastX = null
  this.plLastY = null
  this.mode = 'player'
  this.cmdFocus = false
  this.hoverName = ''
  this.panLock = false
  this.panStamp = 0
  this.zoomStamp = 0
  this.tool = 'move'
  this.hintMoved = false
  this.eWas = false
  this.cmdHist = []
  this.cmdIdx = -1
  this.cmdDraft = ''
}

function create() {
  // create():一页打开只跑一次的初始化。顺序:建地形 → 玩家 → 拖拽/相机 → 输入 → 命令栏 → 背包 → 场景系统 → 异步读存档。
  logl('CREATE start')
  var world = buildWorld(this)
  this.map = world.map
  this.solid = world.solid
  this.worldW = MAPW
  this.worldH = MAPH
  this.cameras.main.setBounds(0, 0, MAPW, MAPH)

  // 建筑控制器(障碍种子由 loadFrom 依存档合并撒入,管理员摆的障碍位置可持久化)
  this.buildingsCtrl = new BuildingController(this, {
    TILE: TILE,
    MW: MW,
    MH: MH,
    solid: this.solid,
    defaults: DEFAULTS,
    obstacles: world.obstacles,
  })

  // 玩家 -------------------------------------------------------------------
  // 玩家只是一个 34×34 红方块(player)+ 头顶白点(face)—— 都是"壳",真正的位置写在 this.px/this.py。
  this.player = this.add.rectangle(0, 0, 34, 34, 0xd94f5a).setStrokeStyle(3, 0xffffff, 1)
  this.face = this.add.circle(0, 0, 6, 0xffffff)
  // 层级:玩家要永远盖在(重画过的)地形/建筑之上,否则不可见
  this.player.setDepth(DEPTHS.PLAYER)
  this.face.setDepth(DEPTHS.FACE)
  // spawnP(gx,gy):把玩家放到"第几格"并让镜头居中 —— 格→像素换算:玩家中心 = 格号×40 + 20。
  var spawnP = function (gx, gy) {
    this.px = gx * TILE + TILE / 2
    this.py = gy * TILE + TILE / 2   // px/py 是玩家中心像素(全局号,存档也用这两个)
    this.player.setPosition(this.px, this.py)
    this.face.setPosition(this.px, this.py)   // 把两个壳图形挪到新位置
    // 相机也跟到玩家中心,并 clamp 不出地图(可视范围要看缩放:宽-窗口宽/zoom 才是能滚的范围)
    var cam = this.cameras.main
    var zz = this.zoom || 1
    cam.scrollX = Phaser.Math.Clamp(this.px - cam.width / 2, 0, Math.max(this.worldW - cam.width / zz, 0))
    cam.scrollY = Phaser.Math.Clamp(this.py - cam.height / 2, 0, Math.max(this.worldH - cam.height / zz, 0))
  }.bind(this)
  spawnP(22, 18)   // 开局:玩家放在 (22,18) 格附近

  // 拖动控制器:把"怎么命中/怎么落格/怎么提示"注入给 DragController(DragController 已有 scene 闭包)
  this.dragCtrl = new DragController(this)
  this.dragCtrl.pick = function (wx, wy) {
    return pickBuilding(this.buildingsCtrl.buildings, wx, wy, this.mode)
  }.bind(this)   // 命中策略:最上层可拖建筑 / 最近抓取
  this.dragCtrl.onDrop = function (c) {
    return this.buildingsCtrl.snapAndSave(c)
  }.bind(this)   // 松手落格:吸附格子+占位校验+保存
  this.dragCtrl.hint = function (t) {
    this.hintT.setText(t)
  }.bind(this)   // 控制器提示 → 顶部悬浮条
  this.dragCtrl.logf = function (m) {
    logl(m)
  }.bind(this)   // 控制器日志 → 落盘日志
  this.dragCtrl.dbgBox = document.getElementById('dbg')   // 右下角 #dbg 调试盒(可选)

  // 相机控制器(缩放锚定鼠标光标;初始 zoom=1)
  this.camCtrl = new CameraController(this, { worldW: MAPW, worldH: MAPH })
  this.camCtrl.zoom = this.zoom

  // 输入 ------------------------------------------------------------------
  // keys:注册按键映射,后面 update() 每帧读 keys.xxx.isDown 判断是否按住。
  this.keys = this.input.keyboard.addKeys({
    w: 'W', a: 'A', s: 'S', d: 'D', e: 'E',
    up: 'UP', left: 'LEFT', down: 'DOWN', right: 'RIGHT',
  })
  this.input.on('wheel', function (p, e, dx, dy, dz) {
    // Phaser 的 wheel 回调只传 (pointer, 悬停对象, deltaX, deltaY, deltaZ),没有 DOM 事件;
    // 坐标用 Phaser 指针(p.x/p.y,滚轮前已从 DOM 事件更新)即精确。
    // 刚缩放过 → 记录 zoomStamp:idle 回中让位 1.5s,别抢镜头。
    this.zoomStamp = Date.now()
    try {
      this.camCtrl.setZoomAtPointer(p.x, p.y, dy)   // dy>0=缩小、<0=放大,自动 clamp 上下界
      logl('ZOOM target ' + this.camCtrl.zoomTarget.toFixed(2) + ' src=ptr mouse=' + Math.round(p.x) + ',' + Math.round(p.y))
    } catch (err) {
      logl('ZOOMERR ' + String(err))
    }
  }, this)
  // hintT:左上角悬浮提示(建筑名/交互提示);scrollFactor 0 = 固定屏幕、不随世界滚动。
  this.hintT = this.add.text(8, 8, '', {
    font: '12px "Segoe UI"',
    fill: '#fff',
    backgroundColor: 'rgba(0,0,0,.35)',
  }).setScrollFactor(0).setDepth(DEPTHS.HINT)
  var bc = this.buildingsCtrl
  var dc = this.dragCtrl
  var cc = this.camCtrl
  // 点到固定障碍(tree/rock)时禁止这一次镜头平移 —— 否则"左键点障碍=平移"会和提示打架
  this.dragCtrl.onObstacle = function () {
    this.panLock = true
  }.bind(this)
  // 指针按下:先挡"命令栏/背包开",然后按按钮分流:
  this.input.on('pointerdown', function (p) {
    if (this.cmdFocus || (this.inv && this.inv.bpkOpen)) return
    if (p.button === 2) {
      this.interactAt(p.worldX, p.worldY)
      return
    }   // 右键=互动键(收获作物)
    if (p.button === 1) {
      this.pickUpAt(p.worldX, p.worldY)
      return
    }   // 中键=收捡建筑进背包
    if (this.ghostBox && this.ghostPos) {
      this.ghostUpdate(p.worldX, p.worldY)
      if (this.ghostPos.ok) {
        this.placeAt()
        return
      }
    }   // 幽灵在合法位:左键放置
    dc.downHandler(p)   // 其余左键:交给拖建筑控制器(p.worldX/Y=世界像素)
  }, this)
  // 指针抬起:清平移锁;只放行左键触发落格(中/右键在 pointerdown 已被自己处理)
  this.input.on('pointerup', function (p) {
    this.panLock = false
    if (!this.cmdFocus && !(this.inv && this.inv.bpkOpen) && p.button === 0) dc.upHandler(p)
  }, this)
  // 移动:悬停提示 + 驱动幽灵预览(BUILD 物品选中时)
  this.input.on('pointermove', function (p) {
    if (this.cmdFocus || (this.inv && this.inv.bpkOpen) || dc.active()) return   // 命令栏/背包/拖拽中不悬停
    var b = findHover(this.buildingsCtrl.buildings, p.worldX, p.worldY, this.mode)   // 找指针下最高层可见建筑
    var nm = b ? b.name : ''
    if (nm !== this.hoverName) {
      this.hoverName = nm
      this.hintT.setText(nm ? ('建筑·' + nm) : '')
    }   // 名字变了才改文字(省性能)
    this.ghostUpdate(p.worldX, p.worldY)   // 如果选中的是 build 物品 → 更新幽灵预览框
  }.bind(this))

  // 命令输入栏:按 / 打开;输入框回车执行 / Esc 关闭;Tab 补全;上下键翻历史(最近10条);
  // 输入焦点期间禁用 Phaser 键盘,以免吞掉 W/A/S/D 等输入
  var cwrap = document.getElementById('cmdwrap')
  var cinput = document.getElementById('cmd')
  var kb = (this.input && this.input.keyboard) ? this.input.keyboard : null
  cinput.addEventListener('keydown', function (ev) {
    ev.stopPropagation()   // 不让按键冒泡给 Phaser/页面
    var v = cinput.value
    // Tab 补全:命令名(第一段) / 建筑ID(第二段,如 spawn 后)
    if (ev.key === 'Tab') {
      ev.preventDefault()
      var parts = v.trim().split(/\s+/)
      var pool = (parts.length === 1) ? Object.keys(CMDS) : (parts.length === 2 ? Object.keys(DEFS) : null)
      var partial = parts.length === 1 ? parts[0] : parts[1]
      if (pool && partial) {
        var matches = pool.filter(function (k) {
          return k.toLowerCase().indexOf(partial.toLowerCase()) === 0
        })
        if (matches.length === 1) cinput.value = (parts.length === 1 ? '' : parts[0] + ' ') + matches[0]
        else if (matches.length > 0 && this.hintT) this.hintT.setText((parts.length === 1 ? '命令' : '建筑') + '候选: ' + matches.join(' '))
      }
      return
    }
    // 方向键:翻历史
    if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      if (this.cmdIdx === -1) this.cmdDraft = v   // 记住浏览前正在打的内容
      if (this.cmdHist.length) {
        this.cmdIdx = (this.cmdIdx === -1) ? this.cmdHist.length - 1 : (this.cmdIdx - 1 < 0 ? 0 : this.cmdIdx - 1)
        cinput.value = this.cmdHist[this.cmdIdx]
      }
      return
    }
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      if (this.cmdIdx !== -1) {
        this.cmdIdx++
        cinput.value = (this.cmdIdx >= this.cmdHist.length) ? this.cmdDraft : this.cmdHist[this.cmdIdx]
        if (this.cmdIdx >= this.cmdHist.length) this.cmdIdx = -1
      }
      return
    }
    // 普通输入:停止历史导航,回到"正在打新命令"
    if (ev.key.length === 1) this.cmdIdx = -1
    if (ev.key === 'Enter') {
      var tx = cinput.value
      this.cmdFocus = false
      if (kb) kb.enabled = true
      cwrap.style.display = 'none'
      this.cmdIdx = -1
      if (tx && tx.trim()) {
        this.cmdHist.push(tx)
        if (this.cmdHist.length > 10) this.cmdHist = this.cmdHist.slice(-10)
      }
      execCommand(this, tx)
    } else if (ev.key === 'Escape') {
      this.cmdFocus = false
      if (kb) kb.enabled = true
      cwrap.style.display = 'none'
      this.cmdIdx = -1
      this.hintT.setText('')
    }
  }.bind(this))
  document.addEventListener('keydown', function (ev) {
    if (ev.key === '/' && ev.target && ev.target.tagName && ev.target.tagName.toLowerCase() !== 'input' && !this.cmdFocus) {
      ev.preventDefault()
      this.cmdFocus = true
      if (kb) kb.enabled = false
      this.cmdIdx = -1
      this.cmdDraft = ''
      cwrap.style.display = 'block'
      cinput.value = ''
      cinput.focus()
    }
  }.bind(this))

  // 物品栏(全局共用,跨场景):DOM 底部条 + 控制器;水壶开一把,锄头/小麦用 /give 加
  if (!document.getElementById('inv')) {
    var dv = document.createElement('div')
    dv.id = 'inv'
    dv.innerHTML = '<div id="slot-row" class="row"></div>'
    document.body.appendChild(dv)
  }
  this.inv = new InventoryController(this)
  this.inv.dom = document.getElementById('inv')
  this.inv.render()
  this.inv.add('water', 1)
  this.inv.add('hoe', 1)
  this.inv.add('wheat', 5)   // 新手包:水壶 + 锄头 + 小麦x5

  // 右键互动:找指针"附近且已成熟"的作物 → 收获进物品栏,田复原(先只做收获)
  this.interactAt = function (wx, wy) {
    var bc = this.buildingsCtrl.buildings
    var best = null
    var bd = 1e9
    for (var i = 0; i < bc.length; i++) {
      var b2 = bc[i]
      if (b2.id !== 'field') continue   // 只收田上的作物(树/房子没作物)
      var gn2 = b2.nbt && b2.nbt.growth
      if (!gn2 || !gn2.crop || !CROPS[gn2.crop]) continue
      if (growthStage(gn2) < CROPS[gn2.crop].stages.length) continue   // 没熟不互动
      var x0 = b2.c.x
      var y0 = b2.c.y
      var cx = x0 + b2.w / 2
      var cy = y0 + b2.h / 2
      var inside = (wx >= x0 && wx <= x0 + b2.w && wy >= y0 && wy <= y0 + b2.h)
      var d2 = (wx - cx) * (wx - cx) + (wy - cy) * (wy - cy)
      if (inside || d2 < (TILE * 1.5) * (TILE * 1.5)) {
        if (d2 < bd) {
          bd = d2
          best = b2
        }
      }
    }
    if (!best) {
      if (this.hintT) this.hintT.setText('（右键在已熟的作物上=收获）')
      return
    }
    var gn = best.nbt.growth
    var c = CROPS[gn.crop]
    var h = c.harvest || { item: 'wheat', n: 1 }
    if (this.inv) this.inv.add(h.item, h.n || 1)
    var uid = best.nbt.uid
    delete best.nbt.growth
    if (this.buildingsCtrl && this.buildingsCtrl.rematerialize) this.buildingsCtrl.rematerialize(best)
    if (this.saveFull) this.saveFull()
    if (this.hintT) this.hintT.setText('收获 ' + c.name + ' · 获得 ' + (ITEMS[h.item] ? ITEMS[h.item].icon + ' ' : '') + h.item + ' ×' + (h.n || 1))
    logl('HARVEST ' + uid + ' +' + h.item + 'x' + (h.n || 1))
  }

  // ---- P3 中键收捡 → 物品栏"可放置物件" → 幽灵预览放置 ----
  // 中键点一栋可移动建筑:收进背包(包着整包 NBT),从场景移除
  this.pickUpAt = function (wx, wy) {
    var bc = this.buildingsCtrl
    var r = pickBuilding(bc.buildings, wx, wy, this.mode)
    if (!r || !r.b) {
      if (this.hintT) this.hintT.setText('中键点一栋可移动建筑 = 收起进背包')
      return
    }
    this.grabToBackpack(r.b)
  }
  // 把一栋建筑收进背包(可拖动建筑/固定障碍按模式;物品栏满则拒绝,建筑不动):中键、拖入物品栏共用
  this.grabToBackpack = function (bb) {
    if (!bb) return false
    // 防双收:已不在场景(已收过)或已销毁 → 忽略
    if (bb.c && (bb.c.destroyed === true)) return false
    if (this.buildingsCtrl && this.buildingsCtrl.buildings.indexOf(bb) < 0) return false
    if (this.mode !== 'admin' && bb.movable === false) {
      if (this.hintT) this.hintT.setText('固定障碍 ' + bb.name + ' 收不起(玩家模式)')
      return false
    }
    if (this.inv) {
      var hasFree = false
      for (var fs = 0; fs < 10; fs++) if (this.inv.items[fs] === undefined) { hasFree = true; break }
      if (!hasFree) {
        if (this.hintT) this.hintT.setText('快速栏已满(10格)')
        return false
      }
    }
    if (!this.inv) {
      if (this.hintT) this.hintT.setText('物品栏未就绪')
      return false
    }
    var nbt = clonePlain(bb.nbt || {})
    // 先做 serialize 同款同步:位置/门标/门去向用"运行时最新值" —— /door 拖过门的收捡才不会丢
    nbt.pos = { gx: bb.gx, gy: bb.gy }
    if (bb.doorLocal) {
      nbt.door = nbt.door || {}
      nbt.door.local = { x: Math.round(bb.doorLocal.x * 2) / 2, y: Math.round(bb.doorLocal.y * 2) / 2 }
    } else if (nbt.door) {
      delete nbt.door.local
    }
    if (bb.enter) {
      nbt.door = nbt.door || {}
      nbt.door.to = { scene: bb.enter.scene, enterX: bb.enter.enterX, enterY: bb.enter.enterY }
    } else if (nbt.door) {
      delete nbt.door.to
    }
    var it = makeBuildItem(nbt)
    var nm = it.name
    var uid = nbt.uid
    if (bb.c) bb.c.destroy()
    var ix = this.buildingsCtrl.buildings.indexOf(bb)
    if (ix >= 0) this.buildingsCtrl.buildings.splice(ix, 1)
    this.buildingsCtrl.rebuildOcc()
    var placed = this.inv ? this.inv.placeItem(it) : null
    if (this.activeTriggers != null && this.collectTriggers) this.activeTriggers = this.collectTriggers()
    if (this.saveFull) this.saveFull()
    if (this.hintT) this.hintT.setText(placed ? ('收起 ' + nm + ' → 物品栏 📦 左键放置') : ('物品栏满, ' + nm + ' 没收起'))
    logl('PICKUP ' + nm + ' ' + uid + ' buildings=' + this.buildingsCtrl.buildings.length)
    return placed !== null
  }
  // 指针/屏幕坐标是否落在物品栏 DOM 区域(供"把拖动中的建筑拖进背包")
  this.pickUpFromDrag = function (p, c) {
    var dv = (this.inv && this.inv.dom) ? this.inv.dom : document.getElementById('inv')
    if (!dv) return false
    var rc = dv.getBoundingClientRect()
    // 统一到"canvas 相对"基准比较:p.x/p.y 是 Phaser 的 canvas 相对坐标;物品栏矩形也转成 canvas 相对
    var canvas = this.game && this.game.canvas ? this.game.canvas : null
    var cr = canvas ? canvas.getBoundingClientRect() : { left: 0, top: 0 }
    var left = rc.left - cr.left
    var right = rc.right - cr.left
    var top = rc.top - cr.top
    var bottom = rc.bottom - cr.top
    // 宽容:水平 ±24px,顶部多 48px(拖得"靠近"栏也算)
    var hit = (p.x >= left - 24 && p.x <= right + 24 && p.y >= top - 48 && p.y <= bottom + 24)
    logl('DRAG2BAR px=' + Math.round(p.x) + ' py=' + Math.round(p.y) + ' bar(' + Math.round(left) + ',' + Math.round(top) + ')-(' + Math.round(right) + ',' + Math.round(bottom) + ') hit=' + hit)
    if (!hit) return false
    var bb = (c && c.__b) || null
    if (!bb) return false
    return this.grabToBackpack(bb) !== false
  }
  // 幽灵预览:跟随指针,整格吸附 + 占位/碰撞检查(合法=绿,否则=红)
  this.ghostUpdate = function (wx, wy) {
    if (!this.inv) {
      this.ghostHide()
      return
    }
    var it = this.inv.items[this.inv.lastSel]
    if (!it || it.kind !== 'build' || !it.state || !it.state.nbt) {
      this.ghostHide()
      return
    }
    var nb = it.state.nbt
    var tw = (nb.size && nb.size.tw) || 1
    var th = (nb.size && nb.size.th) || 1
    // 吸附:把鼠标世界像素换算成"幽灵框左上落格"—— 格号 = round(像素/40 - (占地格数-1)/2)(让框中心尽量贴指针)
    var gx = Math.round(wx / TILE - (tw - 1) / 2)
    var gy = Math.round(wy / TILE - (th - 1) / 2)
    gx = Math.max(0, Math.min(MW - tw, gx))
    gy = Math.max(0, Math.min(MH - th, gy))   // clamp 在地图里,不小负数、不过右沿
    var ok = this.buildingsCtrl ? this.buildingsCtrl.canPlaceHere({ tw: tw, th: th }, gx, gy) : false   // 占位+不盖玩家 → 绿/红
    if (!this.ghostBox) {
      this.ghostBox = this.add.container(0, 0)
      this.ghostRect = this.add.rectangle(0, 0, tw * TILE, th * TILE, ok ? 0x44cc66 : 0xcc4444, 0.35)
        .setOrigin(0, 0).setStrokeStyle(2, 0, 0.8)   // origin=左上:幽灵框与真实建筑"左上落点"完全对齐
      this.ghostBox.add(this.ghostRect)
      this.ghostBox.setDepth(DEPTHS.HINT)
    }
    this.ghostBox.setPosition(gx * TILE, gy * TILE)
    if (this.ghostRect) {
      this.ghostRect.setSize(tw * TILE, th * TILE)
      this.ghostRect.setFillStyle(ok ? 0x44cc66 : 0xcc4444, 0.35)
    }
    this.ghostPos = { gx: gx, gy: gy, ok: ok }
  }
  this.ghostHide = function () {
    if (this.ghostBox) {
      try {
        this.ghostBox.destroy()
      } catch (e) { /* ignore */ }
    }
    this.ghostBox = null
    this.ghostRect = null
    this.ghostPos = null
  }
  // 左键在合法幽灵位置:把选的"可放置物件"放回场景(占位/碰撞已验过)
  this.placeAt = function () {
    var it = this.inv ? this.inv.items[this.inv.lastSel] : null
    if (!it || it.kind !== 'build' || !it.state || !it.state.nbt || !this.ghostPos || !this.ghostPos.ok) {
      this.ghostHide()
      if (this.hintT) this.hintT.setText('这里放不下')
      return
    }
    var nb = clonePlain(it.state.nbt)
    var b = this.buildingsCtrl.add({ nbt: nb, gx: this.ghostPos.gx, gy: this.ghostPos.gy })
    this.buildingsCtrl.rebuildOcc()
    if (this.inv.removeObj) this.inv.removeObj(it)   // 按对象删:避免同 id 物品误删(uid 撞号时)
    else this.inv.remove(it.id, 1)
    this.inv.render()
    this.ghostHide()
    if (this.activeTriggers != null && this.collectTriggers) this.activeTriggers = this.collectTriggers()
    if (this.saveFull) this.saveFull()
    if (this.hintT) this.hintT.setText('放置 ' + (b.name || b.id) + ' @' + b.gx + ',' + b.gy)
    logl('PLACE ' + b.id + ' ' + (b.nbt && b.nbt.uid) + ' @' + b.gx + ',' + b.gy)
  }

  // ---- 场景系统(民居 demo):布局 单源多场景,切换热重建地形/建筑 ----
  this.active = 'farm'
  this.layoutStore = {
    version: 3,
    player: { scene: 'farm', nbt: { pos: { x: 0, y: 0 }, inventory: null } },
    scenes: { farm: { buildings: null }, house: { buildings: null } },
  }
  // UID 全局唯一:历史集合(加载时收集两场景全部已有 uid)+ 递增跳号分配,发号永不撞
  this.uidTaken = (typeof Set !== 'undefined') ? new Set() : {}
  this.allocUid = function () {
    for (;;) {
      var u = 'b' + (CUID++)
      if (this.uidTaken) {
        if (!this.uidTaken.has(u)) return u
      } else if (!(u in this.uidTaken)) return u
    }
    return 'b' + (CUID++)   // 理论上到不了:集合有限,总会跳到未用号
  }
  this.sceneTriggers = {
    farm: [],
    house: [ { id: 'house-exit', gx: HOUSE_ROOM.doorX, gy: HOUSE_ROOM.doorY, gw: 1, gh: 1 } ],
  }
  this.activeTriggers = []
  this.returnPoint = null
  this.switching = false
  this.switchTarget = null
  this.returnNext = null
  this.fadeGoal = 0
  this.fadeA = 0
  this.didSwitch = false
  // 全屏切换遮罩:用 DOM fixed 黑层(100vw/100vh),不受相机 zoom/scroll 影响 —— 永远正好盖满整个窗口。
  var fadeMask = document.createElement('div')
  fadeMask.id = 'fademask'
  fadeMask.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;background:#000;z-index:490;opacity:0;pointer-events:none'
  document.body.appendChild(fadeMask)
  this.fadeDom = fadeMask
  // 标准化布局:玩家永远是"带 NBT 的角色" { scene, nbt:{pos,inventory,…} };
  // 旧档 {player:{x,y,scene}+顶层 inventory} → 自动合并进 player.nbt(迁移一次,向后兼容)
  this.normLayout = function (j) {
    if (!j) j = {}
    var sc = { farm: { buildings: null }, house: { buildings: null } }
    if (j.buildings && Array.isArray(j.buildings)) sc.farm.buildings = j.buildings
    else if (j.scenes) {
      if (j.scenes.farm) sc.farm = j.scenes.farm
      if (j.scenes.house) sc.house = j.scenes.house
    }
    var pl = j.player || {}
    var pn = (pl.nbt && typeof pl.nbt === 'object') ? clonePlain(pl.nbt) : {}
    if (!pn.pos || typeof pn.pos !== 'object') pn.pos = {}
    if (typeof pl.x === 'number' && typeof pn.pos.x !== 'number') pn.pos.x = pl.x
    if (typeof pl.y === 'number' && typeof pn.pos.y !== 'number') pn.pos.y = pl.y
    // 旧版把背包放在存档顶层 → 归并进玩家袋
    if (!pn.inventory && j.inventory && typeof j.inventory === 'object') pn.inventory = clonePlain(j.inventory)
    var out = { player: { scene: (pl.scene || 'farm'), nbt: pn }, scenes: sc }
    // UID 全局唯一:把两场景全部历史 uid 收进集合,并抬过现存最大号 —— 脏档历史也不再撞号
    var s2 = this
    var maxN = 0
    function collect(list) {
      for (var qi = 0; qi < (list || []).length; qi++) {
        var qn = (list[qi] && list[qi].nbt) || list[qi] || {}
        var u3 = qn.uid || ''
        if (u3) {
          if (s2.uidTaken && s2.uidTaken.add) s2.uidTaken.add(u3)
          var mm = /^b([0-9]+)$/.exec(u3)
          if (mm) maxN = Math.max(maxN, parseInt(mm[1], 10))
        }
      }
    }
    collect(sc.farm.buildings)
    collect(sc.house.buildings)
    CUID = Math.max(CUID, maxN + 1)
    if (typeof j.uidSeq === 'number') {
      CUID = Math.max(CUID, j.uidSeq)
      out.uidSeq = j.uidSeq
    }
    return out
  }
  // 全量存档:把当前场景建筑写回 store 再 POST(单源)
  this.saveFull = function () {
    try {
      if (!this.layoutStore) return
      if (this.buildingsCtrl && this.layoutStore.scenes[this.active])
        this.layoutStore.scenes[this.active].buildings = this.buildingsCtrl.serialize().buildings
      // 玩家 = 引用(仅 scene)+ 袋(nbt:pos/inventory 等)
      var pl = this.layoutStore.player = this.layoutStore.player || { scene: this.active, nbt: {} }
      pl.scene = this.active
      pl.nbt = pl.nbt || {}
      pl.nbt.pos = { x: Math.round(this.px), y: Math.round(this.py) }
      if (this.inv) {
        // P4 存档:{ bar:[{id,count,state}], box:[...] } —— 带 state(含"可放置物件"整包 NBT)
        function packIt(it3) {
          var o3 = { id: it3.id, count: it3.count }
          if (it3.state && Object.keys(it3.state).length) o3.state = clonePlain(it3.state)
          return o3
        }
        var barArr = []
        var boxArr = []
        for (var ii2 = 0; ii2 < this.inv.items.length; ii2++) {
          var it3b = this.inv.items[ii2]
          if (it3b) barArr.push(packIt(it3b))
        }
        for (var iiB = 0; iiB < this.inv.box.length; iiB++) {
          var it3x = this.inv.box[iiB]
          if (it3x) boxArr.push(packIt(it3x))
        }
        pl.nbt.inventory = { bar: barArr, box: boxArr }
      }
      this.layoutStore.uidSeq = CUID   // 记住发号发到哪,重启不撞号
      // 调试日志:玩家坐标/场景有变化时才打(不刷屏),方便追"位置/场景对不对"
      var saveSig = this.active + ':' + Math.round(this.px) + ',' + Math.round(this.py)
      if (this._lastSaveSig !== saveSig) {
        this._lastSaveSig = saveSig
        logl('SAVE ' + saveSig + ' scene=' + this.active)
      }
      storeSave(this.layoutStore)   // 经适配器落盘:http→/farmgame/layout,file:→localStorage
    } catch (e) { /* 落盘失败不崩 */ }
  }
  // 触发器收集:建筑门格 = 以门标为中心的精细矩形(kind:door,像素级);地表区 = 格子(kind:cell)
  this.collectTriggers = function () {
    var tr = []
    var bc2 = this.buildingsCtrl
    if (bc2) {
      for (var i = 0; i < bc2.buildings.length; i++) {
        var b2 = bc2.buildings[i]
        if (b2.enterCell && b2.enter && b2.doorLocal) {
          var dw = { x: b2.c.x + b2.doorLocal.x, y: b2.c.y + b2.doorLocal.y }
          tr.push({
            id: 'enter-' + b2.id,
            kind: 'door',
            x: dw.x,
            y: dw.y,
            s: DOOR_HIT,
            target: b2.enter,
            returnWorld: { x: dw.x, y: dw.y },
          })   // 回程落点 = 门标世界中心(洞中心)
        }
      }
    }
    var wt = (this.sceneTriggers && this.sceneTriggers[this.active]) || []
    for (var k0 = 0; k0 < wt.length; k0++) tr.push(wt[k0])
    return tr
  }
  // 踩触发:门=玩家碰撞箱与门标小矩形相交(贴合门标视觉位置);地表=玩家所在格命中
  this.checkPortals = function () {
    if (!this.activeTriggers || !this.activeTriggers.length || this.switching) return
    var hit = null
    var px = this.px
    var py = this.py
    for (var i = 0; i < this.activeTriggers.length; i++) {
      var t = this.activeTriggers[i]
      if (t.kind === 'door') {
        var s = (t.s || DOOR_HIT) / 2
        var dx = t.x
        var dy = t.y   // 玩家碰撞箱 ~34x32
        if (px + 17 >= dx - s && px - 17 <= dx + s && py + 16 >= dy - s && py - 16 <= dy + s) {
          hit = t
          break
        }
      } else {
        var cx = Math.floor(px / TILE)
        var cy = Math.floor(py / TILE)
        var gw = (t.gw || 1)
        var gh = (t.gh || 1)
        if (cx >= t.gx && cx < t.gx + gw && cy >= t.gy && cy < t.gy + gh) {
          hit = t
          break
        }
      }
    }
    if (hit) {
      // 调试:玩家"刚踏进"传送判定时打一次(站门口持续命中不刷屏),看 id/玩家坐标/判定区
      if (!this.wasInTrigger) {
        logl('TRIGGER ' + hit.id + ' px=' + Math.round(px) + ',' + Math.round(py) +
          ' kind=' + (hit.kind || '?') + ' range=' + (hit.x != null ? Math.round(hit.x) + ',' + Math.round(hit.y) : (hit.gx + ',' + hit.gy)))
        if (hit.target) {
          this.switchScene(hit.target, hit.returnWorld || null)
        } else if (hit.id === 'house-exit') {
          // 出室内:优先回"进屋时的门口点"(returnPoint,由门进入路径产生);
          // 从室内直接重开没有 returnPoint → 用 farmPos(离开农场那一刻的坐标,唯一专用字段)。
          // 千万别用 player.nbt.pos 兜底:它会被 saveFull 改成室内坐标,你会"从别的地方出来"。
          var exP = this.returnPoint
          var exFarm = this.layoutStore && this.layoutStore.player && this.layoutStore.player.nbt && this.layoutStore.player.nbt.farmPos
          if (!exP && exFarm) {
            exP = exFarm
          }
          // 最后兜底:任何坐标都没有 → 默认农场出生点(保证出口永远能用,不会再"出不去")
          if (!exP || typeof exP.x !== 'number') {
            exP = { x: 22 * TILE + TILE / 2, y: 18 * TILE + TILE / 2 }
          }
          logl('EXIT house -> farm @' + Math.round(exP.x) + ',' + Math.round(exP.y) + ' src=' + (this.returnPoint ? 'returnPoint' : (exFarm ? 'farmPos' : 'fallback')))
          this.switchScene({ scene: 'farm', enterX: exP.x, enterY: exP.y }, null)
        }
      }
      this.wasInTrigger = true
      return
    }
    this.wasInTrigger = false
  }
  // 发起切换:先保存离开时玩家位置与建筑,然后淡出→激活目标场景
  this.switchScene = function (target, returnW) {
    if (this.switching || !target || !target.scene) return
    // 调试:谁在切去哪、带什么回程点
    logl('SWITCH ' + this.active + ' -> ' + target.scene +
      (returnW ? (' ret=' + Math.round(returnW.x) + ',' + Math.round(returnW.y)) : '') +
      ' player@' + Math.round(this.px) + ',' + Math.round(this.py))
    if (this.layoutStore) {
      var sw = this.layoutStore.player = this.layoutStore.player || { scene: this.active, nbt: {} }
      sw.scene = this.active
      sw.nbt = sw.nbt || {}
      sw.nbt.pos = { x: Math.round(this.px), y: Math.round(this.py) }
      // farmPos:只记"离开农场进室内的那一刻,玩家在农场的坐标",唯一写入点在这里;
      // 之后 saveFull 会改 nbt.pos(当前坐标),所以出口兜底绝不能再用 nbt.pos → 必须用它。
      if (this.active === 'farm' && target.scene === 'house') {
        sw.nbt.farmPos = { x: Math.round(this.px), y: Math.round(this.py) }
      } else if (target.scene === 'farm') {
        delete sw.nbt.farmPos   // 回农场了,丢旧记忆,免得下次用错
      }
      if (this.buildingsCtrl && this.layoutStore.scenes[this.active])
        this.layoutStore.scenes[this.active].buildings = this.buildingsCtrl.serialize().buildings
    }
    try {
      this.saveFull()
    } catch (e) { /* ignore */ }
    // 淡出黑屏再切(用户要求恢复):先设 fadeGoal=1 → update() 把 DOM 全屏黑层 opacity 升满,
    // 到 0.9 后在 update 里调 activateScene,再淡入。黑幕是 100vw/100vh,永远整屏。
    this.switching = true
    this.switchTarget = target
    this.returnNext = returnW || null
    this.fadeGoal = 1
    this.didSwitch = false
  }
  // 激活场景:重建地形+建筑控制器+触发器;spawnOver 传入则在该点生成玩家
  this.activateScene = function (key, spawnOver, returnW) {
    this.active = key
    this.returnPoint = returnW || null
    this.ghostHide()   // 换场景:别带幽灵过去
    this.wasInTrigger = true   // 刚落地视为"已在触发中",避免门格来回弹
    if (this.buildingsCtrl) {
      try {
        this.buildingsCtrl.clearUI()
      } catch (e) { /* ignore */ }
    }
    if (this.terrainG && !this.terrainG.destroyed) {
      try {
        this.terrainG.destroy()
      } catch (e) { /* ignore */ }
    }
    var w = (key === 'house') ? buildHouseWorld(this) : buildWorld(this)
    this.map = w.map
    this.solid = w.solid
    this.worldW = MAPW
    this.worldH = MAPH
    this.cameras.main.setBounds(0, 0, MAPW, MAPH)
    // 建筑控制器(对应场景的默认/障碍)
    this.buildingsCtrl = new BuildingController(this, {
      TILE: TILE,
      MW: MW,
      MH: MH,
      solid: this.solid,
      defaults: (key === 'house' ? HOUSE_DEFAULTS : DEFAULTS),
      obstacles: w.obstacles || [],
    })
    // 重绑拖拽钩子到新控制器
    this.dragCtrl.pick = function (wx, wy) {
      return pickBuilding(this.buildingsCtrl.buildings, wx, wy, this.mode)
    }.bind(this)
    this.dragCtrl.onDrop = function (c) {
      return this.buildingsCtrl.snapAndSave(c)
    }.bind(this)
    // 载入该场景建筑;玩家位置(player.nbt.pos)两场景都用,室内有保存位就用保存位,否则走建筑中心
    var chunk = (this.layoutStore.scenes && this.layoutStore.scenes[key]) || { buildings: null }
    var plp = {}
    if (this.layoutStore && this.layoutStore.player) {
      var pn3 = this.layoutStore.player.nbt || {}
      var ps3 = pn3.pos || {}
      plp = { x: ps3.x, y: ps3.y }
    }
    var sp = (spawnOver && !isNaN(spawnOver.x) && !isNaN(spawnOver.y)) ? spawnOver
      : ((typeof plp.x === 'number' && !isNaN(plp.x)) ? plp : null)
    this.buildingsCtrl.loadFrom({ buildings: (chunk.buildings || null), player: plp }, sp)
    this.activeTriggers = this.collectTriggers()
    document.getElementById('boot').textContent = '大肥鱼农场 · ' + (key === 'house' ? '民居室内' : '农场') + ' · 建筑=' + this.buildingsCtrl.buildings.length
    // 调试:激活场景 + 玩家落在哪(生成点来源)
    logl('SCENE-ACTIVE ' + key + ' buildings=' + this.buildingsCtrl.buildings.length +
      ' player@' + Math.round(this.px) + ',' + Math.round(this.py) +
      ' sp=' + (spawnOver && typeof spawnOver.x === 'number' ? 'enter' : (plp && typeof plp.x === 'number' ? 'saved' : 'center')))
  }
  // 加载存档(异步):经适配器读档(迁移旧档→新格式,激活农场初始场景)
  storeLoad().then(function (j) {
    if (j === null || j === undefined) j = {}   // file:/空档 → 空对象,下面 normLayout 兜底
    this.layoutStore = this.normLayout(j)
    if (this.layoutStore && this.layoutStore.uidSeq) CUID = Math.max(CUID, this.layoutStore.uidSeq)   // 续上发号器
    // 重开:按存档"最后所在场景"激活(不再是写死 farm)—— 上次在室内关,重开就直接回到室内
    var startScene = (this.layoutStore && this.layoutStore.player && this.layoutStore.player.scene) || 'farm'
    var lpn = (this.layoutStore && this.layoutStore.player && this.layoutStore.player.nbt) || {}
    logl('LOAD startScene=' + startScene + ' savedPos=' + (lpn.pos ? Math.round(lpn.pos.x) + ',' + Math.round(lpn.pos.y) : 'none') +
      (lpn.farmPos ? ' farmPos=' + Math.round(lpn.farmPos.x) + ',' + Math.round(lpn.farmPos.y) : ''))
    this.activateScene(startScene, null, null)
    // 回填玩家背包(player.nbt.inventory):有存档 → 完全继承(先清新手包,以档为准);没背包 → 保留新手包
    if (this.inv && this.layoutStore) {
      var pinv = (this.layoutStore.player && this.layoutStore.player.nbt && this.layoutStore.player.nbt.inventory) || null
      if (pinv) {
        this.inv.items = new Array(10)
        this.inv.box = new Array(20)
        this.inv.lastSel = 0
        var invdata = pinv
        if (invdata && typeof invdata === 'object' && Array.isArray(invdata.bar)) {
          // P4 新格式:{ bar:[{id,count,state}], box:[...] },下标=格子位
          function pull(arr, cap) {
            var out = new Array(cap)
            for (var qq = 0; qq < Math.min(arr.length, cap); qq++) {
              var o5 = arr[qq]
              out[qq] = o5.state ? Item(o5.id, o5.count, o5.state) : Item(o5.id, o5.count)
            }
            return out
          }
          this.inv.items = pull(invdata.bar || [], 10)
          this.inv.box = pull(invdata.box || [], 20)
        } else if (Array.isArray(invdata)) {
          // 旧格式数组:[{id,count,state}] = 快速栏(下标=格子位)
          for (var ii3 = 0; ii3 < Math.min(invdata.length, 10); ii3++) {
            var o4 = invdata[ii3]
            this.inv.items[ii3] = o4.state ? Item(o4.id, o4.count, o4.state) : Item(o4.id, o4.count)
          }
        } else {
          // 最旧:{id:count} 映射 = 快速栏(按序遍历填格)
          for (var kx in invdata) this.inv.add(kx, invdata[kx])
        }
        this.inv.render()
      }
    }
  }.bind(this)).catch(function () {
    this.layoutStore = {
      version: 3,
      player: { scene: 'farm', nbt: { pos: { x: 0, y: 0 }, inventory: null } },
      scenes: { farm: { buildings: null }, house: { buildings: null } },
    }
    this.activateScene('farm', null, null)
  }.bind(this))
  // 全局 mouseup 兜底:松手发生在物品栏 DOM 上时(Phaser 可能收不到 canvas 外的事件),
  // 直接把"正在拖动/刚吸附到指针下的建筑"收进背包。同时记日志用于调试。
  var gSelf = this
  document.addEventListener('mouseup', function (ev) {
    try {
      if (!gSelf.dragCtrl || !gSelf.dragCtrl.currentDrag) return
      var c0 = gSelf.dragCtrl.currentDrag()
      if (!c0) return
      var bb0 = c0.__b || null
      if (!gSelf.game || !gSelf.game.canvas) return
      var cr0 = gSelf.game.canvas.getBoundingClientRect()
      var dv0 = (gSelf.inv && gSelf.inv.dom) ? gSelf.inv.dom : document.getElementById('inv')
      if (!dv0) return
      var rc0 = dv0.getBoundingClientRect()
      var px0 = ev.clientX - cr0.left
      var py0 = ev.clientY - cr0.top
      var l0 = rc0.left - cr0.left
      var r0 = rc0.right - cr0.left
      var t0 = rc0.top - cr0.top
      var b0 = rc0.bottom - cr0.top
      var hit0 = (px0 >= l0 - 24 && px0 <= r0 + 24 && py0 >= t0 - 48 && py0 <= b0 + 24)
      logl('DOC-UP client=' + Math.round(ev.clientX) + ',' + Math.round(ev.clientY) + ' bar(' + Math.round(l0) + ',' + Math.round(t0) + ')-(' + Math.round(r0) + ',' + Math.round(b0) + ') hit=' + hit0 + ' bb=' + (bb0 ? bb0.name : '?'))
      if (hit0 && bb0) {
        // 收捡成功即清掉拖拽状态:否则 Phaser 没收到 canvas 外松手,drag 一直挂着 → 相机停跟人物
        var picked = (gSelf.grabToBackpack) ? (gSelf.grabToBackpack(bb0) !== false) : false
        if (picked && gSelf.dragCtrl && gSelf.dragCtrl.clearDrag) gSelf.dragCtrl.clearDrag()
        if (picked) logl('DOCUP-PICKED-CLEARED')
      }
    } catch (e) {
      logl('DOCUP-ERR ' + String(e))
    }
  })
  document.getElementById('boot').textContent = '大肥鱼农场 · 场景就绪'
}

function update(time, delta) {
  // update():Phaser 每帧调用(delta=本帧毫秒)。顺序:淡入淡出→E 背包→(背包开则停)→移动+碰撞→相机→门/触发→作物生长→空闲回中→玩家位置落盘。
  // 淡出黑屏(恢复):DOM 全屏层(z-index 490)按 fadeA 淡入,淡满后 activateScene,再淡出。
  if (this.fadeDom) {
    this.fadeA += (this.fadeGoal - this.fadeA) * 0.2
    if (Math.abs(this.fadeA - this.fadeGoal) < 0.02) this.fadeA = this.fadeGoal
    this.fadeDom.style.opacity = String(this.fadeA)
    if (this.fadeGoal === 1 && this.fadeA >= 0.9 && !this.didSwitch) {
      this.didSwitch = true
      var tg = this.switchTarget
      var ret = null
      if (tg && tg.scene) {
        if (tg.scene === 'house') ret = this.returnNext || null
        this.activateScene(tg.scene, (tg.enterX != null ? { x: tg.enterX, y: tg.enterY } : null), ret)
      }
      this.fadeGoal = 0
      this.switching = false
      this.switchTarget = null
    }
  }
  if (this.cmdFocus) return   // 命令输入期间:暂停游戏输入
  // 先处理 E(背包开/关)——背包开着也算到的按键,否则 E 永远关不上
  var kE = this.keys
  if (kE && kE.e) {
    if (kE.e.isDown && !this.eWas) {
      this.eWas = true
      if (this.inv) {
        if (this.inv.bpkOpen) this.inv.closeBackpack()
        else this.inv.openBackpack()
      }
    } else if (!kE.e.isDown) {
      this.eWas = false
    }
  }
  if (this.inv && this.inv.bpkOpen) return   // P4:背包打开 → 人物不能动、不能交互(游戏暂停;E 已能关)
  // 壳顶栏存在:悬停提示下移到顶栏下方(只处理一次),避免被顶栏盖住
  if (!this.hintMoved && document.documentElement && document.documentElement.getAttribute('data-farm-shell') === '1') {
    this.hintMoved = true
    this.hintT.y = 46
  }
  var k = this.keys
  var d = delta / 1000
  var sp = this.speed
  var vx = 0
  var vy = 0
  var dc = this.dragCtrl
  var cc = this.camCtrl
  // ---- 读键 ----
  if (k && ((k.up && k.up.isDown) || (k.w && k.w.isDown))) vy -= 1   // 上 → vy=-1
  if (k && ((k.down && k.down.isDown) || (k.s && k.s.isDown))) vy += 1
  if (k && ((k.left && k.left.isDown) || (k.a && k.a.isDown))) vx -= 1
  if (k && ((k.right && k.right.isDown) || (k.d && k.d.isDown))) vx += 1
  if (vx && vy) {
    vx /= 1.414
    vy /= 1.414
  }   // 斜走:归一化,不然斜向更快
  // ---- 移动 + 碰撞 ----
  var bc = this.buildingsCtrl
  var nxp = this.px + vx * sp * d
  if (bc.rectClear(nxp, this.py, 34, 32)) this.px = nxp   // x 方向试探:透明(不压实体/建筑)才真的走;玩家碰撞箱 34×32
  var nyp = this.py + vy * sp * d
  if (bc.rectClear(this.px, nyp, 32, 34)) this.py = nyp   // y 方向,同样试探(门洞处 rectClear 会放行)
  this.player.setPosition(this.px, this.py)
  this.face.setPosition(this.px, this.py)   // 把壳图形贴到新位置
  dc.update()   // 拖建筑跟随指针(如果正在拖)
  cc.dragOn = dc.active() || dc.isDoor()   // 拖/门工具 → 相机不自动平移
  var p = this.input.activePointer
  var panning = !cc.dragOn && !this.panLock && (p.isDown && p.button === 0 && (Math.abs(p.movementX) + Math.abs(p.movementY) > 0))   // 左键按住且在动 → 镜头平移
  cc.update((vx || vy), panning, this.px, this.py, p)   // 相机:移动时跟随玩家、平移时跟指针、否则空闲回中/边界 clamp
  // 踩格触发:走到门格/传送格即切场景(拖建筑/平移/切场景进行中不触发)
  if (!dc.active() && !dc.isDoor() && !panning && !this.switching) this.checkPortals()
  // GrowthSystem:作物按时间生长 → 阶段变了换材质色并记日志
  {
    var bls = this.buildingsCtrl.buildings
    var ds = delta / 1000
    var grewSome = false   // ds=本帧秒数;grewSome=本帧是否有作物推进(用于 4s 防抖落盘)
    for (var gi = 0; gi < bls.length; gi++) {
      var gb = bls[gi]
      var gn = gb.nbt && gb.nbt.growth   // 每栋:读它的 growth(NBT)
      if (!gn || !gn.crop || !CROPS[gn.crop]) continue   // 没种作物 → 跳过
      ensureGrowthProgress(gn)   // 兜底:老档 plantedAt→progress、补 0、规范 4 位小数
      // 推进生长进度:速率 = 作物 rate × 环境系数(以后温度/光照/水都乘这里)
      var rate = (CROPS[gn.crop].rate) || (1 / 50)   // 作物基准速率(小麦=每秒 1/50 → 50s 熟)
      if (gn.watered) rate *= 1.5   // 浇过水 1.5 倍(watersed 是 NBT 字段)
      if (ds > 0) {
        var p2 = gn.progress + ds * rate
        gn.progress = (p2 > 1 ? 1 : Math.round(p2 * 10000) / 10000)
        grewSome = true
      }   // 进度 += ds×rate,封顶 1、4 位小数
      var st2 = growthStage(gn)   // 数阈值得阶段(纯函数,不存)
      if (st2 !== gb._growStage) {   // 阶段变了 → 换"材质色" + 镜像写回
        gb._growStage = st2
        var fr = CROPS[gn.crop].frames
        var cidx = (st2 >= fr.length) ? fr.length - 1 : st2   // frames 颜色数组;成熟时取最后一帧
        if (gb.cropMark) gb.cropMark.setFillStyle(fr[cidx], 1)   // 田中央小方块换色(深绿→…→金黄)
        gn.stage = st2   // 镜像写回 nbt,让 /nbt 能看见阶段
        if (this.saveFull) this.saveFull()   // 阶段变了立即落盘
        logl('GROW ' + ((gb.nbt && gb.nbt.uid) || gb.id) + ' stage ' + st2 + ' progress ' + (gn.progress * 100).toFixed(1))
      }
    }
    // 进度持续落盘(防抖 4s):重启进度不丢到"阶段边界"
    if (grewSome && Date.now() - (this._lastProgressSave || 0) > 4000) {
      this._lastProgressSave = Date.now()
      if (this.saveFull) this.saveFull()
    }
  }
  // 空闲缓回:松手/停步超过 1.2s 后,镜头把角色带回屏幕正中(正在平移/拖建筑/刚滚轮缩放时不抢镜)
  if (!(vx || vy) && !panning && !cc.dragOn && !this.cmdFocus) {
    if (Date.now() - (this.zoomStamp || 0) < 1500) {
      this.panStamp = time
    }   // 刚缩放过:暂缓回中,让缩放锚点不被拽走
    else if (!this.panStamp) {
      this.panStamp = time
    } else if (time - this.panStamp > 1200) {
      cc.easeTo(this.px, this.py)
    }
  } else {
    this.panStamp = time
  }
  // 玩家位置节流落盘:1s 一次上限,只在玩家坐标确实变了才写(顶墙不动不刷盘)
  if (this.plAcc !== undefined && bc && bc.buildings.length && (vx || vy)) {
    this.plAcc += d
    if (this.plAcc >= 1) {
      this.plAcc = 0
      if (this.px !== this.plLastX || this.py !== this.plLastY) {
        this.plLastX = this.px
        this.plLastY = this.py
        bc.saveQuiet()
      }
    }
  }
}

// 启动 Phaser 游戏(init/create/update 三钩子)
try {
  new Phaser.Game({
    type: Phaser.AUTO,
    parent: document.body,
    scale: {
      mode: Phaser.Scale.RESIZE,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      width: window.innerWidth,
      height: window.innerHeight,
    },
    backgroundColor: 0x0b0e14,
    scene: { init: init, create: create, update: update },
  })
} catch (e) {
  document.getElementById('boot').textContent = 'FAIL 启动场景: ' + e
}
try {
  logl('GAME create ok')
} catch (e) { /* ignore */ }
