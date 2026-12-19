// Project app-server's public v2 items into workbench rows. Never serialize
// whole items: they may contain reasoning.content, private metadata or images.
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { stepContent, viewedImagePath } from '../algorithms/step.js'
import { projectComputer } from '../algorithms/codex-computer.js'
import { changePreview } from '../algorithms/change.js'
import { isRecord, isToken } from './rpc.js'

const limits = DESKTOP.work
const list = value => Array.isArray(value) ? value : []
const text = value => typeof value === 'string' ? value : ''
const join = (parts, separator = '\n') => parts.filter(value => text(value).trim()).join(separator)
const label = (table, key, fallback) => Object.hasOwn(table, key) ? table[key] : fallback
const headline = value => value.trim().split('\n', 1)[0].replace(/^\*\*(.+)\*\*$/, '$1')
const local = (path, cwd) => text(path).startsWith(cwd + '/') ? path.slice(cwd.length + 1) : text(path)

function command(item, cwd) {
  const actions = list(item.commandActions)
  const action = actions[0]?.type
  const shell = text(item.command)
  const parsed = actions.length === 1 && text(actions[0]?.command)
  const raw = parsed && (!shell || /^(?:\S+\/)?(?:ba|da|z|k)?sh\s+-l?c\s/.test(shell)) ? parsed : shell
  // Mixed pipelines are still commands. Don't mislabel a write as a read.
  if (actions.length && actions.every(entry => entry?.type === action)) {
    const kind = label({ read: 'read', search: 'search', listFiles: 'list' }, action)
    if (kind) {
      const objects = actions.map(entry => {
        if (kind === 'read') return local(entry.path, cwd) || text(entry.name)
        if (kind === 'list') return local(entry.path, cwd) || '.'
        return join([entry.query, local(entry.path, cwd)], ' · ')
      })
      const summary = join([...new Set(objects)], '、')
      if (summary) return { kind, title: { read: '读取文件', list: '列出目录', search: '搜索' }[kind], summary, prefix: raw,
        viewedImagePath: kind === 'read' && actions.length === 1 ? actions[0].path : undefined }
    }
  }
  return { kind: 'command', title: '执行命令', summary: raw }
}

function changesOf(changes, cwd) {
  const paths = [], patches = []
  for (const change of list(changes).filter(isRecord)) {
    const { kind, diff } = change
    const path = local(change.path, cwd)
    if (!path) continue
    const next = local(kind?.move_path, cwd) || path
    paths.push(path === next ? path : path + ' → ' + next)
    if (!text(diff)) continue
    // Codex sends the whole file for adds/deletes, and hunks for updates.
    if (kind?.type === 'add') patches.push(changePreview(path, '', diff, true))
    else if (kind?.type === 'delete') {
      patches.push(changePreview(path, diff, '', false).replace(/^\+\+\+ b\/.*$/m, '+++ /dev/null'))
    } else patches.push(/^(diff --git |--- )/.test(diff) ? diff : '--- a/' + path + '\n+++ b/' + next + '\n' + diff)
  }
  const type = changes?.length === 1 && changes[0]?.kind?.type
  return { kind: 'edit', title: label({ add: '新建文件', delete: '删除文件' }, type, '文件修改'),
    summary: paths.join('、'), output: patches.join('\n') }
}

function json(value) {
  if (value == null) return ''
  return JSON.stringify(value, (key, value) => {
    if (key === '_meta') return undefined
    if (/^(?:authorization|api[_-]?key|password|cookie|secret|(?:access[_-]?|refresh[_-]?)?token)$/i.test(key)) return '•••'
    return value
  }, 2)
}

function tool(item, previous, done) {
  // The REPL can contain scripts, screenshots, page text and private app
  // state. Project display fields before the generic tool serializer runs.
  const surface = projectComputer(item, previous, limits)
  if (surface) return surface
  const mcp = item.type === 'mcpToolCall'
  const label = {
    kind: mcp ? 'mcp' : 'tool', title: mcp ? 'MCP 工具' : '调用工具',
    summary: join([item.server || item.namespace, item.tool], ' · '),
  }
  // Some REPLs only report their surface at completion. Keep the script
  // and its progress out of live history until it is classified.
  if (!done && typeof item.arguments?.code === 'string') return { ...label, pendingScript: true }
  const result = item.result
  const content = list(mcp ? result?.content : item.contentItems)
  const output = join(content.map(part => part?.text)) || json(result?.structuredContent)
  return { ...label, prefix: json(item.arguments), output: join([item.error?.message, output], '\n\n') }
}

