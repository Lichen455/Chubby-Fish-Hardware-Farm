# 大肥鱼农场 · NBT 命令参考（风格仿 Minecraft Wiki）

> 建筑/物品 = 空壳，一切定义在 NBT（Named Binary Tag，就是我们给每栋建筑/每件物品挂的"数据袋"）。
> 本页讲：字段默认值 / 命令语法 / 选择器 / 值类型 / 耕地与作物 / 调试速查。

---

## §1 默认值表（缺项怎么补）

`/mk` 生成建筑时，**没写的字段自动补默认**：

| 字段 | 默认 | 说明 |
|---|---|---|
| `uid` | 自动 `b1000+` | 身份，全局唯一，重启不撞号，**不可覆盖** |
| `type` | `custom` | 模板名；写常见名(house、store…)从 DEFS 拿默认 |
| `name` | `type` 或 `custom` | 显示名（挂起来的名字） |
| `color` | `0x777777` | 颜色，写 `0x…` 十六进制或数字 |
| `size` | `{tw:1, th:1}` | 占地（宽×高，以"格"计） |
| `movable` | `true` | 能不能被玩家拖动 |
| `ghost` | `false` | 空气墙（仅 admin 显边界） |
| `label` | `true` | 显示名字标签 |
| `pos` | 玩家身边最近空格 | `{gx, gy}` 坐标（不写就自动找位，**偏北**） |
| `door` | 无 | 门（进别的空间）见 §4 |
| `till` | 无 | 田专属：`{tilled:true}` = 翻过能种 |
| `growth` | 无 | 田专属：`{crop, progress, watered, stage}` 作物 |

> 非田建筑身上的 `till/growth` 加载时会被 `add()` 自动裁掉（防"树上收小麦"）。

---

## §2 命令页（当前全部命令）

| 命令 | 行为 |
|---|---|
| `/help` | 全部命令 + 建筑/物品/作物 ID 表 |
| `/mode admin|player` | 切管理员/玩家模式 |
| `/spawn <类型>` | 玩家附近召唤一栋默认建筑 |
| `/mk {…}` | 用一包 NBT 直接生成（缺项走默认） |
| `/nbt [选择器] [键 值|set {…}]` | 读 / 写任意建筑的 NBT（就地重建 + 落盘） |
| `/give <物品ID> [数量]` | 往物品栏加物品 |
| `/plant <作物ID>` | 给最近一块**已耕的田**播种（只认 field） |
| `/clear [all|<物ID> [数量]]` | 清背包（默认选中格；all 全清） |
| `/destroy [all]` | 删最近一栋；all 全清（含固定障碍） |
| `/door` | 管理员：编辑门的位置（0.2 格吸附） |
| **右键** | **互动键**：点已熟的田 → 收获作物进背包 |

### §2.1 `/mk <type>` 或 `/mk [key=val…]` 或 `/mk {NBT}` —— 生成建筑

- **等价的三种写法**：
  ```
  /mk house                          # 模板造
  /mk house name=小楼 color=0x8f5aee # 模板 + 覆盖
  /mk {name:"小屋", color:0x8f5aee}  # 直接一包 NBT（无 ID 也行）
  ```
- **产**：反馈里给 `uid`、`type`、坐标；日志 `MK {…}`。
- **注意**：不写 `pos` → 自动在**你正上方（偏北）**找身边最近空格（`findFreeNear`），撞墙再换；写 `pos` 钉在那儿。

### §2.2 `/nbt [select] [键 值]` —— 读 / 写
- **无第二参数** = 查看。
  ```
  /nbt @p
  /nbt b1003
  /nbt list
  ```
- **写单个键**：
  ```
  /nbt @p size.tw 4
  /nbt b1003 name 小楼
  /nbt @p color 0x22cc88
  ```
- **批量 set**（一次写多个，也用来写作物进度）：
  ```
  /nbt @p set {name:"大屋", color:0x22cc88, size:{tw:4,th:2}}
  /nbt b1003 set {door:{local:{x:40,y:60}, to:{scene:"house",enterX:340,enterY:660}}}
  /nbt b1005 set {growth:{crop:"wheat", progress:1, watered:false}}   # 田:拉满即熟
  ```
- 写入后**就地重建 + 落盘**；`uid` 受保护。

### §2.3 选择器（仿 MC）
| 写法 | 效果 |
|--|--|
| `@p` / 省略 | 离玩家最近那栋 |
| `b1003` | uid 精确 |
| `house` / `green` | 按类型找（第一栋） |
| `list` | 列出全部 uid/类型/坐标 |

