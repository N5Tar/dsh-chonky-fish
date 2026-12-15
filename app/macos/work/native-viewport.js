import { browserBounds } from './algorithms/inspector.js'

// WebKit and Quick Look occupy a native rectangle above the page. Keep the
// toolbar and modal dialogs usable even when the panel is being dragged.
const get = id => document.getElementById(id)
export function trackViewport(area, show, hide, changed, alternatives = []) {
  const areas = [area, ...alternatives]
  let prev = '', disposed = false
  function place() {
    if (disposed) return
    const rect = (areas.find(node => node.clientWidth && node.clientHeight) || area).getBoundingClientRect()
    const blocked = !rect.width || !rect.height || document.hidden ||
      document.querySelector('dialog:modal,body.show-nav,#modelMenu:not([hidden]),#branchMenu:not([hidden]),#workspaceMenu:not([hidden]),.table-copy-menu')
    const bounds = browserBounds(rect, innerWidth, innerHeight)
    const next = blocked ? 'hide' : JSON.stringify(bounds)
    if (prev === next) return
    prev = next
    if (blocked) hide()
    else show(bounds).then(() => {
      if (!disposed && prev === next) changed('')
    }, error => {
      if (!disposed && prev === next) changed(error?.message || String(error))
    })
  }
  const observer = new ResizeObserver(place)
  for (const node of areas) observer.observe(node)
  const menus = new MutationObserver(place)
  for (const node of [document.body, get('modelMenu'), get('branchMenu'), get('workspaceMenu'), get('feedback')]) {
    menus.observe(node, { attributes: true, attributeFilter: ['class','hidden'], childList: true })
  }
  menus.observe(document.documentElement, { subtree: true, attributeFilter: ['open'] })
  const refocus = () => { prev = ''; place() }
  document.addEventListener('visibilitychange', place)
  window.addEventListener('focus', refocus)
  window.addEventListener('resize', place)
  place()
  return () => {
    disposed = true
    menus.disconnect()
    observer.disconnect()
    document.removeEventListener('visibilitychange', place)
    window.removeEventListener('focus', refocus)
    window.removeEventListener('resize', place)
    hide()
  }
}
