window.__ModuleLoader__.load({ id: 'dsh-company', factory: require => {
  const React = require('react')
  const h = React.createElement
  const id = 'company'
  const locale = 'dsh-company'
  const entry = 'http://127.0.0.1:3847/#organization'

  function PanelIcon({ size = 16 } = {}) {
    return h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true },
      h('rect', { x: 1, y: 1, width: 14, height: 14, rx: 4, fill: '#285744' }),
      h('path', { d: 'M10.6 5.4a3.5 3.5 0 1 0 0 5.2', fill: 'none', stroke: 'white', strokeWidth: 1.5, strokeLinecap: 'round' }))
  }

  function PanelPage() {
    const mount = React.useRef(null)
    const [bounds, setBounds] = React.useState(null)

    React.useEffect(() => {
      const measure = () => {
        let host = mount.current?.parentElement
        for (let index = 0; index < 8 && host; index++, host = host.parentElement) {
          const rect = host.getBoundingClientRect()
          if (rect.width <= 200 || rect.height <= 200) continue
          const { left, top, width, height } = rect
          const next = [left, top, width, height].map(Math.round)
          setBounds(previous => previous?.every((value, i) => value === next[i]) ? previous : next)
          return
        }
      }
      measure()
      const timer = window.setInterval(measure, 300)
      return () => window.clearInterval(timer)
    }, [])

    if (!bounds) return h('div', { ref: mount })
    const [left, top, width, height] = bounds
    return h('div', { ref: mount, style: { position: 'fixed', zIndex: 40, left, top, width, height, overflow: 'hidden' } },
      h('iframe', {
        src: entry,
        title: 'company 工作台',
        sandbox: 'allow-scripts allow-same-origin allow-modals allow-popups allow-popups-to-escape-sandbox',
        style: { position: 'absolute', inset: 0, display: 'block', width: '100%', height: '100%', border: 0, background: '#faf9f6' },
      }))
  }

  return {
    inject: ['slots', 'locale'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(locale, {
        zh: { panel: 'company 工作台' },
        en: { panel: 'company Workbench' },
      }), 'dsh-company: dictionary')
      const t = ctx.locale.bind(locale)
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: id, locale, inject: () => ({}),
      }, PanelPage))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id, order: 26, locale, label: () => t('panel'),
      }, PanelIcon))
    },
  }
}})
