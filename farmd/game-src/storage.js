// storage.js —— 存档存取适配器(双通道):
//   在 http(s)(DSH 宿主)下:读/写仍是 /farmgame/layout(与旧版完全一致);
//   在 file: 协议(独立版,双击打开)下:改用 localStorage,无服务器也能存档/读档。
//   main.js 的 saveFull / 加载只调 storeSave / storeLoad,行为差异全收敛在这里。
function storeSave(data){
  try{
    if (location.protocol === 'file:') {
      localStorage.setItem('farm.layout', JSON.stringify(data))
      return
    }
    fetch('/farmgame/layout', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }).catch(function(){})
  }catch(e){ /* 忽略 */ }
}

function storeLoad(){
  try{
    if (location.protocol === 'file:') {
      const raw = localStorage.getItem('farm.layout')
      if (raw == null || raw === '') return Promise.resolve(null)
      return Promise.resolve(JSON.parse(raw))
    }
    return fetch('/farmgame/layout', { cache:'no-store' }).then(function(r){ return r.json() })
  }catch(e){ return Promise.resolve(null) }
}
