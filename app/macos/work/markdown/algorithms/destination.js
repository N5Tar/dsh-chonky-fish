// File destinations are checked again against the selected checkout by WorkWindow.
export function destination(raw, cwd) {
  if (!raw || /[\x00-\x1f\x7f\\]/.test(raw) || /^\/\//.test(raw)) return null
  try {
    if (/^https?:\/\//i.test(raw)) {
      const url = new URL(raw)
      return url.hostname && !url.username && !url.password ? { href: url.href } : null
    }
    if (/^[a-z][a-z\d+.-]*:/i.test(raw) && !/^file:\/\//i.test(raw)) return null
    if (!cwd && !/^(?:file:\/\/|\/)/i.test(raw)) return null
    const base = new URL('file:///')
    base.pathname = (cwd || '').replaceAll('%', '%25') + '/'
    const url = new URL(raw, base)
    if (url.protocol !== 'file:' || url.host || url.search || /%2f|%5c/i.test(url.pathname)) return null
    const path = decodeURIComponent(url.pathname).replace(/:\d+(?::\d+)?$/, '')
    if (!path.startsWith('/') || /[\x00-\x1f\x7f\\]/.test(path)) return null
    url.pathname = path.replaceAll('%', '%25')
    url.hash = ''
    return { path, href: url.href }
  } catch { return null }
}
