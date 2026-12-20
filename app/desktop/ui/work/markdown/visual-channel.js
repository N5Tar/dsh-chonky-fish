const limits = __VISUAL_PREVIEW__
const bridge = () => window.webkit.messageHandlers.workVisual

// The URL is a one-use native capability, issued only to the main document.
// Frame messages may affect their own presentation, never open files or call the host.
export function openVisual(frame, html, { onHeight, onConsole, onEscape, onError }) {
  let disposed = false, url, messages = 0
  const timeout = setTimeout(() => onError('页面加载超时，请刷新或查看源码。'), limits.timeoutMs)
  function receive(event) {
    if (!url || !frame.isConnected || event.source !== frame.contentWindow || event.origin !== 'null') return
    const { fishVisual, value, level } = event.data || {}
    if (fishVisual === 'height' && Number.isFinite(value) && value > 0) {
      clearTimeout(timeout)
      onHeight(value)
    } else if (fishVisual === 'escape') onEscape()
    else if (fishVisual === 'console' && messages++ < limits.maxConsoleMessages &&
        typeof value === 'string' && (level === 'warn' || level === 'error')) {
      onConsole(value.slice(0, limits.maxConsoleChars), level)
    }
  }
  function discard() {
    if (url) bridge().postMessage({ action: 'discard', url }).catch(() => {})
  }
  window.addEventListener('message', receive)
  bridge().postMessage({ action: 'prepare', html }).then(location => {
    if (!location?.startsWith(__VISUAL_SCHEME__ + '://')) throw new Error()
    url = location
    if (disposed) discard()
    else frame.src = url
  }).catch(() => {
    clearTimeout(timeout)
    if (!disposed) onError('无法加载预览，请查看 HTML 源码。')
  })
  return { dispose() {
    disposed = true
    clearTimeout(timeout)
    window.removeEventListener('message', receive)
    discard()
  } }
}

export function saveVisual(html, title) {
  return bridge().postMessage({ action: 'save', html, title })
}
