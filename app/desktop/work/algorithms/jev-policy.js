// Pure structural validation and unified accessibilityTree projection for JEV.
// Zero scenario-specific DSLs, zero site heuristics, zero keyword blacklists.
const clean = (x, n = 100) => String(x || '').replace(/[\s\x00-\x1f]+/g, ' ').replace(/[<>]/g, '').trim().slice(0, n)

const verification = /异常流量|人机验证|验证您是真人|安全验证|验证码登录|unusual traffic|verify (you are|that you are) human|not a robot|before you continue to/i
const stepActions = new Set(['click', 'type', 'select', 'press', 'hover', 'scroll', 'wait_for', 'navigate', 'back', 'forward', 'reload'])
const nonTargetActions = new Set(['wait_for', 'navigate', 'back', 'forward', 'reload'])
const stepKeys = new Set(['action', 'operation', 'target', 'locator', 'selector', 'url', 'text', 'clear', 'values',
  'key', 'modifiers', 'clickCount', 'button', 'x', 'y', 'deltaX', 'deltaY', 'urlIncludes', 'timeoutMs'])
const maxSteps = 24

export function hasSemanticTarget(input) {
  return Boolean(
    input?.operation === 'act' &&
    input.action !== 'drag' &&
    typeof input.target === 'string' &&
    input.target.trim().length > 0 &&
    !input.locator &&
    !input.selector &&
    !(Number.isFinite(input.x) && Number.isFinite(input.y)),
  )
}

export function webAddress(raw) {
  try {
    const u = new URL(raw)
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !u.hostname || u.port === '0') return
    u.hash = ''
    return u
  } catch {}
}

export const accessCheck = frame => verification.test(
  (frame.title || '') + ' ' + String(frame.text || '').slice(0, 800)) ||
  /\/(?:sorry|challenge|captcha)(?:[/?]|$)/i.test(frame.url || '')

export function actionSteps(supplied) {
  if (supplied == null) return []
  if (!Array.isArray(supplied) || !supplied.length || supplied.length > maxSteps) {
    throw Error('Expected 1 to ' + maxSteps + ' interaction steps')
  }
  return supplied.map(raw => {
    if (!raw || typeof raw !== 'object' || Object.keys(raw).some(k => !stepKeys.has(k))) {
      throw Error('Invalid interaction step')
    }
    const action = raw.operation === 'wait_for' ? 'wait_for' : raw.operation === 'navigate' ? 'navigate' : raw.action
    if (!stepActions.has(action)) throw Error('Unsupported interaction step action')
    if (raw.target != null && (typeof raw.target !== 'string' || !raw.target.trim() || raw.target.includes('\0'))) {
      throw Error('Invalid interaction step target')
    }
    if (raw.target != null && nonTargetActions.has(action)) {
      throw Error('Action ' + action + ' does not support target')
    }
    if (action === 'type' && typeof raw.text !== 'string') throw Error('Type step requires text')
    if (action === 'select' && (!Array.isArray(raw.values) || !raw.values.length || raw.values.some(v => typeof v !== 'string'))) {
      throw Error('Select step requires values')
    }
    if (action === 'press' && (typeof raw.key !== 'string' || !raw.key)) throw Error('Press step requires key')
    if (action === 'navigate' && !webAddress(raw.url)) throw Error('Navigate step requires a valid http/https URL')
    return { ...raw, action, target: raw.target?.trim() }
  })
}

function uniqueLabel(seen, base) {
  let label = base
  for (let n = 2; seen.has(label); n++) label = base + ' #' + n
  seen.add(label)
  return label
}

function fallbackName(node) {
  if (node.value) return clean(node.value, 50)
  if (Array.isArray(node.options) && node.options.length) return clean(node.options.slice(0, 3).join('/'), 50)
  if (node.href) {
    const u = webAddress(node.href)
    if (u) return clean(u.pathname + u.search, 50) || u.hostname
  }
  return ''
}

// Project unified accessibilityTree nodes into candidate labels for JEV merge-tournament selection.
// Preserves document order across links, buttons, tabs, checkboxes, inputs, selects and ARIA controls.
export function safeActions(frame, { kind = 'clickable' } = {}) {
  const pageUrl = webAddress(frame.url)
  if (!pageUrl) return []
  const seenLabels = new Set()
  const actions = []
  for (const node of (frame.nodes || [])) {
    if (!node.ref) continue
    const isEditable = Boolean(node.editable || node.search)
    const isSelectable = Boolean(node.selectable)
    const isLink = Boolean(node.href)
    const isClickable = Boolean(node.clickable || isLink || node.checkable || (!isEditable && !isSelectable))

    if (kind === 'editable' && !isEditable) continue
    if (kind === 'selectable' && !isSelectable) continue
    if (kind === 'clickable' && !isClickable) continue

    const name = clean(node.name, 90) || fallbackName(node)
    if (!name) continue

    let suffix = ''
    if (isLink) {
      const u = webAddress(node.href)
      if (!u) continue
      const same = u.origin === pageUrl.origin
      const dest = same ? clean(u.pathname + u.search, 60) : u.hostname + clean(u.pathname, 40)
      if (dest && u.href !== pageUrl.href) suffix = ' (' + dest + ')'
    } else if (node.checkable) {
      suffix = node.checked ? ' (checked)' : ' (unchecked)'
    } else if (isSelectable && Array.isArray(node.options) && node.options.length) {
      suffix = ' [' + node.options.slice(0, 6).join(' | ') + ']'
    } else if (isEditable && node.value) {
      suffix = ' (value="' + clean(node.value, 40) + '")'
    }

    const label = uniqueLabel(seenLabels, '[' + (node.role || 'control') + '] ' + name + suffix)
    actions.push({
      op: kind === 'editable' ? 'type' : kind === 'selectable' ? 'select' : 'click',
      ref: node.ref,
      role: node.role,
      name,
      label,
      ...(isLink ? { href: webAddress(node.href)?.href } : {}),
    })
  }
  return actions
}
