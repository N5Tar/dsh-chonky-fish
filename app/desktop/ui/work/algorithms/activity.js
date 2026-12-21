import { imagePath } from './viewed-images.js'
import { duration } from './turn-fold.js'
import { commandProgramName } from './command-program.ts'
import { liveThoughtLine } from './live-thought.ts'

// Earlier Codex rows had labels but no typed metadata or recorded output.
const oldLabels = new Map([
  ['执行命令', 'command'], ['文件修改', 'edit'], ['分析', 'reasoning'], ['搜索网页', 'web'],
  ['MCP 工具', 'mcp'], ['执行步骤', 'tool'],
])

// Group only adjacent operations from one turn. Plans, decisions, failures
// and conversation text stand on their own, even in the middle of a run.
export function activityRows(messages, thread) {
  const rows = []
  const edits = new Set()
  const legacyGroups = new Map()
  let current
  for (const message of messages) {
    if (message.role === 'user') legacyGroups.delete(message.turnId)
    if (message.role === 'step' && message.title === '分析' && message.text === '' && !message.kind) continue
    if (message.role === 'agent') {
      // Only group immediately adjacent subagents launched together. Once other
      // steps or assistant replies intervene, past subagents stay in place and
      // any new or reused subagent appears at the latest timeline position.
      current = null
      if (message.agentHistory) {
        const key = message.turnId
        if (!legacyGroups.has(key)) {
          const row = { role: 'agents', id: message.id, turnId: key, provider: message.provider, agents: [], legacy: true }
          legacyGroups.set(key, row)
          rows.push(row)
        }
        const group = legacyGroups.get(key)
        if (!group.agents.length) group.agents.push(message)
        else if (!group.agents[0].summary && message.summary) group.agents[0] = message
        continue
      }
      const previous = rows.at(-1)
      if (previous?.role === 'agents' && !previous.legacy &&
          previous.turnId === message.turnId && previous.provider === message.provider) {
        previous.agents.push(message)
      } else {
        rows.push({ role: 'agents', id: message.id, turnId: message.turnId, provider: message.provider, agents: [message] })
      }
      continue
    }
    if (message.role === 'step' && (message.kind === 'compaction' ||
        (message.provider === 'codex' && message.kind === 'tool' && message.title === '压缩上下文'))) {
      current = null
      rows.push({ ...message, role: 'compaction' })
      continue
    }
    const item = message.role === 'step' && !message.kind && !message.text && oldLabels.has(message.title)
      ? { ...message, kind: oldLabels.get(message.title) } : message
    if (item.role !== 'step') {
      // Keep distinct replies separate. Only rejoin storage fragments
      // (older stores marked both halves with an empty status).
      const previous = rows.at(-1)
      const continuation = item.status === 'continuation' || (item.status === '' && previous?.status === '')
      if (item.role === 'assistant' && continuation && item.turnId && previous?.role === 'assistant' &&
          previous.turnId === item.turnId && previous.provider === item.provider) {
        rows[rows.length - 1] = { ...previous, text: previous.text + item.text }
        continue
      }
      // A tool-level edit and the following patch may describe the same
      // change. The independent review pane always uses the original diffs.
      const edit = current?.steps.at(-1)
      if (item.role === 'diff' && edit?.kind === 'edit' && item.turnId === edit.turnId && item.text) {
        if (item.text === edit.text) continue
        if (edit.provider === 'agy' && edit.text === '' && diffSummary(item.text).paths.includes(edit.summary)) {
          current.steps[current.steps.length - 1] = { ...edit, text: item.text }
          continue
        }
      }
      current = null
      rows.push(item.role === 'diff' && edits.has(item.turnId) ? { ...item, compact: true } : item)
      continue
    }
    if (item.kind === 'edit') edits.add(item.turnId)
    const separate = !item.kind || item.kind === 'plan' || item.status === 'failed'
    if (!current || separate || item.turnId !== current.turnId || item.provider !== current.provider) {
      current = { role: 'activity', id: item.id, turnId: item.turnId, provider: item.provider, steps: [] }
      rows.push(current)
    }
    current.steps.push(item)
    if (separate) current = null
  }
  if (rows.length && thread?.turnId && ['starting', 'running', 'waiting', 'cancelling'].includes(thread.status)) {
    const tail = rows.at(-1)
    const boundary = rows.findLastIndex(row => row.role === 'user' || (row.turnId && row.turnId !== thread.turnId))
    rows.splice(boundary + 1, 0, { role: 'working', id: 'working/' + thread.turnId,
      startedAt: thread.startedAt, text: thread.preparingWorktree ? '正在准备工作树…' : '' })
    // Match T3's live row. Only the uninterrupted tail of this response can
    // own it. Keep the last successful tool visible between short calls.
    if (thread.backgroundHolding && thread.status === 'running') return rows
    const runningAgents = rows.reduce((sum, row) => sum + (row.role === 'agents' && row.turnId === thread.turnId
      ? row.agents.filter(agent => agent.status === 'running').length : 0), 0)
    if (thread.status === 'running' && current?.turnId === thread.turnId && current === tail) {
      const live = current.steps.findLast(step => step.status === 'running') ?? (runningAgents ? null : current.steps.at(-1))
      if (live) current.live = live
      const latest = current.steps.findLast(step => step.kind === 'reasoning' && (step.text || step.summary))
      if (latest) current.preview = liveThoughtLine((latest.text || latest.summary).slice(0, __THOUGHT_PREVIEW_CHARS__).toWellFormed())
    }
    if (!current?.live && !(tail.role === 'compaction' && tail.status === 'running') && !thread.preparingWorktree && thread.status !== 'waiting' &&
        (tail.role !== 'assistant' || tail.phase === 'commentary' || thread.status === 'cancelling' || runningAgents > 0)) {
      const text = thread.status === 'starting' ? '正在连接执行器' : thread.status === 'cancelling' ? '正在停止' :
        runningAgents ? '正在等待 ' + runningAgents + ' 个子智能体' : '正在思考'
      rows.push({ role: 'thinking', id: 'thinking/' + thread.turnId, text })
    }
  }
  return rows
}

