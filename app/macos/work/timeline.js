import { mountMessage } from './markdown/message.jsx'
import { element, patch } from './elements.js'
import { createAgentView } from './agents.js'
import { activityRows } from './algorithms/activity.js'
import { foldTurns } from './algorithms/turn-fold.js'
import { createActivity, diffHeading, turnFoldRow, workingRow } from './activity.js'
export { element, patch } from './elements.js'

// 审批、工具和差异保持独立的原生数据通道，Markdown 仅用于对话正文。
export const get = id => document.getElementById(id)
export const providerLabel = { codex: 'Codex', agy: 'agy' }
export const statusLabel = {
  idle: '草稿', starting: '正在启动', running: '执行中', waiting: '待确认', cancelling: '停止中',
  completed: '已完成', failed: '未完成', cancelled: '已停止', unknown: '结果待核实',
}

function createRow(message, position, review) {
  if (message.role === 'turn-fold') return turnFoldRow(message.id, position.toggleFold)
  if (message.role === 'agents') return position.agentCard(position)
  if (message.role === 'activity') return createActivity(position)
  if (message.role === 'working') return workingRow()

  const user = message.role === 'user'
  const row = element('article', '', user ? 'message user' : 'message')
  if (message.role === 'system' || message.role === 'notice') {
    row.classList.add('system')
    row.setAttribute('aria-label', '工作台提示')
    return { row, update(item) { row.textContent = item.text } }
  }
  if (user) row.setAttribute('aria-label', position.item ? '委派任务' : '我')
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
  if (!user) row.setAttribute('aria-label', position.item ? '子智能体回复' : '助手回复')
  const body = element('div', '', 'body')
  row.append(body)
  return { row, ...mountMessage(body, user) }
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
    if (entry.streaming !== streaming || entry.cwd !== cwd || item.role === 'activity' || item.role === 'agents' ||
        !last || item.expanded !== last.expanded || item.text !== last.text || item.title !== last.title ||
        item.status !== last.status || item.role !== last.role) {
      entry.update(item, streaming, cwd)
      entry.streaming = streaming
      entry.cwd = cwd
      entry.message = item
    }
  }
}

export function createTimeline(render, readStep, readAgent, closeInspector) {
  const feed = get('feed'), messages = get('messages'), changes = get('changes')
  const rows = new Map(), reviewRows = new Map(), positions = new Map()
  const narrow = window.matchMedia('(max-width: 1040px)')
  const buttons = Array.from(get('layouts').querySelectorAll('button'))
  const bottom = () => feed.scrollHeight - feed.clientHeight - feed.scrollTop < 20
  let current, position, anchor, cwd

  const agents = createAgentView(readAgent, (feed, view, items) => {
    reconcile(feed, view.entries, view.item, activityRows(items), view, false, cwd)
  }, providerLabel, () => {
    closeInspector()
    if (position.layout !== 'inline') { position.layout = 'inline'; render() }
  })

  function capture() {
    if (!current) return
    if (!get('conversation').hidden && !document.body.classList.contains('draft-mode')) {
      position.bottom = bottom()
      position.scrollTop = feed.scrollTop
      anchor = messages.firstChild && { row: messages.firstChild, top: messages.firstChild.getBoundingClientRect().top }
    }
    if (!get('review').hidden) position.reviewTop = changes.scrollTop
  }

  function toggleFold(id, button) {
    const top = button.getBoundingClientRect().top
    position.open.set(id, !position.open.get(id))
    render()
    feed.scrollTop += button.getBoundingClientRect().top - top
    get('latest').hidden = bottom()
  }

  function choose(layout) {
    if (!position || get('layouts').hidden) return
    closeInspector()
    agents.close(false)
    position.layout = layout
    render()
  }

  function show(thread, threads, directory) {
    cwd = directory
    agents.sync(thread)
    const next = thread?.id
    if (next !== current) {
      current = next
      for (const entry of rows.values()) entry.dispose?.()
      rows.clear()
      reviewRows.clear()
      messages.replaceChildren()
      changes.replaceChildren()
      if (current && !positions.has(current)) {
        positions.set(current, { layout: 'inline', bottom: true, scrollTop: 0, reviewTop: 0, open: new Map(), toggleFold, readStep, agentCard: agents.card })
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
          id: 'pending/' + request.id, role: 'diff', title: '待确认 · ' + request.title, text: request.detail,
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
    get('return').textContent = full ? (thread?.status === 'waiting' ? '返回确认' : '返回对话') : '收起审阅'
    get('empty').hidden = !!items.length || !!thread?.historyTruncated
    messages.hidden = !items.length
    if (thread?.isDraft) get('latest').hidden = true
    else if (!full) {
      const visible = foldTurns(activityRows(items, thread).filter(item => layout === 'inline' || item.role !== 'diff'),
        thread?.completedTurns, position?.open)
      reconcile(messages, rows, thread, visible, position, false, cwd)
      if (anchor?.row.isConnected && messages.firstChild !== anchor.row) {
        feed.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top
      } else feed.scrollTop = position?.bottom ? feed.scrollHeight : position?.scrollTop ?? 0
      get('latest').hidden = bottom()
    }
    anchor = null
    if (layout !== 'inline') {
      reconcile(changes, reviewRows, thread, diffs, position, true)
      changes.scrollTop = position.reviewTop
    }
  }

  for (const button of buttons) button.addEventListener('click', () => choose(button.dataset.layout))
  get('return').addEventListener('click', () => choose('inline'))
  get('latest').addEventListener('click', () => { feed.scrollTop = feed.scrollHeight })
  feed.addEventListener('scroll', () => { get('latest').hidden = bottom() })
  feed.addEventListener('visualresize', event => {
    if (get('conversation').hidden) return
    // Keep a newly published dashboard's header and controls visible, even for a tall page.
    if (get('latest').hidden && event.target.closest('.message') === messages.lastElementChild) {
      const delta = event.target.getBoundingClientRect().top - feed.getBoundingClientRect().top
      if (delta > 0) feed.scrollTop += delta
    }
    get('latest').hidden = bottom()
  })
  // Local images and diagrams may finish laying out after the last text event.
  feed.addEventListener('load', event => {
    if (event.target.matches('.chat-markdown img') && get('latest').hidden && !get('conversation').hidden) {
      feed.scrollTop = feed.scrollHeight
    }
  }, true)
  narrow.addEventListener('change', () => render())
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        event.target.matches('input, textarea, select, [contenteditable]') || document.body.classList.contains('show-nav')) return
    if (/^[123]$/.test(event.key)) choose(buttons[Number(event.key) - 1].dataset.layout)
    if (event.key === 'Escape' && !get('agentPane').hidden) return agents.close()
    if (event.key === 'Escape' && !get('review').hidden) choose('inline')
  })
  return { capture, show, openAgent: agents.open }
}
