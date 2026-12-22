import { drivers } from '../../work/drivers.js'
import { currentLocale, t } from '../i18n.js'
import { mountMessage } from './markdown/message.jsx'
import { element, patch } from './elements.js'
import { createTimelineMinimap } from './timeline-minimap.js'
import { createAgentView } from './agents.js'
import { responseRows, responseOpening, responseOpacity } from './algorithms/response.js'
import { resolveAssistantCitationRange } from './algorithms/assistant-selection.ts'
import { selectionToolbar } from './selection-toolbar.js'
import { activityRows } from './algorithms/activity.js'
import { minimapViewport } from './algorithms/timeline-minimap.ts'
import { foldTurns } from './algorithms/turn-fold.js'
import { forkRows } from './algorithms/fork-rows.js'
import { forkDivider } from './fork-divider.jsx'
import { createActivity, compactionRow, diffHeading, turnFoldRow, workingRow, thinkingRow } from './activity.js'
export { element, patch } from './elements.js'

// 审批、工具和差异保持独立的原生数据通道，Markdown 仅用于对话正文。
export const get = id => document.getElementById(id)
export const providerLabel = Object.fromEntries(Object.entries(drivers).map(([id, d]) => [id, d.label || d.name]))
const STATUS_KEYS = new Set([
  'idle', 'starting', 'running', 'waiting', 'cancelling',
  'background', 'completed', 'failed', 'cancelled', 'unknown',
])
export const statusLabel = new Proxy({}, {
  get(_target, prop) {
    return typeof prop === 'string' && STATUS_KEYS.has(prop) ? t('status.' + prop) : undefined
  },
})

function createRow(message, position, review) {
  if (message.role === 'fork' || message.role === 'fork-handoff') return forkDivider(position.responses.openThread)
  if (message.role === 'turn-fold') return turnFoldRow(message.id, position.toggleFold)
  if (message.role === 'agents') return position.agentCard(position)
  if (message.role === 'activity') return createActivity(position)
  if (message.role === 'compaction') return compactionRow()
  if (message.role === 'working') return workingRow()
  if (message.role === 'thinking') return thinkingRow()

  const user = message.role === 'user'
  const row = element('article', '', user ? 'message user' : 'message')
  if (message.role === 'system' || message.role === 'notice') {
    row.classList.add('system')
    row.setAttribute('aria-label', t('timeline.systemNotice'))
    return { row, update(item) { row.setAttribute('aria-label', t('timeline.systemNotice')); row.textContent = item.text } }
  }
  if (user) row.setAttribute('aria-label', position.item ? t('timeline.delegatedTask') : t('timeline.me'))
  if (message.role === 'diff') {
    const details = element('details', '', 'change')
    const key = (review ? 'review:' : 'chat:') + message.id
    details.open = position.open.get(key) ?? (review || !message.compact)
    details.addEventListener('toggle', () => position.open.set(key, details.open))
    const summary = element('summary')
    const body = element('div')
    details.append(summary, body)
    row.append(details)
    return { row, update(item, _streaming, cwd) {
      diffHeading(summary, item, cwd)
      const previous = body.firstElementChild
      const top = previous?.scrollTop, left = previous?.scrollLeft
      const next = patch(item.text, cwd)
      body.replaceChildren(next)
      if (previous) {
        next.scrollTop = top
        next.scrollLeft = left
      }
    } }
  }
  if (!user) row.setAttribute('aria-label', position.item ? t('timeline.subagentReply') : t('timeline.assistantReply'))
  const mounted = mountMessage(row, { actions: position.responses })
  return {
    row,
    update(item, streaming, cwd) {
      row.setAttribute('aria-label', user
        ? (position.item ? t('timeline.delegatedTask') : t('timeline.me'))
        : (position.item ? t('timeline.subagentReply') : t('timeline.assistantReply')))
      mounted.update(item, streaming, cwd)
    },
    dispose: mounted.dispose,
  }
}

