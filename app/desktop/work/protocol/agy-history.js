// Read an agy child conversation via standard ACP v1 session/load.
// Strictly read-only: never prompts, approves, or follows unverified cwds.
import { sameDirectory } from '../project.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { stepContent } from '../algorithms/step.js'
import { agyStep } from './agy-steps.js'
import { isRecord, isReference, isToken } from './rpc.js'

const limits = DESKTOP.work
const body = detail => stepContent({ detail }, limits).detail

function textBlocks(event, chunk) {
  const blocks = chunk ? [event.content] : event.content
  if (!Array.isArray(blocks)) return ''
  return blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
}

export async function readAgyAgentHistory(rpc) {
  const { childSessionId, childId, cwd, name, status: recordedStatus, turnStatus } = rpc.options
  const empty = { status: 'completed', agents: [] }
  if (!isReference(childSessionId) || typeof cwd !== 'string' || !cwd) return empty
  const hello = await rpc.setup('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'chonkyfish_work', title: '大肥鱼工作台', version: '1.0.0' },
    clientCapabilities: {},
  })
  const caps = hello.agentCapabilities ?? {}
  if (hello.protocolVersion !== 1 || (caps.loadSession !== true && !isRecord(caps.sessionCapabilities?.load))) {
    return empty
  }
  rpc.setupDeadline('加载子会话超时（session/load）。')
  const loadId = rpc.send('session/load', { sessionId: childSessionId, cwd, mcpServers: [] })
  const items = [], tools = new Map(), stepIndex = new Map()
  const visibleKinds = new Set(['user_message', 'user_message_chunk', 'agent_message', 'agent_message_chunk', 'tool_call', 'tool_call_update'])
  let current = null, events = 0, frames = 0, truncated = false, streamTruncated = false
  function closeMessage() {
    if (!current) return
    const text = body(current.text)
    if (text) items.push({ role: current.role, text })
    current = null
  }
  function pushText(role, text, chunk, messageId) {
    if (!text) return
    const key = isToken(messageId) ? messageId : null
    if (current && current.role === role && (key ? current.key === key : chunk)) {
      current.text = (chunk ? current.text + text : text).slice(0, limits.maxMessageChars)
    } else {
      closeMessage()
      current = { role, key, text: text.slice(0, limits.maxMessageChars) }
    }
  }
  for (;;) {
    const msg = await rpc.next()
    if (msg.method) {
      if (msg.id != null) { rpc.unsupported(msg); continue }
      if (msg.method !== 'session/update' || msg.params?.sessionId !== childSessionId) continue
      const event = msg.params?.update
      const kind = event?.sessionUpdate
      if (++frames > limits.maxTurnEvents * 20) { truncated = streamTruncated = true; continue }
      if (!visibleKinds.has(kind)) continue
      if (++events > limits.maxTurnEvents) { truncated = streamTruncated = true; continue }
      if (kind === 'user_message' || kind === 'user_message_chunk') {
        const chunk = kind === 'user_message_chunk'
        pushText('user', textBlocks(event, chunk), chunk, event.messageId)
      } else if (kind === 'agent_message' || kind === 'agent_message_chunk') {
        const chunk = kind === 'agent_message_chunk'
        pushText('assistant', textBlocks(event, chunk), chunk, event.messageId)
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        const id = event.toolCallId
        if (!isToken(id)) continue
        closeMessage()
        const tool = tools.get(id) ?? { status: 'pending' }
        for (const field of ['name', 'kind', 'title', 'status']) {
          if (event[field] != null) tool[field] = event[field]
        }
        if (event._meta?.is_mcp_tool_call === true) tool.mcp = true
        if (Array.isArray(event.locations)) {
          tool.locations = event.locations.slice(0, limits.maxEntries).map(({ path, line }) => ({ path, line }))
        }
        const stepStatus = ['completed', 'failed'].includes(tool.status) ? tool.status : 'running'
        tools.set(id, tool)
        const step = agyStep(cwd, tool, event, stepStatus)
        if (!step) continue
        const content = stepContent(step, limits)
        const entry = {
          role: 'step', kind: step.kind, title: content.title, summary: content.summary,
          text: content.detail, status: step.status,
          ...(content.exitCode != null && { exitCode: content.exitCode }),
          ...(content.durationMs != null && { durationMs: content.durationMs }),
          ...(content.viewedImagePath && { viewedImagePath: content.viewedImagePath }),
          ...(content.appId && { appId: content.appId }),
        }
        if (stepIndex.has(id)) items[stepIndex.get(id)] = entry
        else { stepIndex.set(id, items.length); items.push(entry) }
      }
      continue
    }
    if (msg.id !== loadId) continue
    if (msg.error || !isRecord(msg.result)) return empty
    if (msg.result.cwd != null && !sameDirectory(msg.result.cwd, cwd)) return empty
    break
  }
  closeMessage()
  const anyRunningTool = !streamTruncated && [...tools.values()].some(t => !['completed', 'failed'].includes(t.status))
  const lastRole = items.at(-1)?.role
  const status = turnStatus === 'running' && (anyRunningTool || (!recordedStatus && lastRole !== 'assistant'))
    ? 'running'
    : (recordedStatus || 'completed')
  const visible = items.length > limits.historyRows ? items.slice(-limits.historyRows) : items
  if (items.length > limits.historyRows) truncated = true
  return {
    status: 'completed',
    agents: [{ id: childId || childSessionId, name: name || '子智能体', status, messages: visible, truncated }],
  }
}
