// 大肥鱼农场 Client 半体:输入栏三个小按钮 —— 弹独立窗口(每次打开强制刷新,避开同名窗口旧缓存)
return {
  apply(ctx) {
    const slots = ctx.get('slots')
    if (slots === undefined) return
    const style = '.farmd-open{display:inline-flex;align-items:center;justify-content:center;background:transparent;border:1px solid var(--dsw-alias-border-l1,#333);border-radius:8px;padding:2px 9px;font-size:15px;cursor:pointer;line-height:1.6;color:var(--dsw-alias-label-primary,#eee);transition:background .15s,transform .15s}' +
      '.farmd-open:hover{background:var(--dsw-alias-bg-layer-1,#222);transform:scale(1.05)}'
    styles.insert(style)
    function Widget(props) {
      const [u, setU] = React.useState(null)
      React.useEffect(() => { host.call(props.method).then(x => { if (typeof x === 'string') setU(x) }).catch(() => {}) }, [])
      // 强制加载新页面:同名窗口不重载旧 URL,追加 ?t= 让它重新导航
      const open = () => { if (u && typeof window !== 'undefined') { const base = u.split('?')[0]; window.open(base + '?t=' + Date.now(), props.winKey, 'popup=yes,width=' + props.w + ',height=' + props.h + ',resizable=yes,scrollbars=yes') } }
      return React.createElement('button', { className: 'farmd-open', onClick: open, title: props.title }, props.label)
    }
    slots.inject('conversation.input.left', () => slots.register(
      { name: 'conversation.input.left', id: 'farmd-openwin', order: 70 }, () => React.createElement(Widget, { label: '📊', method: 'dash/url', winKey: 'farmd', w: 460, h: 700, title: '仪表盘窗口' }),
    ))
    slots.inject('conversation.input.left', () => slots.register(
      { name: 'conversation.input.left', id: 'farmd-gameopen', order: 71 }, () => React.createElement(Widget, { label: '🌾', method: 'dash/gameurl', winKey: 'farmgame', w: 1180, h: 760, title: '大肥鱼农场 · 地图' }),
    ))
    slots.inject('conversation.input.left', () => slots.register(
      { name: 'conversation.input.left', id: 'farmd-envopen', order: 72 }, () => React.createElement(Widget, { label: '📈', method: 'dash/envurl', winKey: 'farmenv', w: 900, h: 620, title: '环境数据曲线' }),
    ))
  },
}
