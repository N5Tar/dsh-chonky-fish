import { promptBlocks } from './attachments.js'
// https://developers.openai.com/codex/app-server/ (v2).
import { createHash } from 'node:crypto'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { accountMismatch, authError, isRecord, isReference, isToken, ProtocolError } from './rpc.js'
import { handleCodexApproval } from './codex-approval.js'
import { codexAgents } from './codex-agents.js'
import { codexSteps } from './codex-steps.js'

function update(rpc, msg, streamed, steps) {
  const { method, params: p } = msg
  if (method === 'item/agentMessage/delta' && typeof p.delta === 'string' && p.delta && isToken(p.itemId)) {
    const previous = streamed.get(p.itemId)
    if (previous === null) return
    streamed.set(p.itemId, (previous ?? '') + p.delta)
    rpc.emit({ type: 'delta', id: p.itemId, text: p.delta })
  } else if (method === 'item/completed' && p.item?.type === 'agentMessage') {
    const { id, text } = p.item
    if (!isToken(id)) return
    const previous = streamed.get(id)
    streamed.set(id, null)
    if (previous === null) return
    const phase = p.item.delivery === 'async' ? 'async' :
      ['commentary', 'partial_answer', 'final_answer'].includes(p.item.phase) ? p.item.phase : undefined
    if (typeof text === 'string' && text && text !== previous) {
      rpc.emit({ type: 'delta', id, text, ...(phase && { phase }), ...(previous && { replace: true }) })
    } else if (previous && phase) {
      rpc.emit({ type: 'delta', id, text: '', phase })
    }
  } else steps(msg)
}

function failedTurn(error) {
  const info = error?.codexErrorInfo
  const unauthorized = info === 'unauthorized' ||
    (isRecord(info) && Object.values(info).some(value => value?.httpStatusCode === 401))
  return { status: 'failed', error: unauthorized ? authError : 'Codex 执行失败，请检查连接和登录状态。' }
}

export async function initializeCodex(rpc) {
  const hello = await rpc.setup('initialize', {
    clientInfo: { name: 'chonkyfish_work', title: '大肥鱼工作台', version: '1.0.0' },
    capabilities: { experimentalApi: true, requiredHumanApproval: true },
  })
  if (!hello.userAgent) throw new ProtocolError('Codex 握手失败。')
  rpc.notify('initialized', {})
}

// Codex advertises effort IDs per model. New CLI releases can add more.
export const isEffort = value => isReference(value) && /^[a-z][a-z0-9_-]*$/.test(value)

// Apply workbench permissions to both fresh and resumed threads. Keep local
// provider, tools, MCP servers, hooks and agent settings untouched.
export function threadParams({ sessionId, model, cwd }) {
  return {
    cwd, sandbox: 'danger-full-access', approvalPolicy: 'never',
    ...(model && { model }), ...(sessionId && { threadId: sessionId, excludeTurns: true }),
  }
}

// Do not persist email, workspace labels or credentials. API-key login and
// accounts without a stable identity cannot satisfy a previous identity pin.
function accountFingerprint(account) {
  const id = typeof account.userId === 'string' && account.userId.trim()
  const email = typeof account.email === 'string' && account.email.trim().toLowerCase()
  if (!id && !email) return
  return createHash('sha256').update(id ? 'codex:user:' + id : 'codex:email:' + email).digest('hex')
}

export async function identifyCodex(rpc) {
  if (!rpc.options.transport?.session) await initializeCodex(rpc)
  const { account, userId, requiresOpenaiAuth } = await rpc.setup('account/read', { refreshToken: false })
  if (!isToken(account?.type) && requiresOpenaiAuth !== false) throw new ProtocolError(authError)
  const accountKey = accountFingerprint({ ...account, userId: userId || account?.userId })
  if (rpc.options.accountKey && rpc.options.accountKey !== accountKey) throw new ProtocolError(accountMismatch)
  return { account, accountKey }
}

async function openThread(rpc) {
  const { sessionId, model } = rpc.options
  const { account, accountKey } = await identifyCodex(rpc)
  if (rpc.options.transport?.session) {
    const previous = rpc.options.transport.session
    rpc.session(previous.sessionId, previous.model, account?.type ?? 'local', accountKey)
    return
  }
  const params = threadParams(rpc.options)
  const result = await rpc.setup(sessionId ? 'thread/resume' : 'thread/start', params)
  if ([result.cwd, result.thread?.cwd].some(path => path != null && path !== params.cwd)) {
    throw new ProtocolError('Codex 返回的工作目录与所选项目不一致，未发送任务。')
  }
  if (!isToken(result.model) || (model && result.model !== model)) throw new ProtocolError('Codex 未确认指定模型。')
  rpc.session(result.thread?.id, result.model, account?.type ?? 'local', accountKey)
  if (rpc.options.transport) rpc.options.transport.session = rpc.identity
}

