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
