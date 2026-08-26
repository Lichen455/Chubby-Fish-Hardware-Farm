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
