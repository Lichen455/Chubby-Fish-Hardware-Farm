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

