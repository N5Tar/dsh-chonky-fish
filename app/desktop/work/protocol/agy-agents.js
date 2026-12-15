// ACP may announce a launch without a child session. Keep the task visible,
// but only a native conversation_id can bind a separate stream of messages.
import { createHash } from 'node:crypto'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { stepContent } from '../algorithms/step.js'
import { isReference, isToken } from './rpc.js'

const limits = DESKTOP.work
const string = value => typeof value === 'string' ? value.trim() : ''
const digest = value => createHash('sha256').update(value).digest('hex')
const body = detail => stepContent({ detail }, limits).detail
const launch = /^Run(?:ning)? (?:start_subagent|invoke_subagent)\??$/

function tasks(tool, event) {
  const meta = event._meta
  const input = event.rawInput
  const swarm = meta?.antigravity?.swarm
  const title = string(tool.title)
  if (swarm?.tool === 'swarm' || /^Run(?:ning)? swarm\??$/.test(title)) {
    if (string(swarm?.action ?? input?.action).toLowerCase() !== 'add') return
    const names = Array.isArray(input?.tasks) ? input.tasks : []
    const count = Math.min(limits.maxHistoryAgents, Math.max(names.length, Number.isSafeInteger(input?.n) ? input.n : 0, 1))
    return Array.from({ length: count }, (_, index) => ({
      native: true,
      name: string(input?.name) || string(input?.role),
      prompt: [string(input?.brief), string(names[index])].filter(Boolean).join('\n\n'),
    }))
  }
  const native = launch.test(title) || /^(invoke_subagent|start_subagent)$/.test(tool.name)
  if (!native && !/^(spawn_agent|delegate_task|subagent)$/i.test(tool.name)) return
  const list = Array.isArray(input?.Subagents) && input.Subagents.length ? input.Subagents : [input]
  return list.slice(0, limits.maxHistoryAgents).map(entry => ({
    native, name: string(entry?.Role) || (launch.test(title) ? '' : title),
    prompt: string(entry?.Prompt),
  }))
}

// Scoped to one parent prompt. Do not route permission requests, host
// messages, reasoning, arbitrary tool payloads or guessed transcript paths.
export function agyAgents(rpc) {
  const parent = rpc.identity.sessionId
  const sessions = new Map(), early = new Map(), launching = new Set()
  let buffered = 0
  function emit(child, message) {
    const { agentId, name, status } = child
    rpc.emit({ type: 'agent', agentId, name, status, ...(message && { message }) })
  }
  function deliver(child, { id, text, append }) {
    if (child.prompt) {
      emit(child, { id: 'task', role: 'user', text: child.prompt })
      child.prompt = ''
    }
    const next = (append && child.lastId === id ? child.text + text : text).slice(0, limits.maxMessageChars)
    if (next === child.text && child.lastId === id) return
    child.lastId = id
    child.text = next
    emit(child, { id, role: 'assistant', text: body(next) })
  }
  function receive(session, event) {
    if (!isReference(session) || session === parent) return
    const append = event?.sessionUpdate === 'agent_message_chunk'
    const blocks = append ? [event.content] : event?.sessionUpdate === 'agent_message' ? event.content : []
    if (!Array.isArray(blocks)) return
    const text = blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
    if (!text) return
    const id = isToken(event.messageId) ? digest(event.messageId) : 'reply'
    const update = { id, text, append }
    if (sessions.has(session)) {
      const child = sessions.get(session)
      if (child) deliver(child, update)
    } else if (launching.size && buffered + text.length <= limits.maxMessageChars && early.size < limits.maxEntries) {
      // Some versions deliver child text before the parent tool acknowledges its id.
      const queue = early.get(session) ?? []
      if (queue.length >= limits.historyRows) return
      queue.push(update)
      buffered += text.length
      early.set(session, queue)
    }
  }
  function observe(tool, event, status) {
    if (event._meta?.is_mcp_tool_call === true) tool.mcp = true
    if ((tool.kind && tool.kind !== 'other') || tool.mcp || /^mcp[_./:]/i.test(tool.name)) return false
    if (!tool.children) {
      const batch = tasks(tool, event)
      if (!batch) return false
      tool.children = batch.map(({ name, prompt, native }, index) => ({
        native,
        agentId: digest(JSON.stringify([parent, event.toolCallId, index])),
        name: stepContent({ title: (name || '子智能体') +
          (batch.some((other, n) => n !== index && other.name === name) ? ' ' + (index + 1) : '') }, limits).title,
        prompt: body(prompt),
      }))
    }
    for (const child of tool.children) {
      if (child.status === status) continue
      child.status = status
      emit(child)
    }
    const session = event.rawOutput?.conversation_id
    const [child] = tool.children
    if (tool.children.length !== 1 || !child.native) return true
    if (status === 'running' && !child.session && !isReference(session)) launching.add(child)
    else launching.delete(child)
    if (status !== 'failed' && isReference(session) && session !== parent) {
      if (child.session && child.session !== session) return true
      if (sessions.has(session) && sessions.get(session) !== child) {
        sessions.set(session, null)
        return true
      }
      child.session = session
      sessions.set(session, child)
      for (const message of early.get(session) ?? []) deliver(child, message)
      early.delete(session)
    }
    if (!launching.size) { early.clear(); buffered = 0 }
    return true
  }
  return { receive, observe, owns: id => sessions.has(id) }
}
