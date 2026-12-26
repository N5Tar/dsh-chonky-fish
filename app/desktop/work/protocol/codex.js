import { promptBlocks } from './attachments.js'
// https://developers.openai.com/codex/app-server/ (v2).
import { sameDirectory } from '../project.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { authError, isEffort, isRecord, isReference, isToken, ProtocolError } from './rpc.js'
import { handleCodexApproval } from './codex-approval.js'
import { handleCodexQuestion } from './questions.js'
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

// The app-server can wrap the service error as JSON in TurnError.message.
// Only use machine-readable fields. Never echo a server body into the timeline.
function unavailableModel(error) {
  let detail = error
  if (typeof error?.message === 'string' && error.message.trimStart().startsWith('{')) {
    try { detail = JSON.parse(error.message)?.error ?? error }
    catch { /* Keep the structured error if the message is not JSON. */ }
  }
  return detail?.code === 'model_not_found' || detail?.subreason === 'model_not_in_accessible_catalog'
}

function failedTurn(error) {
  const info = error?.data?.codexErrorInfo ?? error?.codexErrorInfo
  const unauthorized = info === 'unauthorized' ||
    (isRecord(info) && Object.values(info).some(value => value?.httpStatusCode === 401))
  if (unauthorized) return { status: 'failed', error: authError }
  if (unavailableModel(error?.data) || unavailableModel(error)) {
    return { status: 'failed', error: '当前账号无法使用该模型。请在输入框右下角选择模型列表中标记为「默认」的模型，再点击「重试」。' }
  }
  return { status: 'failed', error: 'Codex 执行失败，请检查连接和登录状态。' }
}

export async function initializeCodex(rpc) {
  await rpc.setup('initialize', {
    clientInfo: { name: 'chonkyfish_work', title: '大肥鱼工作台', version: '1.0.0' },
    capabilities: { experimentalApi: true, requiredHumanApproval: true },
  })
  rpc.notify('initialized', {})
}

// Apply workbench permissions to both fresh and resumed threads. Keep local
// provider, tools, MCP servers, hooks and agent settings untouched.
export function threadParams({ sessionId, model, changeModel, cwd, browserTool }) {
  return {
    ...(browserTool && !sessionId && { dynamicTools: [browserTool.spec] }),
    cwd, sandbox: 'danger-full-access',
    // "never" rejects app and browser access requests before they reach the user.
    approvalPolicy: { granular: { mcp_elicitations: true, request_permissions: false,
      rules: false, sandbox_approval: false, skill_approval: false } },
    approvalsReviewer: 'user',
    ...(model && (!sessionId || changeModel) && { model }), ...(sessionId && { threadId: sessionId, excludeTurns: true }),
  }
}

// Codex thread/fork includes the boundary turn. Check the new tip before
// sending: older servers may silently ignore an unfamiliar lastTurnId.
async function nativeFork(rpc, params) {
  const source = rpc.options.fork
  if (!source || rpc.options.sessionId) return
  try {
    const result = await rpc.setup('thread/fork', {
      ...params, threadId: source.sessionId, lastTurnId: source.nativeId, excludeTurns: true,
    })
    const id = result.thread?.id
    if (!isReference(id) || id === source.sessionId) return
    const tip = await rpc.setup('thread/turns/list', {
      threadId: id, sortDirection: 'desc', limit: 1, itemsView: 'notLoaded',
    })
    if (tip.data?.[0]?.id === source.nativeId) return result
  } catch (error) {
    if (rpc.signal.aborted || !(error instanceof ProtocolError)) throw error
  }
}

async function openThread(rpc) {
  const { sessionId, model } = rpc.options
  if (rpc.options.transport?.session) {
    const previous = rpc.options.transport.session
    rpc.session(previous.sessionId, previous.model)
    return
  }
  await initializeCodex(rpc)
  const params = threadParams(rpc.options)
  const fork = await nativeFork(rpc, params)
  if (!fork && rpc.options.handoffError) throw new ProtocolError(rpc.options.handoffError)
  const result = fork ?? await rpc.setup(sessionId ? 'thread/resume' : 'thread/start', params)
  if (rpc.options.fork && result.thread?.id === rpc.options.fork.sessionId) throw new ProtocolError('Codex 未创建独立会话。')
  if ([result.cwd, result.thread?.cwd].some(path => path != null && !sameDirectory(path, params.cwd))) {
    throw new ProtocolError('Codex 返回的工作目录与所选项目不一致，未发送任务。')
  }
  rpc.session(result.thread?.id, model)
  if (rpc.options.transport) rpc.options.transport.session = rpc.identity
  return !!fork
}

