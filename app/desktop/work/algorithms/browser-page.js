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
    if (f && (f.method !== 'get' || new URL(f.action,location.href).origin !== location.origin ||
      [...f.elements].some(field => field.type === 'password' || field.autocomplete === 'one-time-code' ||
        (field.type === 'file' && field.files?.length)))) return false
    return el.type === 'search' || role(el) === 'searchbox' || !!el.closest('[role=search]') ||
      /^(q|query|search|keyword|wd|kw)$/i.test(el.name) || /搜索|查询|检索|search/i.test(label(el))
  }
  const pageText = () => roots.map(root => root.body?.innerText || root.host?.innerText || '').join('\n')
  const headings = 'h1,h2,h3,h4,h5,h6,[role=heading]'
  const entries = 'li,article,tr,[role=listitem],[role=article],[role=row],[role=treeitem]'
  const navigation = el => el.closest('nav,[role=navigation],[role=menu],[role=menubar],[role=banner],[role=contentinfo]') ||
    (el.closest('header,footer') && !el.closest('article,[role=article]'))
  const level = el => Number(el.getAttribute('aria-level')) || Number(el.localName[1]) || 2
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

  // Prefer semantic entries. For lists without explicit roles, only treat
  // sibling blocks containing links as repeated entries, not a page wrapper.
  function entryReader() {
    const siblings = new WeakMap(), items = new WeakMap()
    function repeated(el) {
      for (let node = el.parentElement; node?.parentElement; node = node.parentElement) {
        if (!node.matches('div,section')) continue
        const parent = node.parentElement
        if (!siblings.has(parent)) {
          const counts = new Map()
          for (const child of parent.children) {
            if (!child.matches('div,section') || !child.querySelector('a[href]') || !visible(child) || child.closest(hidden)) continue
            counts.set(child.localName, (counts.get(child.localName) || 0) + 1)
          }
          siblings.set(parent, counts)
        }
        if (siblings.get(parent).get(node.localName) > 1 && node.querySelector('a[href]')) return node
      }
    }
    return el => {
      if (navigation(el)) return
      const root = el.closest(entries) || repeated(el)
      if (!root) return
      if (!items.has(root)) items.set(root, { root, level: Infinity, priority: 0, stamps: 0 })
      return items.get(root)
    }
  }

  function itemContext(item, stamp) {
    const title = item?.heading || item?.primary?.name || ''
    // Do not mix sibling timestamps, nested entries or form contents into
    // the context. A single timestamp can use its own immediate caption.
    let block = item?.root
    if (stamp && (!block || item.stamps > 1)) {
      block = stamp.parentElement
      if (!block?.matches('p,div,span,small,td,dd,figcaption,header,footer') ||
          block.querySelectorAll('time,[datetime]').length !== 1 || block.querySelectorAll('a[href]').length > 1) return title
    }
    if (!block || (!stamp && item.stamps > 1) ||
        block.querySelector(entries + ',form,input,textarea,select,a[download],[contenteditable=true]') ||
        [...block.querySelectorAll(hidden)].some(child => clean(child.innerText))) return title
    const text = clean(block.innerText).slice(0,180)
    if (!text || title.includes(text)) return title
    if (!title || text.includes(title)) return text
    return (title + ' · ' + text).slice(0,200)
  }
  // Search the document before applying the transport limits. A long tree of
  // headings and buttons must not consume the local reader's link budget.
  function localSnapshot(refs, prefix) {
    const words = value => value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []
    const terms = words(typeof command.localTarget === 'string' ? command.localTarget : '')
    const target = terms.join('')
    function rank(name) {
      if (!target) return 0
      const key = words(name).join('')
      if (key === target) return 5
      if (key.startsWith(target) && /^\p{N}+$/u.test(key.slice(target.length))) return 4
      if (key.includes(target)) return 3
      return terms.length > 1 && terms.every(term => key.includes(term)) ? 2 : 0
    }
    const entry = entryReader()
    const titles = [], stamps = [], searches = [], links = []
    const firstVisible = (el, selector) => [...el.querySelectorAll(selector)].find(child => visible(child) && !child.closest(hidden))
    let total = 0
    const selector = headings + ',time,[datetime],a[href],textarea,input[type=search],input[type=text],input:not([type])'
    for (const el of query(selector)) {
      if (el.disabled || el.matches(':disabled') || el.closest(hidden)) continue
      if (el.matches(headings)) {
        const name = clean(el.innerText || label(el)).slice(0,180)
        if (name) {
          titles.push(name)
          const item = entry(el)
          if (item && level(el) < item.level) { item.heading = name; item.level = level(el) }
        }
      }
      const value = calendarValue(el)
      if (value) {
        const item = entry(el)
        if (item) item.stamps++
        stamps.push({ el, item, value, label: clean(el.innerText || label(el)).slice(0,100) })
      }
      if (el.matches('a[href]')) {
        if (el.hasAttribute('download') || el.protocol !== 'https:' || el.username || el.password || el.href.length > 2048) continue
        const title = firstVisible(el, headings)
        const heading = clean(title?.innerText).slice(0,150)
        const citation = clean(firstVisible(el, 'cite')?.innerText).slice(0,160)
        const accessible = label(el)
        let name = heading || accessible
        let score = rank(name)
        if (target && score < 5) {
          for (const alt of [accessible, clean(el.innerText).slice(0,180)]) {
            if (alt === name) continue
            const match = rank(alt)
            if (match > score) { name = alt; score = match }
          }
          if (!score) {
            let path = el.pathname
            try { path = decodeURIComponent(path) } catch { /* Keep malformed escapes as text. */ }
            if (rank(path) || rank(citation)) score = 1
          }
        }
        const item = entry(title || el)
        const caption = title || el.closest(headings)
        const link = { el, item, score, ordinal: total++, kind: 'link', name, citation, href: el.href,
          featured: !!caption && !navigation(el) }
        links.push(link)
        if (item && name) {
          let priority = clean(el.innerText) ? 2 : 1
          if (caption) priority = 10 - Math.min(6, level(caption))
          else if (el.matches('[rel~=bookmark]') || el.closest('strong,b') || firstVisible(el,'strong,b')) priority = 3
          else if (el.matches('[rel~=author],[rel~=tag]') || el.closest('small,time,[datetime]')) priority = 1
          if (priority > item.priority) { item.priority = priority; item.primary = link }
        }
      } else if (searchField(el) && !/(?:^|\s)(?:one-time-code|current-password|new-password)(?:\s|$)/i.test(el.autocomplete)) {
        // A shortened value could falsely match the submitted search term.
        const value = clean(el.value)
        if (value.length <= limits.snapshotChars && searches.length < limits.maxControls)
          searches.push({ el, kind: 'search', name: label(el), value, form: !!el.form, ordinal: total, featured: false })
        total++
      }
    }
    // A heading may follow a thumbnail or an author link. Choose the primary
    // only after seeing the complete entry; keep the original document order.
    for (const link of links) if (link.item) link.featured = link.item.primary === link
    links.sort((a,b) => b.score - a.score || Number(b.featured) - Number(a.featured) || a.ordinal - b.ordinal)
    const controls = [], dates = [], names = []
    const encoder = new TextEncoder()
    const size = record => encoder.encode(JSON.stringify(record)).length
    let remaining = limits.maxBytes - size({ controls, dates, headings: names })
    function addMetadata(list, rows, make) {
      let budget = Math.floor(limits.snapshotChars / 2)
      for (const row of rows) {
        const value = make(row)
        const bytes = size(value) + 1
        if (bytes > budget || bytes > remaining || list.length >= limits.maxControls) break
        list.push(value)
        budget -= bytes
        remaining -= bytes
      }
    }
    addMetadata(dates, stamps, ({ el, item, label, value }) => ({ value, label, context: itemContext(item, el) }))
    addMetadata(names, titles, title => title)
    // Reserve a slot for search even on pages containing hundreds of matching links.
    const first = links[0]?.score ? 1 : 0
    links.splice(first, 0, ...searches.slice(0,1))
    const tail = links.findIndex((link,i) => i > first && !link.score && !link.featured)
    links.splice(tail === -1 ? links.length : tail, 0, ...searches.slice(1))
    for (const { el, item, score, ...fields } of links) {
      if (refs.size >= limits.maxControls) break
      const ref = prefix + '-' + refs.size
      const context = item ? item.context ??= itemContext(item) : ''
      const control = { ref, ...fields, context }
      const bytes = size(control) + 1
      if (bytes > remaining) continue
      remaining -= bytes
      refs.set(ref, el)
      controls.push(control)
    }
    const text = pageText()
    return { controls, dates, headings: names, readyState: document.readyState, pageUrl: location.href,
      text: text.slice(0, limits.snapshotChars),
      truncated: text.length > limits.snapshotChars || total > refs.size || names.length < titles.length || dates.length < stamps.length }
  }
  if (operation === 'snapshot') {
    const refs = new Map()
    globalThis.fishReferences = { refs, generation }
    const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
    if (command.localControls) return localSnapshot(refs, prefix)
    const nodes = query('a[href],button,input,textarea,select,summary,[role],[contenteditable=true],[tabindex],[onclick],time,[datetime],' + headings)
    const lines = []
    let length = 0
    for (const el of nodes) {
      const ref = prefix + '-' + refs.size
      const flags = [el.disabled && 'disabled', el.checked && 'checked', el.matches(':focus') && 'focused',
        el.readOnly && 'readonly'].filter(Boolean)
      const value = el.type === 'password' || el.type === 'file' ? '' : clean(el.value).slice(0, 160)
      const datetime = calendarValue(el)
      const line = [role(el), JSON.stringify(label(el)), value && 'value=' + JSON.stringify(value),
        datetime && 'datetime=' + JSON.stringify(datetime), ...flags, '[ref=' + ref + ']'].filter(Boolean).join(' ')
      length += line.length
      if (length > limits.snapshotChars || refs.size >= limits.maxControls) break
      refs.set(ref, el)
      lines.push(line)
    }
    const text = pageText()
    return { text: text.slice(0, limits.snapshotChars), accessibilityTree: lines.join('\n'),
      truncated: text.length > limits.snapshotChars || nodes.length > refs.size }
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
  if (command.localSearch && !searchField(el)) throw Error('Search field is no longer available.')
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
