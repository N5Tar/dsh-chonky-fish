import { dismissOnBackdrop, showDialog } from '../dialog.js'
import { element } from './elements.js'
import { icon } from './activity.js'
import { duration } from './algorithms/turn-fold.js'
import { presentBackground } from './algorithms/background.js'

// The footer is inside the scrollable timeline, alongside the messages.
// Never replace the open dialog or its output nodes on every stream tick.
export function createBackgroundView(workspace, timeline) {
  const byId = id => document.getElementById(id)
  const line = byId('threadNow'), title = byId('backgroundTitle'), time = byId('backgroundElapsed')
  const details = byId('backgroundDetails'), stop = byId('stopBackground')
  const dialog = byId('backgroundDialog'), list = dialog.querySelector('.background-list')
  const cards = new Map()
  const glyph = element('span', '', 'now-icon')
  line.prepend(glyph)
  let thread, shown, timer
  function tick() {
    if (shown?.startedAt) time.textContent = duration(Math.max(1000, Date.now() - shown.startedAt))
  }
  function card(task) {
    const section = element('section'), heading = element('div'), status = element('span')
    const name = element('strong'), body = element('pre')
    const agent = task.kind === 'subagent'
    heading.append(icon(agent ? 'agent' : 'command'), name, status)
    section.append(heading, body)
    const entry = { section, name, status, body }
    if (task.kind === 'command') {
      entry.command = element('pre', '', 'background-command')
      section.insertBefore(entry.command, body)
    }
    if (agent) {
      const button = element('button', '打开子智能体', 'cf-btn is-ghost is-sm')
      button.onclick = () => {
        const current = thread.messages.find(m => m.id === task.id) ??
          { id: task.id, title: task.label, provider: thread.provider.split('.')[0], status: 'running', agentRevision: task.updatedAt }
        dialog.close()
        timeline.openAgent(details, current)
      }
      section.append(button)
    }
    return entry
  }
  function output(entry, text) {
    const { body } = entry
    const next = text || ''
    if (body.textContent === next) return
    const follow = body.scrollTop + body.clientHeight >= body.scrollHeight - 4
    body.hidden = !next
    body.textContent = next
    if (follow) body.scrollTop = body.scrollHeight
  }
  function refresh() {
    if (!dialog.open || !shown) return
    for (const [id, entry] of cards) {
      if (shown.rows.some(task => task.id === id)) continue
      cards.delete(id)
      entry.section.remove()
    }
    shown.rows.forEach((task, index) => {
      const item = thread.messages.find(m => m.id === task.id)
      const entry = cards.get(task.id) ?? card(task)
      cards.set(task.id, entry)
      if (list.children[index] !== entry.section) list.insertBefore(entry.section, list.children[index] || null)
      const name = entry.command ? '命令' : item?.summary || task.label
      const command = item?.summary || task.label
      if (entry.command && command !== entry.command.textContent) entry.command.textContent = command
      if (name !== entry.name.textContent) entry.name.textContent = name
      const baseStatus = task.awaited || ['subagent', 'background_task'].includes(task.kind) ? '等待中' : '运行中'
      entry.status.textContent = task.kind === 'command' && task.progress ? `${baseStatus} · ${task.progress}` : baseStatus
      if (task.kind === 'subagent') output(entry, task.progress)
      else if (item?.text != null) output(entry, item.text)
      else if (entry.version !== task.updatedAt) {
        entry.version = task.updatedAt
        workspace.readStep(task.id).then(text => {
          if (entry.version === task.updatedAt && cards.get(task.id) === entry) output(entry, text)
        })
      }
    })
  }
  dismissOnBackdrop(dialog)
  details.onclick = () => { showDialog(dialog, details); refresh() }
  dialog.querySelector('header button').onclick = () => dialog.close()
  dialog.addEventListener('close', () => { cards.clear(); list.replaceChildren() })
  stop.onclick = () => workspace.action(thread.backgroundHolding ? 'cancel' : 'stopBackground',
    { threadId: thread.id, turnId: thread.turnId })
  return { sync(view) {
    shown = presentBackground(view.thread)
    if ((!shown || thread?.id !== view.thread?.id) && dialog.open) dialog.close()
    thread = view.thread
    line.hidden = !shown
    if (!shown?.startedAt) { clearInterval(timer); timer = null }
    if (!shown) return
    if (glyph.dataset.command !== String(shown.command)) {
      glyph.dataset.command = String(shown.command)
      glyph.replaceChildren(icon(shown.command ? 'command' : 'pending'))
    }
    const full = [shown.title, shown.description].filter(Boolean).join('  ')
    const command = shown.rows.length === 1 && shown.rows[0].kind === 'command' ? shown.rows[0].label : ''
    if (title.title !== full || !!title.querySelector('code') !== !!command) {
      title.title = full
      if (command) title.replaceChildren(shown.title.slice(0, -command.length), element('code', command))
      else title.replaceChildren(shown.title)
      if (shown.description) title.append(element('span', '  ' + shown.description))
    }
    time.hidden = !shown.startedAt
    if (shown.startedAt) { tick(); timer ??= setInterval(tick, 1000) }
    const stopping = thread.backgroundStopping || thread.status === 'cancelling'
    stop.disabled = !view.ready || view.busy || (view.running && !thread.backgroundHolding) || stopping
    stop.textContent = stopping ? '正在停止…' : '停止'
    refresh()
  } }
}
