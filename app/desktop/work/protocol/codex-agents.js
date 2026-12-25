// One independent conversation per linked child. A V2 turn can start before
// the parent announces it. Buffer its public messages until both links agree.
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { stepContent } from '../algorithms/step.js'
import { isRecord, isReference, isToken } from './rpc.js'
import { publicChildItem } from './codex-steps.js'

const limits = DESKTOP.work
const list = value => Array.isArray(value) ? value : []
let nextInvocation = 0
const create = id => ({
  id, invocation: id + '#' + (++nextInvocation), status: 'running', messages: new Map(), streams: new Map(), completed: new Set(),
})

function terminal(status) {
  if (status === 'completed') return 'completed'
  if (['failed', 'errored', 'notFound'].includes(status)) return 'failed'
  if (['cancelled', 'interrupted', 'shutdown'].includes(status)) return 'cancelled'
}

export function codexAgents(rpc, root, rootTurn) {
  const names = new Map(), children = new Map(), seen = new Set()
  const project = (item, previous, done) => publicChildItem(item, rpc.options.cwd, previous, done)
  const messageKey = (run, id) => (run.turn || 'collab') + '/' + id

  function publish(run, message) {
    if (!run.linked) return
    const name = run.name || names.get(run.id) || ''
    if (!message && run.sentStatus === run.status && run.sentName === name) return
    run.sentName = name
    run.sentStatus = run.status
    rpc.emit({ type: 'agent', agentId: run.id, invocationId: run.invocation, nativeTurnId: rootTurn, name, status: run.status,
      ...(message && { message }) })
  }

  function append(run, message) {
    if (!message) return
    // Native item IDs can repeat on a follow-up turn.
    const id = messageKey(run, message.id)
    const previous = run.messages.get(id)
    if (previous?.text === message.text && previous.status === message.status) return
    const next = { ...message, id }
    run.messages.set(id, next)
    publish(run, next)
  }

  function link(run) {
    const first = !run.linked
    run.linked = true
    children.set(run.id, run)
    publish(run)
    if (first) for (const message of run.messages.values()) publish(run, message)
  }

  function emit(item) {
    if (item.type === 'subAgentActivity') {
      const id = item.agentThreadId
      if (!isReference(id) || id === root) return
      let run = children.get(id)
      // `interacted` records an invitation, but a retained child may still
      // belong to another parent turn. Keep it provisional until scoped start.
      const provisional = item.kind === 'interacted' &&
        (!run || (run.done && (!run.verified || !run.turn || (run.linked && run.requested !== item.id))))
      if (provisional) run = create(id)
      run ??= create(id)
      if (item.kind === 'started' || item.kind === 'interacted') {
        if (run.done && run.requested && run.requested !== item.id) run = create(id)
        run.requested = item.id
        if (item.kind === 'started') run.provisional = false
      } else {
        if (item.kind === 'completed' && item.id.startsWith('subagent-completed-')) {
          const target = item.id.slice('subagent-completed-'.length)
          if (!isReference(target) || (run.turn && run.turn !== target)) return
          run.expected = target
        }
        // "completed" on the parent closes the activity. The child's own
        // turn still determines whether that work succeeded.
        if (!run.done) run.status = terminal(item.kind) ?? run.status
        run.closed = run.status !== 'running'
      }
      if (isToken(item.agentPath)) run.name = stepContent({ summary: item.agentPath }, limits).summary
      if (item.kind === 'interacted' && (provisional || run.provisional)) {
        run.provisional = true
        children.set(id, run)
        return
      }
      link(run)
      return
    }
    // Older app-servers send explicit receivers, prompts and results on a
    // parent collab call. A wait without receivers does not create a row.
    const states = isRecord(item.agentsStates) ? item.agentsStates : {}
    const receivers = new Set(list(item.receiverThreadIds))
    for (const id of new Set([...receivers, ...Object.keys(states)])) {
      if (!isReference(id) || id === root) continue
      let run = children.get(id)
      const prompt = receivers.has(id) && ['spawnAgent', 'sendInput', 'followupTask'].includes(item.tool)
      if (!run && !prompt) continue
      if (!run || (prompt && run.done && run.requested && run.requested !== item.id)) run = create(id)
      if (prompt) {
        run.legacy = true
        run.requested = item.id
      }
      const state = states[id]
      run.status = terminal(state?.status) ?? run.status
      if (run.status !== 'running') run.closed = true
      if (prompt && item.prompt && ![...run.messages.values()].some(m => m.role === 'user')) {
        const initial = project({ id: item.id, type: 'userMessage', content: [{ type: 'text', text: item.prompt }] })
        run.prompt = initial?.text
        append(run, initial)
      }
      if (state?.message && ![...run.messages.values()].some(m => m.role === 'assistant')) {
        append(run, project({ id: 'result', type: 'agentMessage', text: state.message }))
      }
      link(run)
    }
  }

  function itemEvent(run, item, done) {
    if (!isToken(item?.id) || run.completed.has(item.id)) return
    const stream = run.streams.get(item.id)
    if (done) {
      run.completed.add(item.id)
      run.streams.delete(item.id)
      if (stream && !item.text) item = { ...item, text: stream.text }
    } else if (item.type === 'agentMessage') {
      run.streams.set(item.id, { ...item, text: '' })
    }
    const message = project(item, run.messages.get(messageKey(run, item.id)), done)
    if (message?.role === 'user' && run.prompt === message.text) return
    if (message?.role === 'step' && !done) message.status = 'running'
    append(run, message)
  }

  function child({ method, params: p, id }) {
    let run = children.get(p.threadId)
    if (method === 'turn/started' && id == null) {
      const turn = p.turn?.id
      // Some older versions omit rootTurnId. An explicit parent receiver
      // binds those events. Never use an unconfirmed child for approvals.
      const rootMatches = p.turn?.rootTurnId === rootTurn
      // A provisional V2 interaction is not a receiver binding. Let only a
      // scoped start claim it; legacy parent `started` bindings remain valid.
      if (run?.provisional && !rootMatches) return false
      if (!rootMatches && !(run?.requested && p.turn?.rootTurnId === undefined)) return false
      if (run?.done && rootMatches && run.turn !== turn) run = create(p.threadId)
      if (!isReference(turn) || turn === rootTurn || seen.has(turn) || run?.turn ||
          (run?.expected && run.expected !== turn)) return false
      run ??= create(p.threadId)
      run.turn = turn
      run.verified = rootMatches || !!run.legacy
      if (rootMatches && run.provisional) {
        // Publish only after both the parent invitation and child root agree.
        run.provisional = false
        link(run)
      }
      seen.add(turn)
      children.set(p.threadId, run)
    }
    if (!run?.turn || run.done) return false
    const authorized = !!run.requested && run.verified && !run.closed
    if (method === 'mcpServer/elicitation/request' && p.turnId == null) return authorized
    if ((p.turnId ?? p.turn?.id) !== run.turn) return false
    if (id != null) return authorized
    if (method === 'item/started' || method === 'item/completed') {
      itemEvent(run, p.item, method === 'item/completed')
    } else if (method === 'item/agentMessage/delta') {
      const stream = run.streams.get(p.itemId)
      if (stream && typeof p.delta === 'string') {
        stream.text = (stream.text + p.delta).slice(0, limits.maxMessageChars)
        if (!stream.last || Date.now() - stream.last >= limits.pushDelayMs) {
          stream.last = Date.now()
          append(run, project(stream))
        }
      }
    } else if (method === 'turn/completed' && p.turn?.id === run.turn) {
      for (const item of list(p.turn.items)) itemEvent(run, item, true)
      for (const stream of run.streams.values()) append(run, project(stream))
      run.done = true
      run.status = terminal(p.turn.status) ?? run.status
      publish(run)
    }
    return authorized && !run.done
  }

  function matches(msg) {
    const { method, params: p, id } = msg
    if (!p) return false
    if (method === 'thread/started' && id == null) {
      const thread = p.thread
      const parent = thread?.parentThreadId ?? thread?.source?.subAgent?.thread_spawn?.parent_thread_id
      if (parent === root && isReference(thread.id) && isToken(thread.agentNickname)) {
        names.set(thread.id, stepContent({ summary: thread.agentNickname }, limits).summary)
        const run = children.get(thread.id)
        if (run) publish(run)
      }
      return false
    }
    if (!isReference(p.threadId) || (p.turn?.rootTurnId != null && p.turn.rootTurnId !== rootTurn) ||
        (p.rootTurnId != null && p.rootTurnId !== rootTurn) ||
        (p.turnId != null && p.turn?.id != null && p.turnId !== p.turn.id)) return false
    if (p.threadId !== root) return child(msg)
    return (method === 'mcpServer/elicitation/request' && p.turnId == null) || (p.turnId ?? p.turn?.id) === rootTurn
  }

  return { matches, emit, childTurn: id => children.get(id)?.turn }
}
