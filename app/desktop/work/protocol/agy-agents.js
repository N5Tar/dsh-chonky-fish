// Track agy subagents across launch (invoke_subagent / swarm) and reuse (send_message).
// ACP v1.5 omits rawOutput on invoke_subagent, so we also tail the parent's documented
// transcript.jsonl incrementally to bind child conversationId and detect completion messages.
import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { stepContent } from '../algorithms/step.js'
import { agyStep } from './agy-steps.js'
import { isReference, isToken } from './rpc.js'

const limits = DESKTOP.work
const string = value => typeof value === 'string' ? value.trim() : ''
const digest = value => createHash('sha256').update(value).digest('hex')
const body = detail => stepContent({ detail }, limits).detail
const launch = /^Run(?:ning)? (?:start_subagent|invoke_subagent)\??$/
const messageTool = /^Run(?:ning)? send_message\??$/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const embeddedId = /"conversation(?:Id|_id)"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i
const senderId = /\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi

function extractSessionId(event) {
  const direct = event.rawOutput?.conversation_id ?? event.rawOutput?.conversationId
  if (isReference(direct)) return direct
  const texts = []
  const collectBlocks = blocks => {
    if (!Array.isArray(blocks)) return
    for (const part of blocks) {
      if (part?.type === 'content' && part.content?.type === 'text' && typeof part.content.text === 'string') {
        texts.push(part.content.text)
      } else if (part?.type === 'text' && typeof part.text === 'string') {
        texts.push(part.text)
      }
    }
  }
  if (typeof event.rawOutput === 'string') texts.push(event.rawOutput)
  else if (event.rawOutput && typeof event.rawOutput === 'object') {
    for (const key of ['text', 'output', 'result']) {
      if (typeof event.rawOutput[key] === 'string') texts.push(event.rawOutput[key])
    }
    collectBlocks(event.rawOutput.content)
  }
  collectBlocks(event.content)
  for (const sample of texts) {
    const match = embeddedId.exec(sample)
    if (match && isReference(match[1])) return match[1]
  }
}

function parentTranscriptPath(rpc, parent) {
  if (rpc.options.provider !== 'agy' || !uuid.test(parent)) return null
  const dataDir = rpc.options.runtime?.env?.ANTIGRAVITY_DATA_DIR ||
    process.env.ANTIGRAVITY_DATA_DIR ||
    join(homedir(), '.gemini', 'antigravity-cli')
  return join(dataDir, 'brain', parent, '.system_generated', 'logs', 'transcript.jsonl')
}

function tasks(tool, event, parent) {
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
      asyncLaunch: true,
      name: string(input?.name) || string(input?.role),
      prompt: [string(input?.brief), string(names[index])].filter(Boolean).join('\n\n'),
    }))
  }
  if (messageTool.test(title) || tool.name === 'send_message') {
    const recipient = string(input?.Recipient ?? input?.recipient)
    if (!uuid.test(recipient) || recipient === parent) return
    return [{
      native: true,
      asyncLaunch: true,
      reused: true,
      recipient,
      name: '',
      prompt: string(input?.Message ?? input?.message),
    }]
  }
  const native = launch.test(title) || /^(invoke_subagent|start_subagent)$/.test(tool.name)
  if (!native && !/^(spawn_agent|delegate_task|subagent)$/i.test(tool.name)) return
  const list = Array.isArray(input?.Subagents) && input.Subagents.length ? input.Subagents : [input]
  return list.slice(0, limits.maxHistoryAgents).map(entry => ({
    native,
    asyncLaunch: native && list.length === 1,
    name: string(entry?.Role) || (launch.test(title) ? '' : title),
    prompt: string(entry?.Prompt),
  }))
}

