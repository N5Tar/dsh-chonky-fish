import { showComputer } from './computer.js'
import { createViewedImages } from './viewed-images.jsx'
import { imagePath } from './algorithms/viewed-images.js'
import { mountMessage } from './markdown/message.jsx'
import { element, patch, workFileLink } from './elements.js'
import { diffSummary, formatDuration, groupLabel, liveStepLabel, workingTime } from './algorithms/activity.js'

// Local paths only. Tool names, output and file paths never become markup.
const paths = {
  computer: 'M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM12 18v3m-4 0h8',
  compaction: 'M3 9h6V3M21 15h-6v6M9 9 3 3m12 12 6 6',
  command: 'M4 5.5 10.5 12 4 18.5M12 19h8',
  eye: 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  read: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8Zm0 0v5h5M9 12h6m-6 4h5',
  list: 'M3 7V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM16 16l5 5',
  edit: 'm4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1Zm10-10 4 4M13 20h8',
  reasoning: 'M9 17v-1a7 7 0 1 1 6 0v1zm1 4h4M12 17v-5l2-2m-2 2-2-2',
  plan: 'm3 6 1.5 1.5L7.5 4M11 6h10M3 12l1.5 1.5L7.5 10M11 12h10M4 18h2m5 0h10',
  mcp: 'M7 8.5 13 2.5a3.5 3.5 0 0 1 5 5l-7 7M4 12l7-7a3.5 3.5 0 0 1 5 5l-6 6a1 1 0 0 0 0 1.5l4 4M17 10l1-1a3 3 0 0 1 4 4l-6 6',
  agent: 'M13 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM2.5 20a7 6 0 0 1 14 0M16 5a3.5 3.5 0 0 1 0 6.5M17.5 14a6 6 0 0 1 4 5.7',
  web: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3q-8 9 0 18 8-9 0-18Z',
  tool: 'M14 6a6 6 0 0 0-7 7l-4 4a2.8 2.8 0 0 0 4 4l4-4a6 6 0 0 0 7-7l-4 4-4-4 4-4Z',
  group: 'm2 8 10-5 10 5-10 5Zm1 4 9 5 9-5M3 16l9 5 9-5',
  diff: 'M4 4h16v16H4ZM8 9h8m-4-3v6m-4 4h8',
  check: 'M20 6 9 17l-5-5',
  error: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v6m0 3v.3',
  arrow: 'm9 6 6 6-6 6',
  pending: 'M12 3h.1M16.5 4.2l1.9 1.4M20.5 9l.4 2.2M20.3 15.4 19 17.6M15.5 20.3l-2.2.6M9 20.5l-2-1.1M4.2 16.5 3.3 14M3.3 9.8l1-2.4M7.3 4.3l1.9-.9',
  active: 'M21 12a9 9 0 1 1-9-9',
}
export function icon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'work-glyph ' + kind)
  svg.setAttribute('aria-hidden', 'true')
  path.setAttribute('d', Object.hasOwn(paths, kind) ? paths[kind] : paths.tool)
  svg.append(path)
  return svg
}

function counts(el, { added, removed }) {
  if (added || removed) el.append(element('span', '+' + added, 'stat plus'), element('span', '−' + removed, 'stat minus'))
}

export function turnFoldRow(id, toggleFold) {
  const row = element('div', '', 'message turn-fold')
  const button = element('button', '', 'turn-fold-toggle')
  const label = element('span')
  button.type = 'button'
  button.append(label, icon('arrow'))
  button.addEventListener('click', () => toggleFold(id, button))
  row.append(button)
  return { row, update(item) {
    label.textContent = item.text
    button.setAttribute('aria-expanded', String(item.expanded))
  } }
}

