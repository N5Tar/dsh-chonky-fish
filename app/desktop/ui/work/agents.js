import { driverOf } from '../../work/algorithms/provider-settings.js'
import { currentLocale, t } from '../i18n.js'
import { element } from './elements.js'
import { icon } from './activity.js'

const byId = id => document.getElementById(id)
const AGENT_STATUSES = new Set(['completed', 'failed', 'cancelled', 'running', 'unknown'])
const nameOf = item => item.agentHistory ? item.summary || t('agent.defaultName') : item.title || t('agent.defaultName')
const display = name => name.replace(/^\/root\//, '') || name
const statusOf = item => AGENT_STATUSES.has(item.status) ? t('agent.status.' + item.status) : ''

function logoOf(provider, compact = false) {
  const driver = driverOf(provider || '')
  const wrap = element('span', '', compact ? 'agent-logo is-compact' : 'agent-logo')
  if (driver) wrap.dataset.driver = driver
  wrap.setAttribute('aria-hidden', 'true')
  const tpl = driver && byId('sidebar-' + driver)
  const img = tpl?.content?.firstElementChild?.cloneNode(true)
  if (img) {
    img.alt = ''
    img.width = compact ? 15 : 18
    img.height = compact ? 15 : 18
    wrap.append(img)
  } else {
    wrap.append(icon('agent'))
  }
  return wrap
}

function line(button, { name, subtitle, status, count, provider, compact = false }) {
  const subject = element('span', display(name), 'work-subject')
  subject.title = name
  const body = compact ? subject : element('span', '', 'agent-copy')
  if (!compact) {
    body.append(subject)
    if (subtitle) body.append(element('span', subtitle, 'agent-meta'))
  }
  const state = element('span', count || statusOf({ status }), 'agent-status')
  state.dataset.status = status || ''
  button.type = 'button'
  button.className = compact ? 'work-line agent-link is-child' : 'work-line agent-link is-head'
  button.replaceChildren(logoOf(provider, compact), body, state, icon('arrow'))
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
    if (active) {
      clearTimeout(active.poll)
      for (const entry of active.entries.values()) entry.dispose?.()
    }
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
    note.textContent = loading ? t('agent.loading') : failed ? t('agent.loadFailed') :
      !messages.length ? (agent.status === 'running' ? t('agent.waitingMessages') : t('agent.noHistory')) :
      agent.truncated ? t('agent.truncated') : ''
    note.hidden = !note.textContent
    if (agent) renderChild(feed, view, messages)
    feed.scrollTop = bottom ? feed.scrollHeight : top
  }

  async function refresh(view) {
    if (view.loading) return
    clearTimeout(view.poll)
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
    const resolved = agents === null ? null : agents[0] ?? { status: item.status, messages: [] }
    paint(view, resolved)
    if (resolved?.status === 'running' && !item.agentInstanceId && item.provider?.split('.')[0] === 'agy') {
      view.poll = setTimeout(() => { if (active === view) refresh(view) }, 5000)
    }
  }

  function open(trigger, item, resolveHistory, cached) {
    if (active?.trigger === trigger) return close()
    close(false)
    onOpen()
    const view = active = { item, trigger, resolveHistory, cached, entries: new Map(), open: new Map() }
    trigger.setAttribute('aria-current', 'true')
    const provider = item.agentInstanceId || item.provider || ''
    const providerLabel = providers[provider] || providers[driverOf(provider)] || ''
    byId('agentProvider').textContent = [providerLabel, item.agentModel].filter(Boolean).join(' · ')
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
    function providerName(provider) {
      return providers[provider] || providers[driverOf(provider || '')] || ''
    }
    function draw() {
      const count = known?.length ?? items.length
      const first = items[0]
      const provider = first?.agentInstanceId || first?.provider
      const pName = providerName(provider)
      if (count === 1) {
        line(button, {
          name: known?.[0].name || nameOf(first),
          subtitle: pName ? t('agent.providerSubagent', { provider: pName }) : t('agent.defaultName'),
          status: known?.[0].status || first.status,
          provider,
        })
        button.setAttribute('aria-controls', 'agentPane')
        button.removeAttribute('aria-expanded')
        list.hidden = true
        return
      }
      const agents = known || items
      const live = agents.filter(a => a.status === 'running').length
      const done = agents.filter(a => a.status === 'completed').length
      const failed = agents.filter(a => a.status === 'failed').length
      const groupStatus = live ? 'running' : failed ? 'failed' : done === count ? 'completed' : ''
      const badge = live ? t('agent.runningCount', { count: live }) : failed ? t('agent.failedCount', { count: failed }) : t('agent.completedCount', { count: done })
      const summaryParts = [
        pName,
        live && done ? t('agent.completedCount', { count: done }) : live ? t('agent.parallelRunning') : failed && done ? t('agent.completedCount', { count: done }) : t('agent.multipleSubagents'),
      ].filter(Boolean)
      line(button, {
        name: t('agent.groupTitle', { count }),
        subtitle: summaryParts.join(' · '),
        status: groupStatus,
        count: badge,
        provider,
      })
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
        line(entry, {
          name: known ? agent.name || t('agent.defaultName') : nameOf(agent),
          status: agent.status,
          provider: agent.agentInstanceId || agent.provider || provider,
          compact: true,
        })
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
      const next = JSON.stringify([currentLocale(), items.map(item => [item.id, item.status, item.provider,
        item.agentInstanceId, item.agentModel, nameOf(item)])])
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