function search(item) {
  const action = item.action
  const query = join(list(action?.queries), '、') || text(action?.query) || text(item.query)
  const results = list(item.results).map(entry => join([entry?.title, entry?.url, entry?.snippet]))
  return {
    kind: 'web', title: label({ open_page: '打开网页', find_in_page: '页内查找' }, action?.type, '搜索网页'),
    summary: join([action?.pattern, action?.url], ' · ') || query, output: join(results, '\n\n'),
  }
}

function describe(item, cwd, previous, done = true) {
  switch (item.type) {
    case 'commandExecution': return { ...command(item, cwd), output: text(item.aggregatedOutput) }
    case 'fileChange': return changesOf(item.changes, cwd)
    case 'reasoning': return { kind: 'reasoning', title: '分析', output: join(list(item.summary), '\n\n') }
    case 'plan': return { kind: 'plan', title: '制定计划', output: text(item.text) }
    case 'mcpToolCall': case 'dynamicToolCall': return tool(item, previous, done)
    case 'webSearch': return search(item)
    case 'imageView': return { kind: 'read', title: '查看图片', summary: local(item.path, cwd), viewedImagePath: item.path }
    case 'imageGeneration': return { kind: 'tool', title: '生成图片', viewedImagePath: item.savedPath, summary: text(item.savedPath) || text(item.revisedPrompt) }
    case 'enteredReviewMode': case 'exitedReviewMode': return { kind: 'tool', title: '审阅', output: text(item.review) }
    case 'contextCompaction': return { kind: 'compaction', title: '压缩上下文' }
    case 'sleep': return { kind: 'tool', title: '等待' }
  }
}

// The same public item projection is used by the live sidebar and read-only
// history. Never read rawResponseItem, hookPrompt, or reasoning.content.
export function publicChildItem(item, cwd, previous, done) {
  if (!isToken(item?.id) || item.moderation?.moderated) return
  const mode = item.moderation?.display?.mode
  if (mode != null && mode !== 'show') return
  const id = item.id
  if (item.type === 'userMessage' || item.type === 'agentMessage') {
    const user = item.type === 'userMessage'
    if (!user && item.phase != null && !['commentary', 'final_answer'].includes(item.phase)) return
    const detail = user ? join(list(item.content).map(c => c?.type === 'text' && c.text)) : text(item.text)
    if (!detail.trim()) return
    return { id, role: user ? 'user' : 'assistant', text: stepContent({ detail }, limits).detail }
  }
  const fields = describe(item, cwd, previous, done)
  if (!fields || (['reasoning', 'plan'].includes(fields.kind) && !fields.output.trim())) return
  const { kind, prefix, output } = fields
  const { title, summary, detail, exitCode, durationMs, viewedImagePath, appId } = stepContent({
    ...fields, summary: fields.summary ?? headline(output || ''), detail: join([prefix, output], '\n\n'),
    exitCode: item.exitCode, durationMs: item.durationMs,
  }, limits)
  const failed = item.success === false || ['failed', 'declined', 'cancelled'].includes(item.status)
  return { id, role: 'step', kind, title, summary, text: detail, exitCode, durationMs,
    ...(viewedImagePath && { viewedImagePath }), ...(appId && { appId }),
    status: failed ? 'failed' : item.status === 'inProgress' ? 'running' : 'completed' }
}

function planOf({ explanation, plan }) {
  const rows = list(plan).filter(row => text(row?.step).trim())
  if (!rows.length) return
  const tasks = rows.map(row => '- [' + label({ completed: 'x', inProgress: '>' }, row.status, ' ') + '] ' + row.step)
  return {
    type: 'step', id: 'turn/plan', kind: 'plan', title: '执行计划',
    summary: text(rows.find(row => row.status === 'inProgress')?.step) || headline(text(explanation)) || rows.at(-1).step,
    detail: join([explanation, ...tasks]), status: rows.every(row => row.status === 'completed') ? 'completed' : 'running',
  }
}

const deltas = {
  'item/commandExecution/outputDelta': 'commandExecution',
  'item/plan/delta': 'plan',
  'item/reasoning/summaryTextDelta': 'reasoning',
  'item/mcpToolCall/progress': 'mcpToolCall',
}

// The command stream may be much larger than the eventual aggregatedOutput.
// Keep a bounded head and tail while the process runs, and emit complete
// snapshots at most once per UI refresh between lifecycle notifications.
function bounded(value) {
  if (value.length <= 2 * limits.maxStepChars) return value
  return value.slice(0, limits.maxStepChars) + value.slice(-limits.maxStepChars)
}

