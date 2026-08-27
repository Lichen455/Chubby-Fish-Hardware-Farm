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