---

## §3 值类型（在 NBT 里怎么写）

| 类型 | 写法 | 例子 | 对应 |
|--|--|--|--|
| 字符串 | 引号包裹 | `"小屋"` | name |
| 数字 | 直接写 | `4`、`1.5` | size/tw、progress |
| 十六进制色 | `0x…` | `0x8f5aee` | color |
| 布尔 | `true / false` | `movable:false` | movable/ghost/label/watered |
| 嵌套对象 | `{…}` | `size:{tw:4,th:2}` | size/door/till/growth |
| 点路径简写 | `a.b.c=val` | `door.local.x=80` | 命令 key=val 时 |

> 布尔、数字、hex 在 `/nbt`、`/mk` 命令里自动识别；字符串带引号或用 `key=val` 不带引号都行。

---

## §4 门（进别的空间）怎么写

建筑有门 = `door` 组件。它有两块：
- `local`：门标在"这栋"里的**局部坐标**（像素，0.2 格吸附的那颗黄点）
- `to`：进门后**去哪**——`scene`（哪个场景）+ `enterX/enterY`（进去站在哪，像素）

```js
/mk house door.local.x=100 door.local.y=60 door.to.scene=house door.to.enterX=340 door.to.enterY=660
```
等价的一包写法：
```js
/mk {type:"house", door:{local:{x:100,y:60}, to:{scene:"house",enterX:340,enterY:660}}}
```
> `to.scene` 写的是"那个空间的名字"（house/farm…）；被踩到门标那块（判定=视觉=同一小矩形）就切过去、然后出现在 enterX/enterY 处。管理员 `/door` 可拖门标。

---

## §5 耕地与作物（种地系统）

- 种地全在**田**（`field`）上；田是建筑，作物长在田的 NBT：
  - `till:{tilled:true}` —— 这块田翻过了（`/plant` 播种自动写，视觉浅褐色）。
  - `growth:{crop, progress, watered, stage}` —— progress=**权威进度** 0..1（4 位小数，成熟=1）；
    每秒 += 作物 rate（wheat = 1/50 → 50s 熟）；上水 → ×1.5；
    stage = 数 progress 过了几个阈值（0=苗…5=熟），镜像现算回写方便肉眼查。
- 作物注册表 `CROPS`（现在只有 wheat）：阈值 stages 0.2/0.4/0.6/0.8/1.0 → 5 阶段、每阶段材质色不同（深绿→…→金黄）；harvest 收 🌾 wheat ×3。
- **操作**：`/mk field` 开田 → `/plant wheat` 播种 → 熟了**右键**点那块田收获（进度拉满测试：`/nbt <uid> set {growth:{crop:"wheat", progress:1, watered:false}}`）。
- 雷区：**别写 plantedAt（时间制）**——老档残留启动时自动折 progress 后 *delete*；非田建筑写 till/growth 会被裁掉。

---

## §6 调试速查（直接抄着用）

```
# 生成各种建筑
/mk house        /mk store        /mk green        /mk well
/mk field        /mk tree         /mk rock         /mk airwall
/mk house name=小楼 color=0x8f5aee size.tw=4 size.th=4
/mk {type:"custom", name:"雕像", color:0x5fa8ff, size:{tw:2,th:2}}

# 种地一条龙(从零到收获)
/mk field                          # 开田(多点几块)
/plant wheat                       # 最近的那块田播种
/nbt list                          # 看田的 uid
/nbt b1005 set {growth:{crop:"wheat", progress:1, watered:false}}   # 拉满进度(整包替换 growth, 带 crop)=一秒后金黄, 右键即收
/give wheat 10                     # 不种也能直接加小麦
/clear wheat 3                     # 清掉手里小麦

# 看 / 改 / 拆
/nbt list        /nbt @p
/nbt @p set {name:"大屋", color:0x22cc88, size:{tw:4,th:2}}
/destroy         /destroy all      /clear all
```

> 改 `farm-game.html` 后要重启 DSH（页面被插件内存缓存）才生效——"看起来没改"的头号坑。

---

## 备注
- 这个"空壳 + 一袋 NBT"就是 Minecraft 那套的思路（对象是壳，NBT 是数据；声明都是数据的一部分）。
- 命令反馈显示在左下角反馈条（自动换行、4 秒淡出），不被物品栏挡住。