// 只更新变化的行。工作进程回放完整快照时，阅读位置、文本选区和折叠状态保持不变。
function reconcile(container, entries, thread, messages, position, review, cwd) {
  // Remove folded rows first so the final reply and its frames stay attached.
  const ids = new Set(messages.map(item => item.id))
  for (const [id, entry] of entries) {
    if (ids.has(id)) continue
    entry.dispose?.()
    entry.row.remove()
    entries.delete(id)
  }
  let node = container.firstChild
  const locale = currentLocale()
  const live = ['starting', 'running', 'cancelling'].includes(thread?.status)
  for (const item of messages) {
    let entry = entries.get(item.id)
    const last = entry?.message
    const streaming = live && item.role === 'assistant' && item === messages.at(-1)
    if (!last || item.role !== last.role) {
      if (entry?.row === node) node = node.nextSibling
      entry?.dispose?.()
      entry?.row.remove()
      entry = createRow(item, position, review)
      entries.set(item.id, entry)
    }
    if (entry.row !== node) container.insertBefore(entry.row, node)
    node = entry.row.nextSibling
    if (entry.locale !== locale || entry.streaming !== streaming || entry.cwd !== cwd || item.role === 'activity' || item.role === 'agents' ||
        item.issue?.id !== last?.issue?.id || item.issue?.title !== last?.issue?.title ||
        (item.role === 'fork-handoff' && (item.from.label !== last?.from?.label || item.to.label !== last?.to?.label ||
          item.from.name !== last?.from?.name || item.to.name !== last?.to?.name)) ||
        !last || item.startedAt !== last.startedAt || item.expanded !== last.expanded || item.text !== last.text || item.title !== last.title ||
        item.retry !== last.retry || item.completedAt !== last.completedAt || item.hideMeta !== last.hideMeta || item.forkable !== last.forkable || item.forking !== last.forking ||
        item.status !== last.status || item.role !== last.role) {
      const restoreSelection = last && item.role === 'assistant' && (streaming || entry.streaming || item.text !== last.text)
        ? position.toolbar?.beforeUpdate(entry.row) : null
      entry.update(item, streaming, cwd)
      restoreSelection?.()
      entry.locale = locale
      entry.streaming = streaming
      entry.cwd = cwd
      entry.message = item
    }
  }
}

// WKWebView 的原生选区会填满跨行的块间空白。只替换绘制，拖选和复制仍使用原生 Range。
function trackTimelineSelection(views) {
  if (!window.Highlight || !CSS.highlights || !CSS.supports('selector(::highlight(work-text))')) return
  document.addEventListener('selectionchange', () => {
    const selection = document.getSelection()
    const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null
    // WK also paints the gaps on ancestors when the endpoint lands in
    // the composer, a task status, or the whitespace after the last row.
    const active = !!range && views.some(view => range.intersectsNode(view))
    document.documentElement.classList.toggle('timeline-selection', active)
    if (active) CSS.highlights.set('work-text', new Highlight(range))
    else CSS.highlights.delete('work-text')
  })
}

