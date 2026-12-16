// Read a child conversation up to the selected turn. Never resume a thread.
import { sameDirectory } from '../project.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { stepContent } from '../algorithms/step.js'
import { initializeCodex } from './codex.js'
import { publicChildItem } from './codex-steps.js'
import { isReference, isToken } from './rpc.js'

const limits = DESKTOP.work
const read = async (rpc, threadId) => (await rpc.setup('thread/read', { threadId, includeTurns: false })).thread
const turns = (rpc, threadId) => pages(rpc, 'thread/turns/list', { threadId, itemsView: 'notLoaded' }, t => t)

async function pages(rpc, method, params, project) {
  const rows = [], cursors = new Set()
  let cursor, count = 0
  do {
    const page = await rpc.setup(method, {
      ...params, limit: limits.historyRows, sortDirection: 'asc', ...(cursor && { cursor }),
    })
    count += page.data.length
    if (count > limits.maxTurnEvents || (params.turnId && page.data.some(e => e.turnId !== params.turnId))) return []
    for (const entry of page.data) {
      const row = project(entry)
      if (row) rows.push(row)
    }
    cursor = page.nextCursor
    if (cursor && (cursors.has(cursor) || !page.data.length)) return []
    cursors.add(cursor)
  } while (cursor)
  return rows
}

function parentId(parents, { nativeTurnId, completedAt }) {
  if (nativeTurnId) return nativeTurnId
  const matches = parents.filter(t => t.status === 'completed' && Number.isFinite(t.completedAt) &&
    Math.abs(completedAt - t.completedAt * 1000) <= limits.agentHistoryClockSkewMs)
  return matches.length === 1 ? matches[0].id : null
}

// Turn summaries can omit user messages, commentary and tool calls. Fetch
// ordered items only after checking the native thread and root-turn links.
function items(rpc, threadId, turnId, parent) {
  const seen = new Set()
  return pages(rpc, 'thread/items/list', {
    threadId, turnId, ...(parent && { deferOutput: { commandExecution: true, mcpToolCall: true } }),
  }, ({ item }) => {
    if (parent) return ['subAgentActivity', 'collabAgentToolCall'].includes(item.type) && item
    const message = publicChildItem(item, rpc.options.cwd)
    if (!message || seen.has(message.id)) return
    seen.add(message.id)
    return { ...message, id: turnId + '/' + message.id }
  })
}

// v7 stored generic labels only. v8 also recorded activity times and paths.
// Never assign a child on the basis of a similar timestamp alone.
function legacyMatch(steps, activities) {
  const waits = activities.filter(i => i.tool === 'wait')
  if (steps.every(s => !s.startedAt)) {
    return waits.length > 0 && steps.length === activities.length &&
      steps.filter(s => s.title === '等待子智能体').length === waits.length &&
      steps.every(s => s.title === '等待子智能体' || s.title === '执行步骤')
  }
  return steps.some(step => activities.some(i =>
    (step.title === '等待子智能体' ? i.tool === 'wait' : i.agentPath && i.agentPath === step.summary) &&
    Number.isFinite(i.startedAtMs) && Math.abs(i.startedAtMs - step.startedAt) <= limits.agentHistoryClockSkewMs))
}

export async function readAgentHistory(rpc) {
  const { sessionId, cwd, steps = [], nativeTurnId, earlierTurns = [] } = rpc.options
  const result = { status: 'completed', agents: [] }
  if (!isReference(sessionId) || !(nativeTurnId || steps.length)) return result
  await initializeCodex(rpc)
  const root = await read(rpc, sessionId)
  if (root?.id !== sessionId || !sameDirectory(root.cwd, cwd)) return result
  const parents = !nativeTurnId || earlierTurns.length ? await turns(rpc, sessionId) : []
  const turnId = parentId(parents, rpc.options)
  if (!isReference(turnId)) return result
  // A reused child can contain work from other roots or later turns. Require
  // both a local record and the native parent's position before this turn.
  const prior = new Set()
  const index = parents.findIndex(t => t.id === turnId)
  if (index > 0 && earlierTurns.length) {
    const allowed = new Set(earlierTurns.map(record => parentId(parents, record)))
    for (const p of parents.slice(0, index)) {
      if (p.status === 'completed' && isReference(p.id) && allowed.has(p.id)) prior.add(p.id)
    }
  }
  const activities = await items(rpc, sessionId, turnId, true)
  if (!nativeTurnId && !legacyMatch(steps, activities)) return result
  const children = new Map()
  for (const item of activities) {
    const ids = item.type === 'subAgentActivity' ? [item.agentThreadId] :
      Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []
    for (const id of ids) {
      if (!isReference(id) || id === sessionId) continue
      if (!children.has(id)) children.set(id, [])
      children.get(id).push(item)
    }
  }
  if (children.size > limits.maxHistoryAgents) return result
  for (const [id, events] of children) {
    const child = await read(rpc, id)
    if (child?.id !== id || child.parentThreadId !== sessionId || !sameDirectory(child.cwd, cwd)) continue
    const finished = events.filter(e => e.kind === 'completed')
    const conversation = await turns(rpc, id)
    const linked = conversation.filter(t => t.rootTurnId === turnId && isReference(t.id) &&
      (!finished.length || finished.some(e => e.id === 'subagent-completed-' + t.id)))
    if (!linked.length) continue
    const previous = conversation.slice(0, conversation.indexOf(linked[0])).filter(t =>
      prior.has(t.rootTurnId) && isReference(t.id) && t.status === 'completed')
    const messages = []
    for (const turn of [...previous, ...linked]) messages.push(...await items(rpc, id, turn.id, false))
    const spawn = events.find(e => e.tool === 'spawnAgent' && typeof e.prompt === 'string')
    if (spawn && !messages.some(m => m.role === 'user')) {
      const prompt = publicChildItem({ type: 'userMessage', id: spawn.id, content: [{ type: 'text', text: spawn.prompt }] }, cwd)
      if (prompt) messages.unshift({ ...prompt, id: 'collab/' + prompt.id })
    }
    const label = events.find(e => isToken(e.agentPath))?.agentPath || (isToken(child.agentNickname) ? child.agentNickname : '')
    const name = stepContent({ summary: label }, limits).summary
    const state = linked.at(-1).status
    const status = state === 'interrupted' ? 'cancelled' : state === 'inProgress' ? 'running' : state
    result.agents.push({ id, name, status, messages })
  }
  return result
}