// v2 uses two distinct identifiers: the transport request ID can be a
// number or a string, whereas the dynamic tool's callId is its item ID.
// Track only authorized browser requests. Approvals own their own lifetime.
function browserCalls(rpc, threadId, tool) {
  const pending = new Map()
  const failed = text => ({ success: false, contentItems: [{ type: 'inputText', text }] })
  const denied = failed('Browser tool unavailable for this request.')
  const isBrowser = p => p?.namespace == null && p?.tool === tool.spec.name
  const byItem = callId => [...pending.values()].find(r => r.callId === callId)
  function withdraw(call) {
    if (!call) return
    pending.delete(call.id)
    if (call.withdraw()) call.controller.abort()
  }
  function completed(item) {
    if (item?.type !== 'dynamicToolCall' || !isBrowser(item)) return
    if (item.success === false || ['failed', 'cancelled', 'completed'].includes(item.status))
      withdraw(byItem(item.id))
  }
  return {
    request(msg, turnId, matches) {
      const { params: p, id } = msg
      if (!turnId || !matches || p.threadId !== threadId || p.turnId !== turnId ||
          !isBrowser(p) || !isToken(p.callId) || byItem(p.callId)) {
        rpc.handle(msg, { result: denied }, () => denied)
        return
      }
      const controller = new AbortController()
      const caller = AbortSignal.any([rpc.signal, controller.signal])
      const handle = rpc.handle(msg, { result: denied }, async () => {
        try { return await tool.call(p.arguments, caller) }
        catch (error) { return failed(error.message || 'Browser action failed.') }
      })
      if (!handle) return
      pending.set(id, { id, callId: p.callId, controller, withdraw: handle.withdraw })
      handle.done.then(() => pending.delete(id))
    },
    resolved(p, turnId) {
      // serverRequest/resolved has threadId and requestId but no turnId in v2.
      if (p?.threadId === threadId && (p.turnId == null || p.turnId === turnId))
        withdraw(pending.get(p.requestId))
    },
    completed,
    end(turn) {
      if (Array.isArray(turn.items)) for (const item of turn.items) completed(item)
      // The server no longer expects a response after a failed or interrupted
      // turn. A successful turn without a terminal tool event still has to
      // pass assertIdle, rather than hiding an unconfirmed browser action.
      if (turn.status === 'interrupted' || turn.status === 'failed')
        for (const call of pending.values()) withdraw(call)
    },
  }
}

export async function codex(rpc) {
  const { effort, text, handoff } = rpc.options
  if (effort != null && effort !== '' && !isEffort(effort)) throw new ProtocolError('Codex 思考强度无效。')
  const forked = await openThread(rpc)
  if (forked) rpc.options.onNativeFork?.()
  const threadId = rpc.identity.sessionId
  const browser = rpc.options.browserTool && browserCalls(rpc, threadId, rpc.options.browserTool)
  const compact = text.trim() === '/compact'
  const input = []
  if (handoff && !forked) input.push({ type: 'text', text: handoff + '\n\nUser message:\n' })
  input.push(...promptBlocks(text, 'codex', rpc.options))
  const context = {}
  if (!compact && !rpc.options.sessionId && rpc.options.workbenchInstructions && !text.trimStart().startsWith('/')) {
    context.fish_instructions = { kind: 'application', value: rpc.options.workbenchInstructions }
  }
  if (!compact && rpc.options.panelInstructions && !text.trimStart().startsWith('/')) {
    context.fish_panel = { kind: 'application', value: rpc.options.panelInstructions }
  }
  if (!compact && rpc.options.taskInstructions && !text.trimStart().startsWith('/')) {
    context.fish_tasks = { kind: 'application', value: rpc.options.taskInstructions }
  }
  if (rpc.options.waitInstructions) context.fish_wait = { kind: 'application', value: rpc.options.waitInstructions }
  if (rpc.options.visualInstructions) context.fish_visual = { kind: 'application', value: rpc.options.visualInstructions }
  if (rpc.options.browserInstructions) context.fish_browser = { kind: 'application', value: rpc.options.browserInstructions }
  if (rpc.options.agentInstructions) context.fish_agents = { kind: 'application', value: rpc.options.agentInstructions }
  if (!compact && (!rpc.options.sessionId || rpc.options.injectMemory) && rpc.options.memoryInstructions && !text.trimStart().startsWith('/')) {
    context.fish_memory = { kind: 'application', value: rpc.options.memoryInstructions }
  }
  const id = compact ? rpc.start('thread/compact/start', { threadId }) : rpc.start('turn/start', { threadId, input, ...(effort && { effort }),
    ...(Object.keys(context).length && { additionalContext: context }) })
  if (!compact && handoff && !forked) rpc.options.onHandoff?.()
  rpc.deadline(DESKTOP.work.cliStartTimeoutMs, 'Codex 未能确认开始本轮。')
  let accepted = false, compactTurn, compacted = false
  let turnId, agents, steps, bufferedBytes = 0
  const buffered = [], streamed = new Map()
  const steers = new Set(), requests = new Map()
  function steer(clientUserMessageId, text) {
    const input = promptBlocks(text, 'codex', rpc.options)
    steers.add(clientUserMessageId)
    const request = rpc.send('turn/steer', {
      threadId, expectedTurnId: turnId, clientUserMessageId, input,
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
      if (msg.error) return failedTurn(msg.error)
      turnId = msg.result?.turn?.id
      if (!isReference(turnId)) throw new ProtocolError('Codex 未返回有效轮次。')
      rpc.options.onNativeTurn?.(turnId)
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
    if (browser && msg.method === 'serverRequest/resolved' && msg.id == null) {
      browser.resolved(p, turnId)
      continue
    }
    if (browser && msg.method === 'item/tool/call' && msg.id != null) {
      browser.request(msg, turnId, matches)
      continue
    }
    if (handleCodexQuestion(rpc, msg, matches)) continue
    if (handleCodexApproval(rpc, msg, matches)) continue
    if (msg.id != null) { rpc.unsupported(msg); continue }
    if (!matches || p.threadId !== threadId) continue
    if (msg.method === 'item/completed') browser?.completed(p.item)
    if (['item/started', 'item/completed'].includes(msg.method) && p.item?.type === 'userMessage') {
      if (steers.delete(p.item.clientId)) rpc.emit({ type: 'steered', id: p.item.clientId })
      continue
    }
    if (msg.method === 'item/completed' && p.item?.type === 'contextCompaction') compacted = true
    if (msg.method === 'turn/completed' && p.turn?.id === turnId) {
      browser?.end(p.turn)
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