export async function codex(rpc) {
  const { effort, text, handoff } = rpc.options
  if (effort != null && effort !== '' && !isEffort(effort)) throw new ProtocolError('Codex 思考强度无效。')
  await openThread(rpc)
  const threadId = rpc.identity.sessionId
  const input = []
  if (handoff) input.push({ type: 'text', text: handoff + '\n\n' })
  input.push(...promptBlocks(text, 'codex', rpc.options))
  const context = {}
  if (rpc.options.waitInstructions) context.fish_wait = { kind: 'application', value: rpc.options.waitInstructions }
  if (rpc.options.visualInstructions) context.fish_visual = { kind: 'application', value: rpc.options.visualInstructions }
  if (rpc.options.browserInstructions) context.fish_browser = { kind: 'application', value: rpc.options.browserInstructions }
  const compact = text.trim() === '/compact'
  const id = compact ? rpc.start('thread/compact/start', { threadId }) : rpc.start('turn/start', { threadId, input, ...(effort && { effort }),
    ...(Object.keys(context).length && { additionalContext: context }) })
  rpc.deadline(DESKTOP.work.setupTimeoutMs, 'Codex 未能确认开始本轮。')
  let accepted = false, compactTurn, compacted = false
  let turnId, agents, steps, bufferedBytes = 0
  const buffered = [], streamed = new Map()
  const steers = new Set(), requests = new Map()
  function steer(clientUserMessageId, text) {
    steers.add(clientUserMessageId)
    const request = rpc.send('turn/steer', {
      threadId, expectedTurnId: turnId, clientUserMessageId, input: promptBlocks(text, 'codex', rpc.options),
    })
    requests.set(request, clientUserMessageId)
  }
  for (;;) {
    let msg = turnId && buffered.length ? buffered.shift() : await rpc.next()
    // compact/start acknowledges with {}. The turn id arrives separately,
    // and either notification may reach us first.
    if (compact && !turnId) {
      if (msg.method === 'turn/started' && msg.params?.threadId === threadId) compactTurn = msg.params.turn
      if (!msg.method && msg.id === id && !msg.error) {
        accepted = true
        if (!compactTurn) continue
      }
      if (accepted && compactTurn) msg = { id, result: { turn: compactTurn } }
    }
    if (!msg.method) {
      // An ACK can precede a Stop that drops the steer. Only a userMessage
      // recorded in this exact thread/turn proves delivery, even before ACK.
      if (requests.has(msg.id)) {
        const input = requests.get(msg.id)
        requests.delete(msg.id)
        if (msg.error && steers.delete(input)) rpc.emit({ type: 'steerFailed', id: input })
        continue
      }
      if (msg.id !== id || turnId) continue
      if (msg.error) return failedTurn(msg.error.data)
      turnId = msg.result?.turn?.id
      if (!isReference(turnId)) throw new ProtocolError('Codex 未返回有效轮次。')
      agents = codexAgents(rpc, threadId, turnId)
      steps = codexSteps(rpc, agents)
      rpc.interrupt = () => rpc.send('turn/interrupt', { threadId, turnId })
      if (rpc.signal.aborted) rpc.interrupt()
      else {
        rpc.deadline(0)
        if (!compact) rpc.options.onSteerReady?.(steer)
      }
      continue
    }
    const { params: p } = msg
    // Some versions publish events before the turn/start result. Bind only
    // to its confirmed turn id and never authorize actions against history.
    if (!turnId && (p?.threadId || msg.method === 'thread/started')) {
      bufferedBytes += Buffer.byteLength(JSON.stringify(msg))
      if (bufferedBytes > DESKTOP.work.maxFrameBytes || buffered.length >= DESKTOP.work.maxTurnEvents) {
        throw new ProtocolError('Codex 启动消息过多。')
      }
      buffered.push(msg)
      continue
    }
    if (msg.method === 'thread/tokenUsage/updated' && p?.threadId === threadId && (!p.turnId || p.turnId === turnId) && p.tokenUsage) {
      const {last,total,modelContextWindow} = p.tokenUsage
      rpc.options.onUsage?.({used:last?.totalTokens,size:modelContextWindow,total:total?.totalTokens})
    }
    if (msg.method === 'account/rateLimits/updated' && p?.rateLimits) {
      const {primary,secondary} = p.rateLimits
      rpc.options.onUsage?.({primary:primary?.usedPercent,secondary:secondary?.usedPercent})
    }
    const matches = agents?.matches(msg)
    if (handleCodexApproval(rpc, msg, matches)) continue
    if (msg.id != null) { rpc.unsupported(msg); continue }
    if (!matches || p.threadId !== threadId) continue
    if (['item/started', 'item/completed'].includes(msg.method) && p.item?.type === 'userMessage') {
      if (steers.delete(p.item.clientId)) rpc.emit({ type: 'steered', id: p.item.clientId })
      continue
    }
    if (msg.method === 'item/completed' && p.item?.type === 'contextCompaction') compacted = true
    if (msg.method === 'turn/completed' && p.turn?.id === turnId) {
      steps(msg)
      // Codex drops developer messages on compaction and sends unchanged
      // additionalContext only once. Injecting mid-turn would sample again.
      if (compacted && Object.keys(context).length && !rpc.signal.aborted) {
        const items = Object.entries(context).map(([key, entry]) => ({
          type: 'message', role: 'developer',
          content: [{ type: 'input_text', text: '<' + key + '>' + entry.value + '</' + key + '>' }],
        }))
        // Ordered before the next turn. A legacy server rejecting this request
        // cannot change the outcome of an already completed turn.
        try { rpc.send('thread/inject_items', { threadId, items }) } catch {}
      }
      if (p.turn.status === 'completed') {
        if (rpc.options.background?.items.size) retainCodexWork(rpc, threadId, turnId, agents, steps)
        return { status: 'completed' }
      }
      if (p.turn.status === 'interrupted') return { status: 'cancelled' }
      if (p.turn.status === 'failed') return failedTurn(p.turn.error)
      throw new ProtocolError('Codex 未确认本轮结果。')
    } else update(rpc, msg, streamed, steps)
  }
}

