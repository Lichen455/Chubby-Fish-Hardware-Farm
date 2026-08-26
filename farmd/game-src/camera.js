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