export function compactionRow() {
  const row = element('article', '', 'message compaction')
  const label = element('span')
  label.setAttribute('role', 'status')
  const body = element('details'), summary = element('summary', '查看摘要'), text = element('div')
  body.append(summary, text)
  row.append(icon('compaction'), label, body)
  return { row, update(item) {
    row.dataset.status = item.status
    label.textContent = item.status === 'running' ? '正在压缩上下文' : item.status === 'completed' ? '上下文已压缩'
      : item.status === 'cancelled' ? '已停止压缩' : '上下文压缩失败'
    if (item.kind === 'compaction' && item.status === 'completed' && item.summary) label.textContent += ' ' + item.summary
    summary.textContent = item.status === 'failed' ? '查看详情' : '查看摘要'
    body.hidden = !item.text
    text.textContent = item.text || ''
  } }
}

export function workingRow() {
  const row = element('div', '', 'message work-timer')
  row.setAttribute('role', 'timer')
  let timer
  const dispose = () => clearTimeout(timer)
  return { row, dispose, update({ startedAt, text }) {
    dispose()
    function tick() {
      const value = workingTime(startedAt, Date.now())
      row.textContent = text || value.text
      if (!text && value.next) timer = setTimeout(tick, value.next)
    }
    tick()
  } }
}

export function thinkingRow() {
  const row = element('div', '', 'message activity work-line')
  const label = element('span')
  row.dataset.status = 'running'
  row.setAttribute('role', 'status')
  row.append(icon('active'), label)
  return { row, update({ text }) { label.textContent = text } }
}

export function diffHeading(summary, item, cwd) {
  const stats = diffSummary(item.text)
  const paths = stats.paths
  const pending = item.title?.startsWith('待确认')
  const label = pending || !paths.length ? item.title || '文件改动' :
    paths.length === 1 ? paths[0] : paths.length + ' 个文件改动'
  const file = element('span', label, 'work-subject')
  if (!pending && paths.length === 1) file.replaceChildren(workFileLink(label, cwd))
  file.title = paths.join('\n') || label
  summary.replaceChildren(icon('diff'), file)
  counts(summary, stats)
  summary.append(icon('arrow'))
}

function checklist(text) {
  const plan = element('div', '', 'work-plan')
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const match = /^\s*[-*] \[([ xX>])\]\s+(.+)/.exec(line)
    if (!match) { plan.append(element('div', line)); continue }
    const state = match[1] === '>' ? 'current' : match[1] === ' ' ? 'todo' : 'done'
    const row = element('div', '', 'task ' + state)
    const mark = element('span', '', 'task-mark')
    mark.setAttribute('role', 'img')
    mark.setAttribute('aria-label', { current: '进行中', done: '已完成', todo: '待办' }[state])
    if (state === 'done') mark.append(icon('check'))
    row.append(mark, element('span', match[2]))
    plan.append(row)
  }
  return plan
}

function outputPanel(item, text, cwd) {
  if (item.kind === 'plan') return checklist(text)
  if (item.kind === 'edit' && /^(--- |diff --git )/.test(text)) return patch(text, cwd)
  const panel = element('pre', '', 'work-output')
  panel.tabIndex = 0
  if (item.kind === 'command' && item.summary) {
    panel.append(element('code', item.summary, 'command-input'))
  }
  if (text) panel.append(element('samp', text))
  else if (item.kind === 'command') {
    panel.append(element('span', item.status === 'running' ? '等待命令输出…' : '无输出', 'work-muted'))
  }
  return panel
}

