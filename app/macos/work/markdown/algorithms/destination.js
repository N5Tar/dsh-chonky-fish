// WorkPreviewURL expands the account's home directory for explicit file links.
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
    const url = new URL(raw.startsWith('~/') ? '/' + raw : raw, base)
    if (url.protocol !== 'file:' || url.host || url.search || /%2f|%5c/i.test(url.pathname)) return null
    const decoded = decodeURIComponent(url.pathname)
    const suffix = /:(\d+)(?::\d+)?$/.exec(decoded)
    const line = Number(suffix?.[1] ?? /^#L?(\d+)(?:C\d+)?(?:-L?\d+)?$/i.exec(url.hash)?.[1])
    const path = suffix ? decoded.slice(0, suffix.index) : decoded
    if (!path.startsWith('/') || /[\x00-\x1f\x7f\\]/.test(path)) return null
    url.pathname = path.replaceAll('%', '%25')
    url.hash = ''
    return { path, href: url.href, ...(Number.isSafeInteger(line) && line > 0 && { line }) }
  } catch { return null }
}

// Only the native file plugin can resolve a viewed URL. It checks the
// selected thread and the host's completed image steps on each request.
export function imageSource(href, viewed = false) {
  return href.replace(/^file:\/\//, __IMAGE_SCHEME__ + '://' + (viewed ? 'viewed' : ''))
}

// Prose gets a narrower grammar than explicit links. In particular avoid
// turning method names, versions or domains into local file references.
const knownFile = /\.(?:[cm]?[jt]sx?|py|go|rs|sh|swift|java|kt|rb|php|c|cpp|h|m|css|scss|vue|svelte|sql|jsonl?|ya?ml|toml|ini|xml|html?|mdx?|markdown|mmd|mermaid|txt|csv|tsv|log|pdf|docx?|xlsx?|pptx?|png|jpe?g|webp|gif|svg|avif|heic|tiff?|mp[34]|m4v|mov|wav|m4a|webm|flac|zip)(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?$/i
const localServer = /^(?:localhost|127\.0\.0\.1|\[::1\]):\d+(?:[/?#]|$)/i
export function referenceHref(value) {
  if (/^https?:\/\//i.test(value)) return value
  if (localServer.test(value)) return 'http://' + value
  if (/^(?:\.{0,2}\/|~\/|file:\/\/)[^\n]+$/.test(value) || /^\.[\w.-]+$/.test(value) ||
      (!/\s/.test(value) && knownFile.test(value))) return value
}

export function linkProseFiles(node) {
  if (!node.children || ['a', 'pre', 'code', 'kbd', 'samp', 'svg', 'math'].includes(node.tagName) ||
      node.properties?.dataMarkdownMath !== undefined) return
  for (const child of node.children) linkProseFiles(child)
  if (!node.children.some(c => c.type === 'text' && /[.:]/.test(c.value))) return
  node.children = node.children.flatMap(child => {
    if (child.type !== 'text') return child
    const parts = [], text = child.value
    let start = 0
    for (const token of text.matchAll(/(?:^|[\s(（【「“‘，。：、；？！])([^\s<>()"'，。：？！、；（）【】「」“”‘’]+)/gu)) {
      if (token[1].length > __WORK_PATH_LIMIT__) continue
      const name = token[1].replace(/[,.!;:]+$/, '')
      if (!name || /^(?:https?:|\/\/)/i.test(name) || (!knownFile.test(name) && !localServer.test(name))) continue
      const index = token.index + token[0].length - token[1].length
      if (start < index) parts.push({ type: 'text', value: text.slice(start, index) })
      parts.push({ type: 'element', tagName: 'a', properties: { href: referenceHref(name) }, children: [{ type: 'text', value: name }] })
      start = index + name.length
    }
    if (!parts.length) return child
    if (start < text.length) parts.push({ type: 'text', value: text.slice(start) })
    return parts
  })
}
