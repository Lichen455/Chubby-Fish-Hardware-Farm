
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