function stepLabel(line, item, expandable, cwd) {
  const { kind = 'tool', title, summary, status, exitCode, durationMs } = item
  const live = status === 'running', failed = status === 'failed'
  line.dataset.status = status || ''
  const image = kind === 'read' && imagePath(item)
  line.replaceChildren(icon(image ? 'eye' : kind))
  const label = element('span', '', 'work-label')
  const subject = image || (summary && summary !== title ? summary : '')
  const action = image && !failed ? (live ? '正在读取' : '已读取') : title
  if (kind !== 'reasoning' || !subject) label.append(element('span', action || '工具步骤', 'work-action'))
  if (subject) {
    const text = element('span', subject, 'work-subject')
    if (['edit', 'read', 'list'].includes(kind)) {
      text.replaceChildren()
      const files = image ? [image] : subject.split('、')
      files.forEach((path, i) => {
        if (i) text.append('、')
        text.append(workFileLink(path, cwd))
      })
    }
    label.append(text)
  }
  const time = item.startedAt ? new Date(item.startedAt).toLocaleTimeString('zh-CN', { hour12: false }) : ''
  label.title = [time, title, subject].filter(Boolean).join('  ')
  line.append(label)
  if (kind === 'computer') showComputer(item, line.firstElementChild, label.firstElementChild)
  if (kind === 'edit' && item.text) counts(line, diffSummary(item.text))
  if (live) line.append(icon('active'), element('span', '执行中', 'work-state'))
  if (failed) line.append(icon('error'), element('span', exitCode ? '退出码 ' + exitCode : '未完成', 'work-state'))
  if (!live && !failed && exitCode != null) line.append(element('span', '退出码 ' + exitCode, exitCode ? 'work-error' : 'work-exit'))
  if (durationMs > 0) line.append(element('span', formatDuration(durationMs), 'work-time'))
  if (expandable) line.append(icon('arrow'))
  else if (!live && !subject) line.append(element('span', '无详情', 'work-muted'))
}

function createStep(item, position, expandable) {
  const key = 'step:' + item.id
  const node = element(expandable ? 'details' : 'div', '', 'step')
  const line = element(expandable ? 'summary' : 'div', '', 'work-line')
  const body = element('div', '', 'work-detail')
  node.append(line)
  let current, loaded, prose, cwd, loading = false
  function updateBody() {
    if (!node.isConnected || !node.open || node.closest('[hidden]')) return
    const text = current.text ?? loaded
    if (text == null) {
      if (loading) return
      loading = true
      body.replaceChildren(element('span', '读取输出…', 'work-muted'))
      position.readStep(current.id).then(value => {
        loading = false
        if (value === null) body.replaceChildren(element('span', '无法读取输出，重新展开可重试。', 'work-muted'))
        else { loaded = value; updateBody() }
      })
      return
    }
    const previous = body.firstElementChild
    const top = previous?.scrollTop ?? 0, left = previous?.scrollLeft ?? 0
    const follow = previous && previous.scrollHeight - top - previous.clientHeight <= 4
    const rich = current.kind === 'reasoning' || (current.kind === 'plan' && !/^\s*[-*] \[[ xX>]\] /m.test(text))
    const next = rich && prose ? previous : rich ? element('div', '', 'work-prose') : outputPanel(current, text, cwd)
    if (previous !== next) {
      prose?.dispose()
      prose = null
      body.replaceChildren(next)
    }
    if (rich) {
      prose ??= mountMessage(next, { lineBreaks: true })
      prose.update({ text: text || '这一步没有返回可显示的正文。' }, current.status === 'running', cwd)
    }
    next.scrollLeft = left
    next.scrollTop = follow ? next.scrollHeight : top
  }
  if (expandable) {
    node.append(body)
    node.open = position.open.get(key) ?? (item.kind === 'plan' && item.status === 'running')
    line.addEventListener('click', event => {
      event.preventDefault()
      if (event.target.closest('a')) return
      node.open = !node.open
      position.open.set(key, node.open)
      if (node.open) updateBody()
    })
  }
  return { node, expandable, updateBody, dispose: () => prose?.dispose(), update(next, directory) {
    if (current && cwd === directory && ['status', 'title', 'summary', 'viewedImagePath', 'appId', 'text', 'kind', 'exitCode', 'durationMs'].every(k => current[k] === next[k])) return
    current = next
    cwd = directory
    node.dataset.kind = next.kind || 'tool'
    stepLabel(line, next, expandable, cwd)
    updateBody()
  } }
}

