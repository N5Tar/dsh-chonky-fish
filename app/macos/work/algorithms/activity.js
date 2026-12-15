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
  const groups = new Map()
  let current
  for (const message of messages) {
    if (message.role === 'user') groups.delete(message.turnId)
    if (message.role === 'step' && message.title === '分析' && message.text === '' && !message.kind) continue
    if (message.role === 'agent') {
      // A child remains one link as its status, tools and replies change.
      // Legacy contact/wait rows all resolve through a single parent lookup.
      current = null
      const key = message.turnId
      if (!groups.has(key)) {
        const row = { role: 'agents', id: message.id, turnId: key, provider: message.provider, agents: [] }
        groups.set(key, row)
        rows.push(row)
      }
      const group = groups.get(key)
      if (!message.agentHistory || !group.agents.length) group.agents.push(message)
      else if (!group.agents[0].summary && message.summary) group.agents[0] = message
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
  if (['starting', 'running'].includes(thread?.status) && messages.length && messages.at(-1).role !== 'assistant') {
    // Only preview the latest uninterrupted activity, never an earlier response.
    if (current && current.turnId === thread.turnId) {
      const latest = current.steps.findLast(step => step.kind === 'reasoning' && (step.text || step.summary))
      if (latest) current.preview = liveThoughtLine((latest.text || latest.summary).slice(0, __THOUGHT_PREVIEW_CHARS__).toWellFormed())
    }
    if (!messages.some(item => (item.role === 'step' || item.role === 'agent') && item.status === 'running')) {
      rows.push({ role: 'working', id: 'working/' + thread.turnId,
        text: thread.status === 'starting' ? '正在启动执行器' : '正在处理' })
    }
  }
  return rows
}

const counts = {
  read: n => '读取 ' + n + ' 次', list: n => '查看目录 ' + n + ' 次', search: n => '搜索 ' + n + ' 次',
  command: n => '执行 ' + n + ' 条命令', edit: n => '编辑 ' + n + ' 次', web: n => '浏览网页 ' + n + ' 次',
  reasoning: n => '分析 ' + n + ' 次',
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