// Scoped to one parent prompt. Do not route permission requests, host
// messages, reasoning, arbitrary tool payloads or guessed transcript paths.
export function agyAgents(rpc) {
  const parent = rpc.identity.sessionId
  const sessions = new Map(), early = new Map(), launching = new Set()
  const active = new Set(), unbound = [], seenCreated = new Set()
  const transcriptPath = parentTranscriptPath(rpc, parent)
  let transcriptOffset = 0
  if (transcriptPath) {
    try { transcriptOffset = statSync(transcriptPath).size } catch { transcriptOffset = 0 }
  }
  let buffered = 0, pollTimer = null, closed = false, skippingLongLine = false

  function emit(child, message, extra) {
    const { agentId, name, status } = child
    rpc.emit({
      type: 'agent', agentId, name, status,
      ...(child.session && { nativeSessionId: child.session }),
      ...extra,
      ...(message && { message }),
    })
  }
  function flushPrompt(child) {
    if (!child.prompt) return false
    const text = child.prompt
    child.prompt = ''
    emit(child, { id: 'task', role: 'user', text })
    return true
  }
  function bindSession(child, session, allowReuse = false) {
    if (!isReference(session) || session === parent || child.session) return false
    if (sessions.has(session) && !allowReuse) {
      const conflict = sessions.get(session)
      sessions.set(session, null)
      if (conflict) {
        conflict.session = ''
        emit(conflict, null, { nativeSessionId: '' })
      }
      return false
    }
    const previous = sessions.get(session)
    if (allowReuse && previous?.name && (!child.name || child.name === '子智能体')) {
      child.name = previous.name
    }
    child.session = session
    sessions.set(session, child)
    const idx = unbound.indexOf(child)
    if (idx >= 0) unbound.splice(idx, 1)
    return true
  }
  function stopPolling() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
  }
  function pollTranscript() {
    if (!transcriptPath || (!unbound.length && !active.size)) return
    const chunkSize = 512 * 1024
    const maxBytesPerPoll = 4 * 1024 * 1024
    let fd, consumed = 0
    try {
      const size = statSync(transcriptPath).size
      if (size < transcriptOffset) { transcriptOffset = 0; skippingLongLine = false }
      if (size <= transcriptOffset) return
      fd = openSync(transcriptPath, 'r')
      const buf = Buffer.allocUnsafe(Math.min(size - transcriptOffset, chunkSize))
      while (transcriptOffset < size && consumed < maxBytesPerPoll) {
        const bytesToRead = Math.min(size - transcriptOffset, buf.length)
        const bytesRead = readSync(fd, buf, 0, bytesToRead, transcriptOffset)
        if (bytesRead <= 0) break
        consumed += bytesRead
        const chunk = buf.subarray(0, bytesRead)
        if (skippingLongLine) {
          const newline = chunk.indexOf(10)
          if (newline < 0) {
            transcriptOffset += bytesRead
            continue
          }
          transcriptOffset += newline + 1
          skippingLongLine = false
          continue
        }
        const lastNewline = chunk.lastIndexOf(10)
        if (lastNewline < 0) {
          if (bytesRead === chunkSize) {
            // A single JSONL record exceeded 512 KB; skip until its terminating newline so polling never stalls.
            transcriptOffset += bytesRead
            skippingLongLine = true
            continue
          }
          break
        }
        transcriptOffset += lastNewline + 1
        const text = chunk.subarray(0, lastNewline).toString('utf8')
        for (const line of text.split('\n')) {
          if (!line.trim()) continue
          let entry
          try { entry = JSON.parse(line) } catch { continue }
          const content = typeof entry?.content === 'string' ? entry.content : ''
          if (!content) continue
          if (entry.type === 'GENERIC' && content.includes('Created the following subagent:')) {
            const match = embeddedId.exec(content)
            const id = match?.[1]
            if (!id || seenCreated.has(id)) continue
            seenCreated.add(id)
            if (unbound.length) {
              const child = unbound.shift()
              if (child && bindSession(child, id)) {
                emit(child)
                flushPrompt(child)
              }
            }
          } else if (entry.type === 'SYSTEM_MESSAGE' || entry.source === 'SYSTEM') {
            senderId.lastIndex = 0
            let m
            while ((m = senderId.exec(content))) {
              const id = m[1]
              const child = sessions.get(id)
              if (child && child.status === 'running') {
                child.status = 'completed'
                active.delete(child)
                emit(child)
              }
            }
          }
        }
      }
    } catch { /* transcript may not exist yet or be mid-write */ }
    finally { if (fd != null) try { closeSync(fd) } catch {} }
  }
  function schedulePoll(ms = 1200) {
    if (closed || !transcriptPath || (!unbound.length && !active.size)) return
    if (pollTimer) return
    pollTimer = setTimeout(() => {
      pollTimer = null
      pollTranscript()
      if (!closed && (unbound.length || active.size)) schedulePoll(1200)
    }, ms)
    pollTimer.unref?.()
  }
  function deliver(child, update) {
    flushPrompt(child)
    if (update.step) {
      const id = update.id
      const tool = child.tools.get(id) ?? { status: 'pending' }
      if (tool.status === 'completed' || tool.status === 'failed') return
      for (const key of ['name', 'kind', 'title', 'status']) {
        if (update.event[key] != null) tool[key] = update.event[key]
      }
      if (Array.isArray(update.event.locations)) {
        tool.locations = update.event.locations.slice(0, limits.maxEntries).map(({ path, line }) => ({ path, line }))
      }
      const status = ['completed', 'failed'].includes(tool.status) ? tool.status : 'running'
      child.tools.set(id, status === 'running' ? tool : { status })
      const step = agyStep(rpc.options.cwd, tool, update.event, status)
      if (!step) return
      const content = stepContent(step, limits)
      emit(child, {
        id: 'step:' + id, role: 'step', kind: step.kind, title: content.title, summary: content.summary,
        text: content.detail, status: step.status,
        ...(content.exitCode != null && { exitCode: content.exitCode }),
        ...(content.durationMs != null && { durationMs: content.durationMs }),
        ...(content.viewedImagePath && { viewedImagePath: content.viewedImagePath }),
        ...(content.appId && { appId: content.appId }),
      })
      return
    }
    const { id, text, append } = update
    const next = (append && child.lastId === id ? child.text + text : text).slice(0, limits.maxMessageChars)
    if (next === child.text && child.lastId === id) return
    child.lastId = id
    child.text = next
    emit(child, { id, role: 'assistant', text: body(next) })
  }
  function receive(session, event) {
    if (!isReference(session) || session === parent) return
    if (['tool_call', 'tool_call_update'].includes(event?.sessionUpdate) && isToken(event.toolCallId)) {
      const child = sessions.get(session)
      if (child) deliver(child, { step: true, id: event.toolCallId, event })
      return
    }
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
      const batch = tasks(tool, event, parent)
      if (!batch) return false
      tool.children = batch.map(({ name, prompt, native, asyncLaunch, reused, recipient }, index) => ({
        native,
        asyncLaunch: !!asyncLaunch,
        reused: !!reused,
        recipient: recipient || '',
        agentId: digest(JSON.stringify([parent, event.toolCallId, index])),
        name: stepContent({ title: (name || '子智能体') +
          (batch.some((other, n) => n !== index && other.name === name) ? ' ' + (index + 1) : '') }, limits).title,
        prompt: body(prompt),
        tools: new Map(),
      }))
    }
    const [child] = tool.children
    const session = child.recipient || extractSessionId(event)
    const bindable = tool.children.length === 1 && child.native
    let newlyBound = false
    if (bindable) {
      if (status === 'running' && !child.session && !isReference(session)) launching.add(child)
      else launching.delete(child)
      if (status === 'failed') {
        const idx = unbound.indexOf(child)
        if (idx >= 0) unbound.splice(idx, 1)
      } else if (isReference(session) && session !== parent && !child.session) {
        newlyBound = bindSession(child, session, child.reused)
      }
      if (child.asyncLaunch && status !== 'failed' && !child.session && !unbound.includes(child)) {
        unbound.push(child)
      }
    }
    for (const item of tool.children) {
      // invoke_subagent / send_message return immediately after queueing the child;
      // keep the child in "running" until it replies or the parent turn ends.
      const nextStatus = item.asyncLaunch && status === 'completed' ? 'running' : status
      if (item.asyncLaunch) {
        if (nextStatus === 'running') active.add(item)
        else active.delete(item)
      }
      if (item.status === nextStatus && !(item === child && newlyBound)) continue
      item.status = nextStatus
      emit(item)
    }
    if (newlyBound) {
      const queued = early.get(session) ?? []
      early.delete(session)
      if (queued.length) {
        for (const message of queued) deliver(child, message)
      } else {
        flushPrompt(child)
      }
    } else if (bindable && status !== 'failed' && child.prompt) {
      // Flush the task prompt right away so opening the drawer is never blank before transcript binding arrives.
      flushPrompt(child)
    }
    if (bindable && !launching.size) { early.clear(); buffered = 0 }
    if (unbound.length || active.size) {
      pollTranscript()
      schedulePoll(250)
    }
    return true
  }
  function close(finalStatus = 'completed') {
    if (closed) return
    closed = true
    stopPolling()
    pollTranscript()
    const terminal = finalStatus === 'completed' ? 'completed' : finalStatus === 'cancelled' ? 'cancelled' : 'failed'
    for (const child of [...active]) {
      active.delete(child)
      if (child.status === 'running') {
        child.status = terminal
        emit(child)
      }
    }
    unbound.length = 0
  }
  return { receive, observe, close, owns: id => sessions.has(id) }
}
