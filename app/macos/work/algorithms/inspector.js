// Accept host:port in the address field without interpreting it as a custom scheme.
export function browserAddress(raw) {
  const value = raw.trim()
  if (!value || /[\s\\\x00-\x1f]/.test(value) || /^[/]/.test(value)) return
  const local = /^(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)(?=[:/?#]|$)/i.test(value)
  const explicit = /^https?:\/\//i.test(value)
  if (!explicit && /^[a-z][\w+.-]*:(?!\d+(?:[/?#]|$))/i.test(value)) return
  try {
    const url = new URL(explicit ? value : (local ? 'http://' : 'https://') + value)
    if (url.hostname && !url.username && !url.password && url.port !== '0') return url.href
  } catch {}
}

export function inspectorWidth(width, available) {
  return Math.max(300, Math.min(available - 350, Math.round(width)))
}

export function browserBounds(rect, viewportWidth, viewportHeight) {
  const x = Math.ceil(rect.left), y = Math.ceil(rect.top)
  return { x, y, width: Math.floor(rect.right) - x, height: Math.floor(rect.bottom) - y, viewportWidth, viewportHeight }
}

export function fitBrowser(frame, viewport) {
  if (!viewport?.width) return { ...frame, zoom: 1 }
  const zoom = Math.min(1, frame.width / viewport.width, frame.height / viewport.height)
  const width = viewport.width * zoom, height = viewport.height * zoom
  return { ...frame, x: frame.x + (frame.width - width) / 2, y: frame.y + (frame.height - height) / 2, width, height, zoom }
}
