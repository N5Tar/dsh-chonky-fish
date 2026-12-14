// Runs only in the opaque preview document. Adapted from T3 Code htmlRender.ts.
;(() => {
  const limits = JSON.parse(document.currentScript.dataset.limits)
  const report = (type, value, level) => parent.postMessage({ fishVisual: type, value, level }, '*')
  // The document is self-contained. WebRTC is not covered by connect-src.
  for (const key of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
    try { Object.defineProperty(window, key, { value: undefined, configurable: false }) } catch {}
  }
  let reported = 0
  const diagnostic = (message, level = 'error') => {
    if (reported++ < limits.maxConsoleMessages) report('console', String(message).slice(0, limits.maxConsoleChars), level)
  }
  for (const level of ['error', 'warn']) {
    const original = console[level]
    console[level] = (...args) => {
      original.apply(console, args)
      diagnostic(args.map(value => typeof value === 'object' ? '[object]' : String(value)).join(' '), level)
    }
  }
  addEventListener('error', event => diagnostic(event.message))
  addEventListener('unhandledrejection', event => diagnostic(event.reason))
  addEventListener('securitypolicyviolation', event => diagnostic('离线预览已拦截外部资源 · ' + event.violatedDirective, 'warn'))
  addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented) report('escape')
  })
  let height
  const measure = () => {
    const root = document.documentElement
    if (!document.body || !root.clientWidth) return
    const next = Math.ceil(root.scrollHeight > root.clientHeight ? root.scrollHeight : root.getBoundingClientRect().height)
    if (next && next !== height) report('height', height = next)
  }
  new ResizeObserver(measure).observe(document.documentElement)
  addEventListener('DOMContentLoaded', measure)
  addEventListener('load', measure)
  addEventListener('resize', measure)
})()
