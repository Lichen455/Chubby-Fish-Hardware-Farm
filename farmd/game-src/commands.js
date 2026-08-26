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
