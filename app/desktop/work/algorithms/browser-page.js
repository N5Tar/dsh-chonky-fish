// Executed by WebKit / WebView2 in an isolated content world of the page.
// Element identities live in that document, never in page attributes.
async (command, limits, generation) => {
  const { operation, action } = command
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim()
  const visible = el => el?.isConnected && el.getClientRects().length &&
    el.ownerDocument.defaultView.getComputedStyle(el).visibility !== 'hidden'
  const hidden = '[aria-hidden=true],[inert],[aria-disabled=true],[hidden]'
  let roots = []
  const refreshRoots = () => {
    roots = [document]
    for (const root of roots) {
      for (const el of root.querySelectorAll('*')) {
        const child = el.shadowRoot || (el.localName === 'iframe' && el.contentDocument)
        if (child && (!command.localControls || (visible(el) && !el.closest(hidden)))) roots.push(child)
      }
    }
  }
  refreshRoots()
  const query = selector => roots.flatMap(root => [...root.querySelectorAll(selector)])
    .filter(el => visible(el) || (action === 'upload' && el.matches('input[type=file]')))
  const queryActive = selector => query(selector).filter(el => !el.closest(hidden))
  const label = el => clean(el.getAttribute('aria-label') ||
    el.getAttribute('aria-labelledby')?.split(/\s+/).map(id => el.getRootNode().getElementById(id)?.textContent).join(' ') ||
    el.labels?.[0]?.innerText || el.getAttribute('placeholder') || el.alt || el.title ||
    (el.localName === 'input' && ['submit','button'].includes(el.type) ? el.value : el.innerText) || el.name).slice(0, 180)
  const role = el => el.getAttribute('role') || ({
    a: 'link', button: 'button', textarea: 'textbox', select: 'combobox', summary: 'button',
    input: ({ submit: 'button', button: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider',
      search: 'searchbox', password: 'password' })[el.type] || 'textbox',
  })[el.localName] || el.localName
  const state = globalThis.fishReferences
  const pageText = () => roots.map(root => root.body?.innerText || root.host?.innerText || '').join('\n')
  const headings = 'h1,h2,h3,h4,h5,h6,[role=heading]'
  const statusNodes = '[role=status],[role=alert],[aria-live]'
  const modalSelector = 'dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]'
  const drawerSelector = '[data-drawer],[data-slideover],[class*="slideover" i],[class*="drawer" i]:not([class*="sidebar" i]):not([class*="navigation-drawer" i])'
  const sidebarSelector = 'aside,[role=complementary],[class*="sidebar" i],[class*="sider" i],[class*="navigation-drawer" i],[data-sidebar]'
  const navSelector = 'nav,[role=navigation],header,[role=banner]'
  const footerSelector = 'footer,[role=contentinfo]'
  const mainSelector = 'main,[role=main],article,[role=region]'
  const listContainerSelector = 'ul,ol,tbody,[role=list],[role=listbox],[role=menu],[role=tree],[role=table],[role=grid]'
  const busySelector = '[aria-busy=true],[role=progressbar]:not([aria-valuenow]),[data-loading=true]'

  function regionOf(el) {
    if (el.closest(modalSelector)) return 'modal'
    if (el.closest(drawerSelector)) return 'drawer'
    if (el.closest(sidebarSelector)) return 'sidebar'
    if (el.closest(navSelector)) return 'nav'
    if (el.closest(footerSelector)) return 'footer'
    if (el.closest(mainSelector)) return 'main'
    return 'main'
  }

  function isOverlayPointerNode(node) {
    return Boolean(node?.nodeType === 1 && node.getAttribute?.('aria-hidden') === 'true' && node.style?.pointerEvents === 'none')
  }

  async function waitForSettle(settle) {
    const jev = limits?.jev || {}
    const quietMs = Math.max(80, Math.min(1000, Number(settle?.quietMs) || jev.settleQuietMs || 300))
    const maxMs = Math.max(quietMs, Math.min(5000, Number(settle?.maxMs) || jev.goalSettleMs || 3000))
    const pollStep = Math.max(30, Math.min(200, Number(jev.settlePollMs) || 60))
    const start = performance.now()
    let lastMutation = start
    const observeRoot = document.documentElement || document.body
    let observer
    if (observeRoot && typeof MutationObserver === 'function') {
      observer = new MutationObserver(records => {
        for (const record of records) {
          if (isOverlayPointerNode(record.target)) continue
          if (record.type === 'childList') {
            const changed = [...record.addedNodes, ...record.removedNodes]
            if (changed.length && changed.every(isOverlayPointerNode)) continue
          }
          lastMutation = performance.now()
          break
        }
      })
      observer.observe(observeRoot, { childList: true, subtree: true, attributes: true, characterData: true })
    }
    const resourceCount = () => {
      try { return performance.getEntriesByType('resource').length } catch { return 0 }
    }
    let lastResources = resourceCount()
    try {
      while (performance.now() - start < maxMs) {
        await new Promise(resolve => setTimeout(resolve, pollStep))
        const now = performance.now()
        const currentResources = resourceCount()
        if (currentResources !== lastResources) {
          lastResources = currentResources
          lastMutation = now
        }
        refreshRoots()
        const loading = document.readyState !== 'complete' || queryActive(busySelector).length > 0
        if (!loading && now - lastMutation >= quietMs) break
      }
    } finally {
      observer?.disconnect()
    }
  }

  function calendarValue(el) {
    if (!el.matches('time,[datetime]') || el.matches('input,textarea,select') || el.closest(hidden)) return ''
    const value = clean(el.getAttribute('datetime') ?? (el.localName === 'time' ? el.innerText : ''))
    if (!/^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/i.test(value) ||
        value.length > 64 || !Number.isFinite(Date.parse(value))) return ''
    const day = value.slice(0, 10)
    return new Date(day).toISOString().startsWith(day) ? value : ''
  }

  // Single unified snapshot extractor shared by the main Agent and local JEV.
  // Both read the exact same accessibilityTree nodes and aria-ref identities.
  if (operation === 'snapshot') {
    if (command.settle) {
      await waitForSettle(command.settle)
      refreshRoots()
    }
    const refs = new Map()
    globalThis.fishReferences = { refs, generation }
    const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
    const interactive = query('a[href],button,input,textarea,select,summary,[role],[contenteditable=true],[tabindex],[onclick],time,[datetime],' + headings)
    const lines = [], nodes = []
    const listIds = new WeakMap()
    let nextListId = 0
    const listKeyOf = el => {
      const container = el.closest(listContainerSelector)
      if (!container) return ''
      let key = listIds.get(container)
      if (!key) { key = 'L' + nextListId++; listIds.set(container, key) }
      return key
    }
    const encoder = new TextEncoder()
    let length = 0, nodeBytes = 0, controlsTruncated = false
    const maxNodeBytes = Math.floor(limits.maxBytes * 0.75)
    for (const el of interactive) {
      if (command.localControls && (el.disabled || el.matches(':disabled') || el.closest(hidden))) continue
      const isLink = el.matches('a[href]')
      const isCheckable = el.matches('input[type=checkbox],input[type=radio],[role=checkbox],[role=radio],[role=switch],[role=menuitemcheckbox],[role=menuitemradio]')
      const isClickable = isLink || isCheckable ||
        el.matches('button,summary,[role=button],[role=tab],[role=link],[role=menuitem],[role=option],[role=combobox],[role=treeitem],input[type=submit],input[type=button]')
      const isEditable = !el.readOnly && (
        el.isContentEditable || el.matches('textarea,[contenteditable=true]') ||
        (el.localName === 'input' && !['hidden', 'file', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image'].includes(el.type))
      )
      const isSelectable = el.localName === 'select'
      if (command.localControls && isLink &&
          (el.hasAttribute('download') || !/^https?:$/.test(el.protocol) || el.username || el.password || el.href.length > 2048)) continue
      const ref = prefix + '-' + refs.size
      const elRole = role(el)
      const name = label(el)
      const flags = [el.disabled && 'disabled', el.checked && 'checked', el.matches(':focus') && 'focused',
        el.readOnly && 'readonly'].filter(Boolean)
      const sensitiveInput = el.type === 'password' || el.type === 'file' ||
        /(?:^|\s)(?:one-time-code|current-password|new-password)(?:\s|$)/i.test(el.autocomplete)
      const value = sensitiveInput ? '' : clean(el.value).slice(0, 160)
      const datetime = calendarValue(el)
      const line = [elRole, JSON.stringify(name), value && 'value=' + JSON.stringify(value),
        datetime && 'datetime=' + JSON.stringify(datetime), ...flags, '[ref=' + ref + ']'].filter(Boolean).join(' ')
      if (!command.localControls && (length + line.length > limits.snapshotChars || refs.size >= limits.maxControls)) break
      if (command.localControls) {
        if (!isClickable && !isEditable && !isSelectable) continue
        if (refs.size >= limits.maxControls) { controlsTruncated = true; break }
        const item = { ref, role: elRole, name }
        const region = regionOf(el)
        if (region !== 'main') item.region = region
        const listKey = listKeyOf(el)
        if (listKey) item.listKey = listKey
        if (isLink) item.href = el.href
        if (isClickable) item.clickable = true
        if (isEditable) item.editable = true
        if (sensitiveInput) item.sensitive = true
        if (isSelectable) {
          item.selectable = true
          const opts = [...(el.options || [])].filter(o => !o.disabled).map(o => clean(o.label || o.value)).filter(Boolean).slice(0, 20)
          if (opts.length) item.options = opts
        }
        if (isCheckable) {
          item.checkable = true
          item.checked = Boolean(el.checked || el.getAttribute('aria-checked') === 'true')
        }
        if (value && (isEditable || isSelectable)) item.value = value
        const cost = encoder.encode(JSON.stringify(item)).length + 1
        if (nodeBytes + cost > maxNodeBytes) { controlsTruncated = true; continue }
        nodeBytes += cost
        refs.set(ref, el)
        nodes.push(item)
        if (length + line.length <= limits.snapshotChars) {
          length += line.length
          lines.push(line)
        } else {
          controlsTruncated = true
        }
      } else {
        length += line.length
        refs.set(ref, el)
        lines.push(line)
      }
    }
    const text = pageText()
    const base = {
      text: text.slice(0, limits.snapshotChars),
      accessibilityTree: lines.join('\n'),
      truncated: text.length > limits.snapshotChars || (command.localControls ? controlsTruncated : interactive.length > refs.size),
    }
    if (!command.localControls) return base
    const hasModal = Boolean(queryActive(modalSelector).length)
    const pageHeadings = queryActive(headings + ',' + statusNodes)
      .map(el => ({ region: regionOf(el), text: clean(el.innerText || el.textContent).slice(0, 120) }))
      .filter(item => item.text)
      .slice(0, 12)
    const busy = Boolean(queryActive(busySelector).length)
    return {
      ...base,
      nodes,
      hasModal,
      headings: pageHeadings,
      busy,
      readyState: document.readyState,
      pageUrl: location.href,
    }
  }
  const find = locator => {
    if (typeof locator !== 'string' || !locator) return null
    if (locator.startsWith('aria-ref=')) {
      const node = state?.refs.get(locator.slice(9))
      if (generation !== state?.generation || !visible(node)) throw Error('Stale reference. Take a fresh snapshot.')
      return node
    }
    const matches = query(locator.replace(/^css=/, ''))
    if (matches.length > 1 && operation !== 'wait_for') throw Error('Multiple matches. Use an aria-ref from snapshot.')
    return matches[0]
  }
  const locator = command.locator || command.selector
  const point = Number.isFinite(command.x) && Number.isFinite(command.y)
  const target = point ? document.elementFromPoint(command.x, command.y) : find(locator)
  if (operation === 'wait_for') return {
    pending: !!((locator && !target) || (command.text && !pageText().includes(command.text)) ||
      (command.urlIncludes && !location.href.includes(command.urlIncludes))),
  }
  if (operation !== 'act') throw Error('Unknown operation')
  // Sample the same CSS point used for dispatch, before handlers can remove
  // the target or navigate. Include same-origin iframe offsets and scaling.
  function position(node) {
    if (point) return { x: command.x, y: command.y }
    const b = node.getBoundingClientRect()
    const view = node.ownerDocument.defaultView
    const left = Math.max(0, b.left), right = Math.min(view.innerWidth, b.right)
    const top = Math.max(0, b.top), bottom = Math.min(view.innerHeight, b.bottom)
    return { x: (left + right) / 2, y: (top + bottom) / 2 }
  }
  async function pointer(node, phase = 'move', { x, y } = position(node)) {
    for (let frame = node.ownerDocument.defaultView.frameElement; frame; frame = node.ownerDocument.defaultView.frameElement) {
      const b = frame.getBoundingClientRect()
      x = b.x + (frame.clientLeft + x) * b.width / frame.offsetWidth
      y = b.y + (frame.clientTop + y) * b.height / frame.offsetHeight
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error('Invalid target position')
    await window.webkit.messageHandlers.agentPointer.postMessage({ phase, x, y })
    if (!node.isConnected || (action !== 'scroll' && (node.disabled || node.getAttribute('aria-disabled') === 'true')) ||
        (point && document.elementFromPoint(command.x, command.y) !== node)) {
      throw Error('Target changed. Take a fresh snapshot.')
    }
  }
  if (action === 'scroll') {
    const dx = Number(command.deltaX || 0)
    const dy = Number(command.deltaY || 0)
    const findScrollable = el => {
      for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement || cur.getRootNode?.()?.host) {
        const cs = cur.ownerDocument?.defaultView?.getComputedStyle?.(cur)
        const canY = cur.scrollHeight > cur.clientHeight + 1 && /(auto|scroll|overlay)/.test(cs?.overflowY || '')
        const canX = cur.scrollWidth > cur.clientWidth + 1 && /(auto|scroll|overlay)/.test(cs?.overflowX || '')
        if ((dy !== 0 && canY) || (dx !== 0 && canX) || (dx === 0 && dy === 0 && (canY || canX))) {
          return cur
        }
      }
      return el?.ownerDocument?.defaultView || window
    }
    const root = (locator || point) ? (target ? findScrollable(target) : null) : window
    if (!root) return { pending: true }
    if (target) await pointer(target)
    else await pointer(document.documentElement, 'move', { x: innerWidth / 2, y: innerHeight / 2 })
    root.scrollBy({ left: dx, top: dy, behavior: 'instant' })
    return { done: true }
  }
  const el = action === 'drag' ? find(command.source) : target ||
    (!locator && !point && ['type','press'].includes(action) ? document.activeElement : null)
  if (!el) {
    if (locator || point || command.source) return { pending: true }
    throw Error('A locator, selector or coordinates are required')
  }
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') throw Error('Element is disabled')
  if (!point) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  const view = el.ownerDocument.defaultView
  const event = (name, init = {}) => el.dispatchEvent(new view.Event(name, { bubbles: true, ...init }))
  const at = position(el)
  const mouse = (name, options = {}) => {
    const init = { view, bubbles: true, composed: true, cancelable: true,
      clientX: at.x, clientY: at.y, ...options }
    return el.dispatchEvent(name.startsWith('pointer') ? new view.PointerEvent(name, init) : new view.MouseEvent(name, init))
  }
  function edit(text, clear) {
    if (el.readOnly || typeof text !== 'string' || el.type === 'file') throw Error('Expected an editable field and text')
    const proto = el.localName === 'textarea' ? view.HTMLTextAreaElement.prototype :
      el.localName === 'input' ? view.HTMLInputElement.prototype : null
    if (!el.isContentEditable && !proto) throw Error('Target is not editable')
    el.focus()
    const detail = { bubbles: true, composed: true, data: text, inputType: 'insertText' }
    if (!el.dispatchEvent(new view.InputEvent('beforeinput', { ...detail, cancelable: true }))) throw Error('Input prevented')
    if (el.isContentEditable) {
      el.textContent = (clear ? '' : el.textContent) + text
    } else {
      const start = clear ? 0 : el.selectionStart ?? el.value.length
      const end = clear ? el.value.length : el.selectionEnd ?? start
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, el.value.slice(0, start) + text + el.value.slice(end))
      if (el.selectionStart != null) el.setSelectionRange(start + text.length, start + text.length)
    }
    el.dispatchEvent(new view.InputEvent('input', detail))
    event('change')
  }
  if (action === 'upload') {
    if (!el.matches('input[type=file]') || (!el.multiple && command.paths.length > 1)) throw Error('Expected a compatible file input')
    if (command.paths.length) {
      if (visible(el)) pointer(el, 'click', at).catch(() => {})
      el.click()
    } else { el.value = ''; event('input'); event('change') }
  } else if (action === 'click' || action === 'hover') {
    await pointer(el, action === 'click' ? 'click' : 'move', at)
    mouse('pointerover'); mouse('mouseover'); mouse('pointerenter'); mouse('mouseenter'); mouse('pointermove'); mouse('mousemove')
    if (action === 'click') {
      for (let n = 1; n <= Math.min(3, Math.max(1, Number(command.clickCount) || 1)); n++) {
        const info = { detail: n, button: ({ middle: 1, right: 2 })[command.button] || 0 }
        mouse('pointerdown', info)
        if (mouse('mousedown', info)) el.focus?.()
        mouse('pointerup', info); mouse('mouseup', info)
        mouse(info.button === 2 ? 'contextmenu' : info.button === 1 ? 'auxclick' : 'click', info)
        if (n === 2) mouse('dblclick', info)
      }
    }
  } else if (action === 'type') {
    await pointer(el)
    edit(command.text, command.clear)
  } else if (action === 'select') {
    if (el.localName !== 'select' || !Array.isArray(command.values)) throw Error('Expected a select and values')
    const chosen = command.values.map(name => [...el.options].find(opt => opt.value === name || opt.label === name))
    if (chosen.some(opt => !opt || opt.disabled) || (!el.multiple && chosen.length !== 1)) throw Error('Option unavailable')
    await pointer(el)
    for (const opt of el.options) opt.selected = chosen.includes(opt)
    event('input'); event('change')
  } else if (action === 'press') {
    const { key, modifiers = [] } = command
    if (!key) throw Error('Key required')
    if (locator || point) await pointer(el)
    el.focus?.()
    const keyboard = name => el.dispatchEvent(new view.KeyboardEvent(name, {
      key, code: key, bubbles: true, cancelable: true, composed: true, altKey: modifiers.includes('Alt'),
      ctrlKey: modifiers.includes('Control'), metaKey: modifiers.includes('Meta'), shiftKey: modifiers.includes('Shift'),
    }))
    if (keyboard('keydown')) {
      if (key === 'Enter' && el.localName === 'input') el.form?.requestSubmit()
      else if (key === 'Enter' && (el.localName === 'textarea' || el.isContentEditable)) edit('\n')
      else if (['Enter', ' '].includes(key) && el.matches('button,a,input[type=checkbox]')) el.click()
      else if (key === 'Tab') {
        const items = query('a[href],button,input,select,textarea,[tabindex]').filter(item => item.tabIndex >= 0 && !item.disabled)
        items[(items.indexOf(el) + (modifiers.includes('Shift') ? -1 : 1) + items.length) % items.length]?.focus()
      } else if (key.length === 1 && !modifiers.length) edit(key)
    }
    keyboard('keyup')
  } else if (action === 'drag') {
    const dest = find(command.target)
    if (!dest) return { pending: true }
    const dataTransfer = new view.DataTransfer()
    const drag = (node, type) => node.dispatchEvent(new view.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
    await pointer(el, 'move', at)
    drag(el, 'dragstart')
    try {
      dest.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      await pointer(dest)
      drag(dest, 'dragenter'); drag(dest, 'dragover'); drag(dest, 'drop')
    } finally { drag(el, 'dragend') }
  } else throw Error('Unknown browser action')
  return { done: true }
}
