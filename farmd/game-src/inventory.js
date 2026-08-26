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