export function createActivity(position) {
  const row = element('article', '', 'message activity')
  const toggle = element('button', '', 'work-line work-toggle')
  toggle.type = 'button'
  const previewLine = element('span', '', 'work-preview')
  const previewText = element('span')
  previewLine.append(icon('reasoning'), previewText)
  const statusLine = element('span', '', 'work-progress')
  toggle.append(previewLine, statusLine)
  const list = element('div', '', 'work-list')
  row.append(toggle, list)
  const gallery = createViewedImages(row)
  const children = new Map()
  let groupKey
  function expand(open) {
    toggle.setAttribute('aria-expanded', String(open))
    list.hidden = !open
  }
  toggle.addEventListener('click', () => {
    const open = list.hidden
    position.open.set(groupKey, open)
    expand(open)
    if (open) for (const entry of children.values()) entry.updateBody()
  })
  return { row, dispose() {
    gallery.dispose()
    for (const child of children.values()) child.dispose()
  }, update({ id, steps, preview, live: active }, _streaming, cwd) {
    gallery.update(steps, cwd)
    groupKey = 'group:' + id
    const grouped = !!active || steps.length > 1
    toggle.hidden = !grouped
    row.classList.toggle('grouped', grouped)
    if (grouped) {
      previewLine.hidden = !preview
      if (previewText.textContent !== (preview || '')) previewText.textContent = preview || ''
      if (active) {
        const image = active.kind === 'read' && imagePath(active)
        const title = [active.title, image || active.summary].filter(Boolean).join(' ')
        if (toggle.dataset.status !== 'live' || statusLine.title !== title || statusLine.dataset.kind !== active.kind ||
            statusLine.dataset.appId !== (active.appId || '') || statusLine.dataset.state !== active.status) {
          const { action, subject } = liveStepLabel(active)
          toggle.dataset.status = 'live'
          statusLine.dataset.kind = active.kind
          statusLine.dataset.appId = active.appId || ''
          statusLine.dataset.state = active.status
          statusLine.title = title
          statusLine.replaceChildren(icon(image ? 'eye' : active.kind), element('span', action, 'work-action'))
          if (active.kind === 'computer') showComputer(active, statusLine.firstElementChild, statusLine.lastElementChild)
          if (subject) statusLine.append(element('span', subject, 'work-subject'))
        }
      } else {
        const live = steps.findLast(item => item.status === 'running')
        statusLine.removeAttribute('title')
        const label = live ? [live.title, live.summary].filter(Boolean).join('  ') :
          groupLabel(steps)
        const source = live ?? steps.find(step => step.kind === 'computer')
        const sourceKey = source?.kind === 'computer' ? source.appId || source.title : ''
        const status = live ? 'running' : 'completed'
        const count = steps.length + ' 步'
        if (toggle.dataset.status !== status || statusLine.dataset.source !== sourceKey ||
            toggle.querySelector('.work-subject')?.title !== label ||
            toggle.querySelector('.work-time')?.textContent !== count) {
          const subject = element('span', label, 'work-subject')
          subject.title = label
          toggle.dataset.status = status
          statusLine.dataset.source = sourceKey
          statusLine.replaceChildren(icon(source?.kind || 'group'), subject)
          if (sourceKey) showComputer(source, statusLine.firstElementChild)
          if (live) statusLine.append(icon('active'))
          statusLine.append(element('span', count, 'work-time'), icon('arrow'))
        }
      }
      expand(position.open.get(groupKey) ?? steps.some(s => position.open.get('step:' + s.id)))
    } else list.hidden = false
    let cursor = list.firstChild
    const ids = new Set()
    for (const item of steps) {
      ids.add(item.id)
      let entry = children.get(item.id)
      const canExpand = item.text === null || !!item.text || (item.kind === 'command' && !!item.summary)
      if (!entry || entry.expandable !== canExpand) {
        if (entry?.node === cursor) cursor = cursor.nextSibling
        entry?.dispose()
        entry?.node.remove()
        entry = createStep(item, position, canExpand)
        children.set(item.id, entry)
      }
      if (entry.node !== cursor) list.insertBefore(entry.node, cursor)
      cursor = entry.node.nextSibling
      entry.update(!grouped && preview ? { ...item, summary: preview } : item, cwd)
    }
    for (const [id, child] of children) if (!ids.has(id)) {
      child.dispose()
      child.node.remove()
      children.delete(id)
    }
  } }
}
