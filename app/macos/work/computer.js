// Only a trusted native reply may supply image bytes. Do not fetch logos
// from tool output or put full image data in conversation history.
const icons = new Map()

export function showComputer(item, glyph, label) {
  const port = window.webkit?.messageHandlers?.workCodexAppIcon
  if (item.kind !== 'computer' || !port) return
  const { appId, title } = item
  if (!appId && (!title || title === 'Computer Use')) return
  const key = appId ? 'id:' + appId : 'name:' + title
  if (!icons.has(key)) {
    if (icons.size >= __WORK_APP_ICONS__) icons.delete(icons.keys().next().value)
    const request = port.postMessage({ action: 'icon', ...(appId ? { appId } : { name: title }) })
    icons.set(key, request.catch(() => { icons.delete(key) }))
  }
  icons.get(key).then(app => {
    // Each update creates a new glyph. A late response can only touch its own row.
    if (!glyph.isConnected || !app?.icon?.startsWith('data:image/png;base64,')) return
    const image = document.createElement('img')
    image.alt = ''
    image.className = 'work-glyph computer'
    image.src = app.icon
    image.title = app.name || title
    if (label && app.name && title === 'Computer Use') label.textContent = app.name
    glyph.replaceWith(image)
  })
}
