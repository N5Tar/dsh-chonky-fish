import { element } from './elements.js'
import { icon } from './activity.js'

const byId = id => document.getElementById(id)
const label = { completed: '已完成', failed: '未完成', cancelled: '已停止', running: '执行中', unknown: '状态待核实' }
const nameOf = item => item.agentHistory ? item.summary || '子智能体' : item.title || '子智能体'
const display = name => name.replace(/^\/root\//, '') || name
const statusOf = item => label[item.status] || ''

function line(button, name, status, count) {
  const subject = element('span', display(name), 'work-subject')
  subject.title = name
  const state = element('span', count || statusOf({ status }), 'agent-status')
  state.dataset.status = status
  button.type = 'button'
  button.className = 'work-line agent-link'
  button.replaceChildren(icon('agent'), subject, state, icon('arrow'))
}

// One local parent message authorizes a read. No child id, composer or
// session-control callback is available in the side pane.
export function createAgentView(read, renderChild, providers, onOpen) {
  const pane = byId('agentPane'), feed = byId('agentFeed'), closeButton = byId('closeAgent')
  const note = byId('agentNote'), retry = byId('retryAgent')
  let active, owner

  function close(restore = true) {
    const trigger = active?.trigger
    trigger?.removeAttribute('aria-current')
    if (active) for (const entry of active.entries.values()) entry.dispose?.()
    active = null
    pane.hidden = true
    feed.replaceChildren()
    if (restore && trigger?.isConnected) trigger.focus({ preventScroll: true })
  }

  function paint(view, agent) {
    if (active !== view) return
    byId('agentName').textContent = display(agent?.name || nameOf(view.item))
    byId('agentState').textContent = statusOf(agent || view.item)
    byId('agentState').dataset.status = agent?.status || view.item.status
    const messages = agent?.messages ?? []
    const bottom = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 24
    const top = feed.scrollTop
    const loading = agent === undefined
    const failed = agent === null
    retry.hidden = !failed
    note.textContent = loading ? '正在读取子会话…' : failed ? '无法读取子会话。' :
      !messages.length ? (agent.status === 'running' ? '等待子智能体消息…' : '执行器未提供子会话记录。') :
      agent.truncated ? '仅显示最近的消息' : ''
    note.hidden = !note.textContent
    if (agent) renderChild(feed, view, messages)
    feed.scrollTop = bottom ? feed.scrollHeight : top
  }

  async function refresh(view) {
    if (view.loading) return
    view.loading = true
    const item = view.item
    const agents = await read(item.id)
    if (view !== active) return
    view.loading = false
    if (view.item.agentRevision !== item.agentRevision || view.item.status !== item.status) return refresh(view)
    if (agents?.length && item.agentHistory) {
      if (agents.length > 1) close(false)
      view.resolveHistory(agents)
      if (agents.length > 1) return
    }
    paint(view, agents === null ? null : agents[0] ?? { status: item.status, messages: [] })
  }

  function open(trigger, item, resolveHistory, cached) {
    if (active?.trigger === trigger) return close()
    close(false)
    onOpen()
    const view = active = { item, trigger, resolveHistory, cached, entries: new Map(), open: new Map() }
    trigger.setAttribute('aria-current', 'true')
    byId('agentProvider').textContent = providers[item.provider]
    pane.hidden = false
    paint(view, cached)
    closeButton.focus({ preventScroll: true })
    if (!cached) refresh(view)
  }

  function card(position) {
    const row = element('article', '', 'message agent-group')
    const button = element('button')
    const list = element('div', '', 'agent-list')
    row.append(button, list)
    let items, key, known, signature
    function expand(value) {
      position.open.set(key, value)
      button.setAttribute('aria-expanded', String(value))
      list.hidden = !value
    }
    function draw() {
      const count = known?.length ?? items.length
      const first = items[0]
      if (count === 1) {
        line(button, known?.[0].name || nameOf(first), known?.[0].status || first.status)
        button.setAttribute('aria-controls', 'agentPane')
        button.removeAttribute('aria-expanded')
        list.hidden = true
        return
      }
      const agents = known || items
      const live = agents.filter(a => a.status === 'running').length
      const done = agents.filter(a => a.status === 'completed').length
      line(button, count + ' 个子智能体', live ? 'running' : done === count ? 'completed' : '',
        live ? live + ' 个执行中' : done + ' 个已完成')
      button.removeAttribute('aria-controls')
      if (active?.trigger === button) {
        button.removeAttribute('aria-current')
        position.open.set(key, true)
      }
      expand(position.open.get(key) ?? false)
      agents.forEach((agent, i) => {
        let entry = list.children[i]
        if (!entry) {
          entry = element('button')
          entry.setAttribute('aria-controls', 'agentPane')
          entry.addEventListener('click', () => open(entry, known ? items[0] : items[i], null, known?.[i]))
          list.append(entry)
        }
        line(entry, known ? agent.name || '子智能体' : nameOf(agent), agent.status)
        if (active && !known && active.item.id === agent.id) {
          active.trigger = entry
          entry.setAttribute('aria-current', 'true')
        }
      })
      while (list.children.length > count) list.lastChild.remove()
    }
    button.addEventListener('click', () => {
      if ((known?.length ?? items.length) > 1) return expand(list.hidden)
      open(button, items[0], agents => {
        known = agents
        if (agents.length > 1) position.open.set(key, true)
        draw()
        list.firstChild?.focus({ preventScroll: true })
      }, known?.[0])
    })
    return { row, update(group) {
      items = group.agents
      key = 'agents:' + group.id
      const next = JSON.stringify(items.map(item => [item.id, item.status, nameOf(item)]))
      if (signature !== next) { signature = next; draw() }
    } }
  }

  closeButton.addEventListener('click', () => close())
  retry.addEventListener('click', () => { if (active) { paint(active); refresh(active) } })
  return { card, close, open, sync(thread) {
    if (owner !== thread?.id) { close(false); owner = thread?.id }
    if (!active) return
    const pending = thread.background?.find(item => item.id === active.item.id)
    const next = thread.messages.find(item => item.role === 'agent' && item.id === active.item.id) ??
      (pending && { ...active.item, agentRevision: pending.updatedAt })
    if (!next) return close(false)
    if (!active.cached && (next.agentRevision !== active.item.agentRevision || next.status !== active.item.status)) {
      active.item = next
      refresh(active)
    }
  } }
}
