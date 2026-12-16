// T3 Code TimelineMinimap, adapted to the workbench's keyed DOM timeline.
import { element } from './elements.js'
import { icon } from './activity.js'
import { minimapItems, minimapPreview } from './algorithms/minimap-items.ts'
import { forwardWheelToTimeline, stopGlide } from './algorithms/timeline-minimap-wheel.ts'
import {
  TIMELINE_MINIMAP_MIN_ITEMS, isTimelineMinimapTurnVisible, minimapViewport, minimapTarget,
  resolveTimelineMinimapCurrentIndex, resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHeightStyle, resolveTimelineMinimapHitStrip, resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapNavigationInteractive, resolveTimelineMinimapTopPercent,
} from './algorithms/timeline-minimap.ts'

export function createTimelineMinimap(root, feed, messages, history) {
  const rail = root.querySelector('.minimap-rail'), track = root.querySelector('.minimap-track')
  const prev = root.querySelector('.minimap-prev'), next = root.querySelector('.minimap-next')
  const preview = root.querySelector('.minimap-preview')
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  prev.append(icon('arrow'))
  next.append(icon('arrow'))
  let items = [], strips = [], indices = [], active = null, current = null
  let frame, pressed = false, navigating = false, settle
  let cursor, visible = [], earlier = [], loading, indexing

  const top = index => resolveTimelineMinimapTopPercent(index, items.length) + '%'
  function activate(index, force = false) {
    if (index === active && !force) return
    active = index
    for (const [i, strip] of strips.entries()) {
      const distance = index == null ? Infinity : Math.abs(index - i)
      if (distance <= 2) strip.dataset.distance = distance
      else if (strip.hasAttribute('data-distance')) strip.removeAttribute('data-distance')
    }
    const item = items[index]
    preview.hidden = !item
    if (!item) {
      preview.firstElementChild.textContent = ''
      preview.lastElementChild.textContent = ''
      track.setAttribute('aria-label', '跳转到消息')
      return
    }
    const user = minimapPreview(item.user, true) || '用户消息'
    preview.firstElementChild.textContent = user
    preview.lastElementChild.textContent = minimapPreview(item.assistant)
    preview.style.top = top(index)
    track.setAttribute('aria-label', '跳转到消息，' + user)
  }

  function refresh() {
    frame = null
    if (root.hidden) return
    const viewport = feed.getBoundingClientRect()
    const column = messages.hidden ? document.getElementById('composer') : messages
    const gap = column.getBoundingClientRect().left - viewport.left
    const range = minimapViewport(messages.childElementCount, i => messages.children[i].getBoundingClientRect(), viewport)
    current = resolveTimelineMinimapCurrentIndex({ visibleStart: range.current, visibleEnd: range.end, rowIndices: indices })
    const atEnd = feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 1
    const { left, width } = resolveTimelineMinimapHitStrip(gap)
    root.style.height = viewport.height + 'px'
    root.dataset.persistentGutter = resolveTimelineMinimapHasPersistentGutter(gap)
    rail.style.left = left + 'px'
    rail.style.width = width + 'px'
    rail.classList.toggle('compact', !resolveTimelineMinimapNavigationInteractive(width))
    prev.disabled = current == null || current === 0
    next.disabled = current == null || atEnd || current >= items.length - 1
    for (const [i, strip] of strips.entries()) {
      const visible = String(isTimelineMinimapTurnVisible(indices[i], indices[i + 1], range.start, range.end))
      if (strip.dataset.inView !== visible) strip.dataset.inView = visible
    }
  }

  function schedule() {
    if (root.hidden || frame) return
    // Occluded WKWebViews suspend animation frames even during a state restore.
    if (document.hidden) refresh()
    else frame = requestAnimationFrame(refresh)
  }

  async function indexHistory(before, signal) {
    while (before) {
      const page = await history.index(before)
      if (signal.aborted || !page?.ok || !page.items?.length) return
      earlier = page.items.concat(earlier)
      sync()
      before = page.more && page.items[0].id !== before ? page.items[0].id : null
    }
  }

  function update(rows, thread) {
    visible = rows
    if (!thread) cancelJump()
    const start = thread?.historyTruncated ? thread.messages[0]?.id ?? 'latest' : null
    if (cursor !== start) {
      cursor = start
      earlier = []
      indexing?.abort()
      if (start) {
        indexing = new AbortController()
        indexHistory(start, indexing.signal)
      }
    }
    sync()
  }

  function sync() {
    const firstLayout = root.hidden
    const before = items[active]
    const count = items.length
    items = minimapItems(visible, earlier)
    root.hidden = items.length < TIMELINE_MINIMAP_MIN_ITEMS
    if (root.hidden) {
      stopGlide(feed)
      settled()
      activate(null)
      return
    }
    indices = items.map(item => item.rowIndex)
    if (strips.length !== items.length) {
      strips = items.map((_, i) => {
        const strip = element('span')
        strip.setAttribute('aria-hidden', 'true')
        strip.dataset.minimapStrip = ''
        strip.style.top = top(i)
        return strip
      })
      track.replaceChildren(...strips)
      rail.style.height = resolveTimelineMinimapHeightStyle(items.length)
    }
    if (before) {
      const index = items.findIndex(item => item.id === before.id)
      if (index < 0) activate(null)
      else if (index !== active || items[index].user !== before.user || items[index].assistant !== before.assistant ||
          count !== items.length) activate(index, true)
    }
    if (firstLayout) refresh()
    else schedule()
  }

  function settled() {
    navigating = false
    clearTimeout(settle)
  }
  // Older WebKit lacks scrollend. Ignore bottom-pinning snapshots until the
  // smooth jump stops, including its first frame before scrollTop changes.
  function scrolling() {
    if (navigating) {
      clearTimeout(settle)
      settle = setTimeout(settled, 150)
    }
    schedule()
  }
  function cancelJump() {
    loading?.abort()
    loading = null
    root.removeAttribute('aria-busy')
  }
  async function jump(index) {
    cancelJump()
    const item = items[index]
    if (!item) return
    if (item.rowIndex < 0) {
      loading = new AbortController()
      const { signal } = loading
      root.setAttribute('aria-busy', 'true')
      const loaded = await history.loadThrough(item.id, signal)
      if (signal.aborted) return
      cancelJump()
      if (!loaded) return
      index = items.findIndex(entry => entry.id === item.id)
    }
    const row = messages.children[indices[index]]
    if (!row) return
    revealRow(row)
  }
  function revealRow(row) {
    cancelJump()
    stopGlide(feed)
    const top = minimapTarget(feed.scrollTop, row.getBoundingClientRect().top, feed.getBoundingClientRect().top)
    navigating = true
    feed.scrollTo({ top, behavior: reduced.matches ? 'auto' : 'smooth' })
    scrolling()
  }
  function hit(event) {
    const rect = track.getBoundingClientRect()
    return resolveTimelineMinimapIndexFromPointer({
      itemCount: items.length, railTop: rect.top, railHeight: rect.height, pointerY: event.clientY,
    })
  }
  prev.addEventListener('click', () => jump(current - 1))
  next.addEventListener('click', () => jump(current + 1))
  track.addEventListener('click', event => {
    jump(event.detail === 0 && active !== null ? active : hit(event))
    track.blur()
  })
  track.addEventListener('focus', () => activate(active ?? current ?? 0))
  track.addEventListener('blur', () => activate(null))
  track.addEventListener('keydown', event => {
    const index = active ?? current ?? 0
    switch (event.key) {
      case 'ArrowDown': activate(Math.min(items.length - 1, index + 1)); break
      case 'ArrowUp': activate(Math.max(0, index - 1)); break
      case 'Home': activate(0); break
      case 'End': activate(items.length - 1); break
      case 'Enter': case ' ': jump(index); break
      default: return
    }
    event.preventDefault()
  })
  track.addEventListener('mousedown', event => event.preventDefault())
  track.addEventListener('mousemove', event => {
    if (!event.buttons || pressed) activate(hit(event))
  })
  track.addEventListener('mouseleave', () => activate(null))
  // A selection drag that started in the conversation must pass through.
  rail.addEventListener('mousedown', () => { pressed = true })
  rail.addEventListener('mousemove', event => {
    if (event.buttons && !pressed) rail.classList.add('pass-through')
  })
  function release() {
    pressed = false
    rail.classList.remove('pass-through')
  }
  window.addEventListener('mouseup', release, true)
  window.addEventListener('blur', release)
  root.addEventListener('wheel', event => forwardWheelToTimeline(event, feed), { passive: false })
  feed.addEventListener('scroll', scrolling)
  feed.addEventListener('scrollend', settled)
  const observer = new ResizeObserver(schedule)
  observer.observe(feed)
  observer.observe(messages)
  return { update, revealRow, navigating: () => navigating }
}
