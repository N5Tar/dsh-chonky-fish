// Executed by WebKit in a separate content world of the website only.
// Element identities live in that document, never in page attributes.
async (command, limits, generation) => {
  const { operation, action } = command
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim()
  const visible = el => el?.isConnected && el.getClientRects().length &&
    el.ownerDocument.defaultView.getComputedStyle(el).visibility !== 'hidden'
  const hidden = '[aria-hidden=true],[inert],[aria-disabled=true],[hidden]'
  const roots = [document]
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      const child = el.shadowRoot || (el.localName === 'iframe' && el.contentDocument)
      if (child && (!command.localControls || (visible(el) && !el.closest(hidden)))) roots.push(child)
    }
  }
  const query = selector => roots.flatMap(root => [...root.querySelectorAll(selector)])
    .filter(el => visible(el) || (action === 'upload' && el.matches('input[type=file]')))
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
  // Opt-in structured data for the local reader.
  const searchField = el => {
    if (!el.matches('textarea,input[type=search],input[type=text],input:not([type])') ||
        el.disabled || el.readOnly || el.getAttribute('aria-disabled') === 'true') return false
    const f = el.form
    if (f) {
      const method = clean(f.getAttribute?.('method') || 'get').toLowerCase()
      let actionOrigin = location.origin
      try { actionOrigin = new URL(f.getAttribute?.('action') || location.href, location.href).origin } catch { return false }
      const fields = typeof f.querySelectorAll === 'function' ? [...f.querySelectorAll('input,textarea,select')] : []
      if (typeof f.elements?.[Symbol.iterator] === 'function') fields.push(...f.elements)
      if (method !== 'get' || actionOrigin !== location.origin ||
        fields.some(field => field.type === 'password' || field.autocomplete === 'one-time-code' ||
          (field.type === 'file' && field.files?.length))) return false
    }
    return el.type === 'search' || role(el) === 'searchbox' || !!el.closest('[role=search]') ||
      /^(q|query|search|keyword|wd|kw)$/i.test(el.name) || /搜索|查询|检索|search/i.test(label(el))
  }
  const pageText = () => roots.map(root => root.body?.innerText || root.host?.innerText || '').join('\n')
  const headings = 'h1,h2,h3,h4,h5,h6,[role=heading]'
  const navigation = el => Boolean(el.closest('nav,[role=navigation],[role=menu],[role=menubar],[role=banner],[role=contentinfo]') ||
    (el.closest('header,footer') && !el.closest('article,[role=article]')))
  // Only calendar dates supplied by the element itself. Never infer a date
  // from adjacent prose, relative labels, titles or another item's timestamp.
  function calendarValue(el) {
    if (!el.matches('time,[datetime]') || el.matches('input,textarea,select') || el.closest(hidden)) return ''
    const value = clean(el.getAttribute('datetime') ?? (el.localName === 'time' ? el.innerText : ''))
    if (!/^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/i.test(value) ||
        value.length > 64 || !Number.isFinite(Date.parse(value))) return ''
    const day = value.slice(0,10)
    return new Date(day).toISOString().startsWith(day) ? value : ''
  }

  function visibleCitation(el) {
    const inside = [...el.querySelectorAll('cite')].find(node => visible(node) && !node.closest(hidden))
    if (inside) return clean(inside.innerText).slice(0, 160)
    const card = el.closest('li,article,tr,[role=listitem],[role=article],[role=row]')
    if (!card || navigation(card)) return ''
    const cites = [...card.querySelectorAll('cite')].filter(node => visible(node) && !node.closest(hidden))
    return cites.length === 1 ? clean(cites[0].innerText).slice(0, 160) : ''
  }

  // Single unified snapshot extractor shared by the main Agent and local JEV.
  // Both read the exact same accessibilityTree nodes and aria-ref identities.
  if (operation === 'snapshot') {
    const refs = new Map()
    globalThis.fishReferences = { refs, generation }
    const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
    const interactive = query('a[href],button,input,textarea,select,summary,[role],[contenteditable=true],[tabindex],[onclick],time,[datetime],' + headings)
    const lines = [], nodes = [], headingTexts = [], dates = []
    const encoder = new TextEncoder()
    let length = 0, nodeBytes = 0
    const maxNodeBytes = Math.floor(limits.maxBytes * 0.75)
    for (const el of interactive) {
      if (command.localControls && (el.disabled || el.matches(':disabled') || el.closest(hidden))) continue
      const isLink = el.matches('a[href]')
      const isSearch = searchField(el) && !/(?:^|\s)(?:one-time-code|current-password|new-password)(?:\s|$)/i.test(el.autocomplete)
      const isClickable = isLink || el.matches('button,summary,[role=button],[role=tab],[role=link],[role=menuitem],[role=option]')
      if (command.localControls && isLink &&
          (el.hasAttribute('download') || el.protocol !== 'https:' || el.username || el.password || el.href.length > 2048)) continue
      const ref = prefix + '-' + refs.size
      const elRole = role(el)
      const name = label(el)
      const flags = [el.disabled && 'disabled', el.checked && 'checked', el.matches(':focus') && 'focused',
        el.readOnly && 'readonly'].filter(Boolean)
      const sensitiveInput = el.type === 'password' || el.type === 'file' ||
        /(?:^|\s)(?:one-time-code|current-password|new-password)(?:\s|$)/i.test(el.autocomplete)
      const value = sensitiveInput || (command.localControls && !isSearch) ? '' : clean(el.value).slice(0, 160)
      const datetime = calendarValue(el)
      const line = [elRole, JSON.stringify(name), value && 'value=' + JSON.stringify(value),
        datetime && 'datetime=' + JSON.stringify(datetime), ...flags, '[ref=' + ref + ']'].filter(Boolean).join(' ')
      if (!command.localControls && (length + line.length > limits.snapshotChars || refs.size >= limits.maxControls)) break
      if (command.localControls) {
        if (el.matches(headings) && name && headingTexts.length < 60) headingTexts.push(name)
        if (datetime && dates.length < 60) dates.push({ value: datetime, label: name })
        if (!isSearch && !isClickable) continue
        if (refs.size >= limits.maxControls) break
        const item = { ref, role: isSearch ? 'searchbox' : elRole, name }
        if (isLink) {
          item.href = el.href
          const cite = visibleCitation(el)
          if (cite) item.citation = cite
        }
        if (isSearch) {
          item.search = true
          item.value = value
        }
        if (navigation(el)) item.inNav = true
        const cost = encoder.encode(JSON.stringify(item)).length + 1
        if (nodeBytes + cost > maxNodeBytes) continue
        nodeBytes += cost
        refs.set(ref, el)
        nodes.push(item)
        if (length + line.length <= limits.snapshotChars) {
          length += line.length
          lines.push(line)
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
      truncated: text.length > limits.snapshotChars || interactive.length > refs.size,
    }
    if (!command.localControls) return base
    return {
      ...base,
      nodes,
      headings: headingTexts,
      dates,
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
    // Use the visible part of a target larger than its viewport.
    const left = Math.max(0, b.left), right = Math.min(view.innerWidth, b.right)
    const top = Math.max(0, b.top), bottom = Math.min(view.innerHeight, b.bottom)
    return { x: (left + right) / 2, y: (top + bottom) / 2 }
  }
  async function pointer(node, phase = 'move', { x, y } = position(node)) {
    for (let frame = node.ownerDocument.defaultView.frameElement; frame; frame = frame.ownerDocument.defaultView.frameElement) {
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
    const root = (locator || point) ? target : window
    if (!root) return { pending: true }
    if (target) await pointer(target)
    else await pointer(document.documentElement, 'move', { x: innerWidth / 2, y: innerHeight / 2 })
    root.scrollBy({ left: Number(command.deltaX || 0), top: Number(command.deltaY || 0), behavior: 'instant' })
    return { done: true }
  }
  const el = action === 'drag' ? find(command.source) : target ||
    (!locator && !point && ['type','press'].includes(action) ? document.activeElement : null)
  if (!el) {
    if (locator || point || command.source) return { pending: true }
    throw Error('A locator, selector or coordinates are required')
  }
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') throw Error('Element is disabled')
  if (command.localSearch && ['type', 'press'].includes(action) && !searchField(el)) throw Error('Search field is no longer available.')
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
    el.focus()
    const detail = { bubbles: true, composed: true, data: text, inputType: 'insertText' }
    if (!el.dispatchEvent(new view.InputEvent('beforeinput', { ...detail, cancelable: true }))) throw Error('Input prevented')
    if (el.isContentEditable) {
      el.textContent = (clear ? '' : el.textContent) + text
    } else {
      const proto = el.localName === 'textarea' ? view.HTMLTextAreaElement.prototype :
        el.localName === 'input' ? view.HTMLInputElement.prototype : null
      if (!proto) throw Error('Target is not editable')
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
      // WebKit requires synchronous activation. The site can remove this
      // input on change, so a late animation result cannot fail the upload.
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
      if (key === 'Enter' && command.localSearch && el.form) {
        if (!searchField(el)) throw Error('Search form changed.')
        el.form.requestSubmit()
      }
      else if (key === 'Enter' && el.localName === 'input') el.form?.requestSubmit()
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
