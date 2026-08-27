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
