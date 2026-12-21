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

export const INSPECTOR_MIN_WIDTH = 300
export const THREAD_MIN_WIDTH = 350

export function inspectorWidth(width, available) {
  return Math.max(INSPECTOR_MIN_WIDTH, Math.min(available - THREAD_MIN_WIDTH, Math.round(width)))
}

export function inspectorFocusWidth(zone, available) {
  const maxInspector = Math.max(INSPECTOR_MIN_WIDTH, available - THREAD_MIN_WIDTH)
  if (zone === 'inspector') return inspectorWidth(maxInspector, available)
  if (zone === 'thread') return inspectorWidth(INSPECTOR_MIN_WIDTH, available)
  return inspectorWidth(available * 0.47, available)
}

// Critically damped spring (zeta = 1.0, zero overshoot) for smooth, interruptible width transitions.
// Analytical closed-form step is unconditionally stable for any positive dt.
export function stepInspectorSpring({ value, velocity = 0, target, dt, response = 0.34, epsilon = 0.5 }) {
  const step = Math.min(Math.max(dt, 0), 1)
  if (step === 0) return { value, velocity, done: Math.abs(value - target) < epsilon && Math.abs(velocity) < 8 }
  const omega = (2 * Math.PI) / response
  const x = value - target
  const exp = Math.exp(-omega * step)
  const nextValue = target + (x + (velocity + omega * x) * step) * exp
  const nextVelocity = (velocity - (velocity + omega * x) * omega * step) * exp
  if (Math.abs(nextValue - target) < epsilon && Math.abs(nextVelocity) < 8) {
    return { value: target, velocity: 0, done: true }
  }
  return { value: nextValue, velocity: nextVelocity, done: false }
}

const neutralOverlay = 'dialog, .sidebar-popup, #modelMenu, #branchMenu, #workspaceMenu, .dt-menu, .table-copy-menu, .cf-dropdown-menu'

export function resolveWorkZone(target, { panel, threadArea, issuePage, grip, inspectButtons } = {}) {
  if (!target || typeof target.closest !== 'function') return null
  if (grip && (target === grip || grip.contains(target))) return null
  if (target.closest(neutralOverlay)) return null
  if (inspectButtons && inspectButtons.contains(target)) return 'inspector'
  if (panel && panel.contains(target)) return 'inspector'
  const inMain = (threadArea && threadArea.contains(target)) || (issuePage && issuePage.contains(target))
  if (inMain && target.closest('a[href]')) return 'inspector'
  if (inMain) return 'thread'
  return null
}

export function browserBounds(rect, viewportWidth, viewportHeight) {
  const x = Math.ceil(rect.left), y = Math.ceil(rect.top)
  return { x, y, width: Math.floor(rect.right) - x, height: Math.floor(rect.bottom) - y, viewportWidth, viewportHeight }
}