export function createTimeline(render, readStep, readAgent, closeInspector, history, actions) {
  const feed = get('feed'), messages = get('messages'), changes = get('changes')
  trackTimelineSelection([feed, get('agentFeed'), changes, get('attention')])
  const toolbar = selectionToolbar(feed, actions.cite, actions.publish)
  const minimap = createTimelineMinimap(get('timelineMinimap'), feed, messages, history)
  const rows = new Map(), reviewRows = new Map(), positions = new Map()
  const narrow = window.matchMedia('(max-width: 1040px)')
  const buttons = Array.from(get('layouts').querySelectorAll('button'))
  const latest = get('latest')
  const bottom = () => feed.scrollHeight - feed.clientHeight - feed.scrollTop < 20
  let current, position, cwd, visible = [], restored = false

  const agents = createAgentView(readAgent, (feed, view, items) => {
    reconcile(feed, view.entries, view.item, activityRows(items), view, false, cwd)
  }, providerLabel, () => {
    closeInspector()
    if (position.layout !== 'inline') { position.layout = 'inline'; render() }
  })

  function remember() {
    if (!position || !feed.clientHeight) return
    position.anchor = null
    position.scrollTop = feed.scrollTop
    position.bottom = bottom()
    latest.hidden = position.bottom
  }

  // WebKit can deliver a scroll event after the next layout or thread switch.
  // A taller reply alone must not be mistaken for scrolling away from the end.
  function trackScroll() {
    if (restored && feed.scrollTop !== position.scrollTop) remember()
  }

  function capture() {
    if (!position) return
    if (changes.clientHeight) position.reviewTop = changes.scrollTop
    if (!restored || !feed.clientHeight) return
    trackScroll()
    // Only store the message ID and its offset, never a detached DOM node.
    if (position.bottom || position.anchor || !visible.length) return
    const viewport = feed.getBoundingClientRect()
    const rect = i => messages.children[i].getBoundingClientRect()
    const { start } = minimapViewport(visible.length, rect, viewport)
    if (visible[start]) position.anchor = { id: visible[start].id, offset: rect(start).top - viewport.top }
  }

  function restore() {
    // A maximized inspector hides the feed. Its scrollTop still belongs to
    // the previous thread until we can lay out and restore the new one.
    if (!position || !feed.clientHeight) return
    restored = true
    if (minimap.navigating()) return
    const row = position.anchor && rows.get(position.anchor.id)?.row
    if (row) {
      const offset = row.getBoundingClientRect().top - feed.getBoundingClientRect().top
      feed.scrollTop += offset - position.anchor.offset
      position.scrollTop = feed.scrollTop
      latest.hidden = bottom()
      return
    }
    if (position.bottom) {
      // Let output continue below the user's selection without moving the
      // highlighted words and toolbar out from under the pointer.
      if (toolbar.selecting) { latest.hidden = bottom(); return }
      return toEnd()
    }
    if (feed.scrollTop !== position.scrollTop) feed.scrollTop = position.scrollTop
    remember()
  }

  function toggleFold(id, button) {
    const top = button.getBoundingClientRect().top
    position.open.set(id, !position.open.get(id))
    render()
    feed.scrollTop += button.getBoundingClientRect().top - top
    remember()
  }

  function choose(layout) {
    if (!position || get('layouts').hidden) return
    closeInspector()
    agents.close(false)
    position.layout = layout
    render()
  }

  let citation, clearHighlight, conversation
  async function reveal(reference) {
    const { messageId } = reference
    citation?.abort()
    clearHighlight?.()
    citation = new AbortController()
    const { signal } = citation
    if (!rows.has(messageId) && conversation?.historyTruncated &&
        !conversation.messages.some(m => m.id === messageId)) {
      if (!await history.loadThrough(messageId, signal) || signal.aborted) return
    }
    if (!rows.has(messageId)) {
      // An older version may have kept a different reply outside the fold.
      const item = conversation?.messages.find(m => m.id === messageId)
      if (!item || item.role !== 'assistant') return
      for (const row of visible) {
        if (row.role === 'turn-fold' && row.id.split('/')[1] === item.turnId) position.open.set(row.id, true)
      }
      render()
    }
    const row = rows.get(messageId)?.row
    const body = row?.querySelector('.chat-markdown')
    if (!body) return
    const range = reference.version === 1 ? resolveAssistantCitationRange(body, reference) : responseOpening(body).range
    // A long answer can span many screens. Scroll nested code/table panes too.
    if (reference.version === 1 && range) {
      const start = range.startContainer
      for (let node = start.parentElement; node && node !== feed; node = node.parentElement) {
        if (node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight) continue
        const target = range.getClientRects()[0], bounds = node.getBoundingClientRect()
        if (!target) break
        if (target.left < bounds.left || target.left >= bounds.right) node.scrollLeft += target.left - bounds.left
        if (target.top < bounds.top || target.bottom > bounds.bottom) node.scrollTop += target.top - bounds.top
      }
    }
    minimap.revealRow(reference.version === 1 && range ? range : row)
    if (CSS.highlights && window.Highlight && range && !range.collapsed) CSS.highlights.set('fish-response', new Highlight(range))
    else body.classList.add('revealed-response')
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const start = performance.now()
    let frame
    function pulse(now) {
      const opacity = responseOpacity(now - start, reduced)
      if (!opacity || !body.isConnected) return clearHighlight()
      body.style.setProperty('--reply-opacity', opacity)
      frame = requestAnimationFrame(pulse)
    }
    clearHighlight = () => {
      cancelAnimationFrame(frame)
      CSS.highlights?.delete('fish-response')
      body.classList.remove('revealed-response')
      body.style.removeProperty('--reply-opacity')
      clearHighlight = null
    }
    frame = requestAnimationFrame(pulse)
  }

  function show(thread, state, directory, forking, canRetry) {
    const { threads } = state
    conversation = thread
    restored = false
    cwd = directory
    agents.sync(thread)
    const next = thread?.id
    if (next !== current) {
      if (current) toolbar.dismiss()
      citation?.abort()
      clearHighlight?.()
      if (position) position.previousTail = visible.at(-1)?.id
      visible = []
      minimap.update([])
      current = next
      for (const entry of rows.values()) entry.dispose?.()
      rows.clear()
      reviewRows.clear()
      messages.replaceChildren()
      changes.replaceChildren()
      if (current && !positions.has(current)) {
        positions.set(current, { layout: 'inline', bottom: true, scrollTop: 0, reviewTop: 0, open: new Map(), toggleFold, readStep, toolbar, agentCard: agents.card, responses: { ...actions, reveal } })
      }
      position = positions.get(current)
    }
    for (const id of positions.keys()) if (id !== current && !threads.some(t => t.id === id)) positions.delete(id)
    const items = thread?.messages || []
    const diffs = items.filter(item => item.role === 'diff')
    // 审批前也可以并排查看拟议改动。它们仅来自当前待决请求，不混入历史记录。
    if (thread?.status === 'waiting') {
      for (const request of thread.approvals || []) {
        if (request.detail?.startsWith('--- ')) diffs.push({
          id: 'pending/' + request.id, role: 'diff', title: t('review.pendingPrefix', { title: request.title }), text: request.detail,
        })
      }
    }
    const layout = diffs.length ? position.layout : 'inline'
    const full = layout === 'full' || (layout === 'split' && narrow.matches)
    get('layouts').hidden = !diffs.length
    for (const button of buttons) {
      const active = button.dataset.layout === (full ? 'full' : layout)
      button.hidden = narrow.matches && button.dataset.layout === 'split'
      button.classList.toggle('is-active', active)
      button.setAttribute('aria-pressed', String(active))
    }
    get('review').hidden = layout === 'inline'
    get('conversation').hidden = full
    if (full) toolbar.dismiss()
    get('return').textContent = full ? (thread?.status === 'waiting' ? t('review.returnConfirm') : t('review.returnChat')) : t('review.collapse')
    get('empty').hidden = !!items.length || !!thread?.historyTruncated
    messages.hidden = !items.length
    if (full || thread?.isDraft) minimap.update([])
    if (thread?.isDraft) latest.hidden = true
    else if (!full) {
      const folded = foldTurns(responseRows(activityRows(items, thread), thread, forking, canRetry).filter(item => layout === 'inline' || item.role !== 'diff'),
        thread?.completedTurns, position?.open)
      const issue = state.issues?.find(issue => issue.threadIds.includes(next))
      visible = forkRows(folded, thread, state).map(item => issue && item.role === 'assistant' &&
        (item.forkable || (item.status !== 'continuation' && thread.completedTurns?.[item.turnId]))
        ? { ...item, issue } : item)
      reconcile(messages, rows, thread, visible, position, false, cwd)
      toolbar.syncPublication()
      restore()
      minimap.update(visible, thread)
    }
    if (layout !== 'inline') {
      reconcile(changes, reviewRows, thread, diffs, position, true)
      changes.scrollTop = position.reviewTop
    }
  }

  for (const button of buttons) button.addEventListener('click', () => choose(button.dataset.layout))
  get('return').addEventListener('click', () => choose('inline'))
  function toEnd() {
    feed.scrollTop = feed.scrollHeight
    remember()
  }
  latest.addEventListener('click', toEnd)
  feed.addEventListener('scroll', trackScroll)
  function followLayout() {
    trackScroll()
    restore()
  }
  const resize = new ResizeObserver(followLayout)
  resize.observe(feed)
  resize.observe(messages)
  feed.addEventListener('visualresize', event => {
    if (!restored || !feed.clientHeight) return
    if (position.previousTail === visible.at(-1)?.id || event.target.closest('.message') !== messages.lastElementChild) return followLayout()
    trackScroll()
    // Keep a newly published dashboard's header and controls visible, even for a tall page.
    if (position.bottom) {
      const delta = event.target.getBoundingClientRect().top - feed.getBoundingClientRect().top
      if (delta > 0) feed.scrollTop += delta
    }
    remember()
  })
  // Local images and diagrams may finish laying out after the last text event.
  feed.addEventListener('load', event => {
    if (event.target.matches('.chat-markdown img, .viewed-images img')) followLayout()
  }, true)
  narrow.addEventListener('change', () => render())
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        event.target.matches('input, textarea, select, [contenteditable]') || document.body.classList.contains('show-nav')) return
    if (document.querySelector('dialog[open]') || !get('issuePage').hidden) return
    if (/^[123]$/.test(event.key)) choose(buttons[Number(event.key) - 1].dataset.layout)
    if (event.key === 'Escape' && !get('agentPane').hidden) return agents.close()
    if (event.key === 'Escape' && !get('review').hidden) choose('inline')
  })
  return { capture, show, reveal, openAgent: agents.open, dismissSelection: toolbar.dismiss }
}