// As in CodexAdapterV2, retain only the linked children and commands, never
// another turn's text, approvals or tools. Late frames use the original parser.
function retainCodexWork(rpc, threadId, turnId, agents, steps) {
  const group = rpc.options.background
  const transport = rpc.transport
  const commands = () => [...group.items.values()].filter(t => t.native && t.kind === 'command')
  group.receive = msg => {
    const p = msg.params
    if (!p) return false
    if (p.threadId !== threadId) {
      if (!group.items.has('agent:' + p.threadId)) return false
      if ((p.rootTurnId ?? p.turn?.rootTurnId ?? turnId) !== turnId) return false
      agents.matches(msg)
      return true
    }
    if ((p.turnId ?? p.turn?.id) !== turnId) return false
    if (!agents.matches(msg)) return true
    if (p.item?.type === 'subAgentActivity' || p.item?.type === 'collabAgentToolCall' ||
        group.items.has('step:' + (p.item?.id ?? p.itemId))) steps(msg)
    return true
  }
  group.interrupt = () => {
    for (const task of commands()) {
      if (!task.processId) continue
      void transport.request('thread/backgroundTerminals/terminate', { threadId, processId: task.processId })
        .then(result => { if (result?.terminated) cancel(task) })
        .catch(() => group.close(true))
    }
    for (const task of group.items.values()) {
      if (task.kind !== 'subagent') continue
      const childTurn = agents.childTurn(task.nativeId)
      if (childTurn) void transport.request('turn/interrupt', { threadId: task.nativeId, turnId: childTurn })
    }
  }

  function cancel(task) {
    rpc.emit({ type: 'step', id: task.nativeId, kind: 'command', title: '执行命令',
      summary: task.label, detail: task.output, status: 'cancelled', discard: true })
  }

  // A missing item/completed doesn't prove a process is alive. Query once,
  // off the frame reader, only for outstanding commands, never on send.
  if (!commands().length) return
  async function reconcile() {
    let cursor
    const running = new Set()
    for (let page = 0; page < DESKTOP.work.background.maxPages; page++) {
      const result = await transport.request('thread/backgroundTerminals/list', { threadId, ...(cursor && { cursor }) })
      if (!Array.isArray(result?.data) || !group.active || group.stopping) return
      for (const terminal of result.data) {
        if (!isToken(terminal?.processId)) return
        running.add(terminal.processId)
      }
      cursor = result.nextCursor
      if (cursor == null) break
      if (!isToken(cursor) || page + 1 === DESKTOP.work.background.maxPages) return
    }
    const liveIds = new Set(running)
    for (const pending of transport.background) {
      for (const task of pending.items.values()) if (task.processId) running.delete(task.processId)
    }
    for (const task of commands()) {
      if (!task.processId && running.size) continue
      if (task.processId && liveIds.has(task.processId)) continue
      cancel(task)
    }
  }
  group.verify = () => reconcile().catch(() => group.close(true))
}