// WorkingTimer uses whole elapsed seconds. Completed folds retain sub-second precision.
export function workingTime(startedAt, now) {
  const ms = now - Date.parse(startedAt)
  if (!Number.isFinite(ms)) return { text: '工作中…' }
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  return { text: '已工作 ' + (seconds < 60 ? seconds + ' 秒' : duration(seconds * 1000)), next: 1000 - Math.max(0, ms) % 1000 }
}

const actions = { read: '正在读取', edit: '正在编辑', list: '正在查看目录', search: '正在搜索',
  command: '正在运行', web: '正在浏览', reasoning: '正在分析', mcp: '正在调用', tool: '正在调用' }

export function liveStepLabel(step) {
  const { kind, summary, title, status } = step
  const image = kind === 'read' && imagePath(step)
  if (image) return { action: status === 'completed' ? '已读取' : '正在读取', subject: image }
  const action = actions[kind] ?? '正在执行'
  if (kind === 'computer') return { action: title || 'Computer Use', subject: summary || '' }
  if (kind === 'reasoning') return { action, subject: '' }
  const subject = kind === 'command' ? commandProgramName(summary || '') || '命令' : summary || title || '工具'
  return { action, subject }
}

const counts = {
  read: n => '读取 ' + n + ' 次', list: n => '查看目录 ' + n + ' 次', search: n => '搜索 ' + n + ' 次',
  command: n => '执行 ' + n + ' 条命令', edit: n => '编辑 ' + n + ' 次', web: n => '浏览网页 ' + n + ' 次',
  reasoning: n => '分析 ' + n + ' 次',
  computer: n => '操作电脑 ' + n + ' 次',
  mcp: n => '调用 MCP ' + n + ' 次', tool: n => '调用工具 ' + n + ' 次',
}

export function groupLabel(steps) {
  const tally = new Map()
  for (const { kind } of steps) {
    const key = Object.hasOwn(counts, kind) ? kind : 'tool'
    tally.set(key, (tally.get(key) || 0) + 1)
  }
  return Array.from(tally, ([kind, n]) => counts[kind](n)).join('、')
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return ms + ' ms'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s'
  return Math.floor(ms / 60000) + ' 分 ' + Math.floor(ms / 1000 % 60) + ' 秒'
}

export function diffSummary(text) {
  let added = 0, removed = 0
  const paths = new Set()
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      const next = lines[++i].slice(4).split('\t')[0]
      const path = next === '/dev/null' ? line.slice(4).split('\t')[0] : next
      if (path) paths.add(path.replace(/^[ab]\//, ''))
    } else if (line.startsWith('+')) added++
    else if (line.startsWith('-')) removed++
  }
  return { paths: [...paths], added, removed }
}