export function codexSteps(rpc, agents) {
  const active = new Map(), closed = new Set()
  let reportedDiff, fallback = '', plan
  return ({ method, params: p }) => {
    if (method === 'turn/diff/updated' && typeof p.diff === 'string') {
      if (p.diff === reportedDiff) return
      reportedDiff = p.diff
      fallback = ''
      rpc.emit({ type: 'diff', id: 'turn', text: p.diff })
      return
    }
    if (method === 'turn/plan/updated') {
      plan = planOf(p)
      if (plan) rpc.emit(plan)
      return
    }
    if (method === 'turn/completed') {
      if (reportedDiff === undefined && fallback) rpc.emit({ type: 'diff', id: 'turn', text: fallback })
      if (plan?.status === 'running') rpc.emit({ ...plan, status: p.turn.status === 'completed' ? 'completed' : 'failed' })
      return
    }
    const done = method === 'item/completed'
    const item = done || method === 'item/started' ? p.item :
      method === 'item/fileChange/patchUpdated' ? { id: p.itemId, type: 'fileChange', changes: p.changes } : null
    const id = item?.id ?? p.itemId
    if (!isToken(id) || closed.has(id)) return
    const row = active.get(id) ?? { output: '' }
    if (item) {
      if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') {
        if (done) closed.add(id)
        agents.emit(item)
        return
      }
      const fields = describe(item, rpc.options.cwd, row, done)
      if (!fields) return
      if (row.type && row.type !== item.type) return
      row.type = item.type
      if (rpc.options.background && item.type === 'commandExecution') {
        row.backgroundKind = 'command'
        if (isToken(item.processId)) row.processId = item.processId
      }
      if (rpc.options.background && item.type === 'dynamicToolCall' && fields.kind === 'tool' && item.arguments?.persistent !== true) {
        row.backgroundKind = 'background_task'
      }
      row.started ??= item.startedAtMs ?? p.startedAtMs
      // The final surface can correct a provisional tool or browser row.
      row.pendingScript = fields.pendingScript
      const surface = fields.kind === 'computer' || fields.kind === 'web'
      if (surface) {
        row.prefix = row.output = ''
        delete row.backgroundKind
      }
      if (fields.summary || !row.summary || surface) {
        row.appId = fields.appId
        row.kind = fields.kind
        row.title = fields.title
        row.summary = fields.summary
        row.viewedImagePath = viewedImagePath(fields.viewedImagePath, limits)
      }
      if (fields.prefix) row.prefix = bounded(fields.prefix)
      if (fields.output) row.output = row.kind === 'edit' ? fields.output : bounded(fields.output)
      if (done) {
        active.delete(id)
        closed.add(id)
      } else active.set(id, row)
    } else {
      const type = label(deltas, method)
      if (type === 'mcpToolCall' && (row.kind !== 'mcp' || row.pendingScript)) return
      const chunk = type === 'mcpToolCall' ? text(p.message) : text(p.delta)
      if (!type || !chunk || row.type && row.type !== type) return
      if (!row.type) {
        Object.assign(row, describe({ type }, rpc.options.cwd), { type })
        active.set(id, row)
      }
      const separate = type === 'mcpToolCall' || type === 'reasoning' && p.summaryIndex !== row.index
      row.index = p.summaryIndex
      row.output = bounded(row.output + (row.output && separate ? '\n\n' : '') + chunk)
      if (row.last != null && Date.now() - row.last < limits.pushDelayMs) return
      row.last = Date.now()
    }
    if ((row.kind === 'reasoning' || row.kind === 'plan') && !row.output.trim()) return
    const failed = item?.success === false || ['failed', 'declined', 'cancelled'].includes(item?.status)
    const end = item?.completedAtMs ?? p.completedAtMs
    const durationMs = item?.durationMs ?? (Number.isFinite(row.started) && Number.isFinite(end) ? end - row.started : null)
    const detail = join([row.prefix, row.output], '\n\n')
    const step = {
      type: 'step', id, kind: row.kind, title: row.title,
      status: !done ? 'running' : failed ? 'failed' : 'completed',
      summary: row.summary ?? headline(row.output), detail,
      ...(row.backgroundKind && { backgroundKind: row.backgroundKind, processId: row.processId }),
      ...(row.appId && { appId: row.appId }),
      ...(row.viewedImagePath && { viewedImagePath: row.viewedImagePath }),
      ...(Number.isInteger(item?.exitCode) && { exitCode: item.exitCode }),
      ...(Number.isFinite(durationMs) && durationMs >= 0 && { durationMs }),
    }
    rpc.emit(step)
    if (done && !failed && reportedDiff === undefined && row.kind === 'edit' && row.output) {
      fallback = join([fallback, row.output])
      if (fallback.length > limits.maxMessageChars) {
        fallback = fallback.slice(0, limits.maxMessageChars).toWellFormed() + '\n… 部分差异已省略 …'
      }
    }
  }
}
