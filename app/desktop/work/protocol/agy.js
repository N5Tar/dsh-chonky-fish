import { promptBlocks } from './attachments.js'
// https://antigravity.google/docs/ide/extensions/acp/ and ACP v1.
import { isAbsolute, relative } from 'node:path'
import { createHash } from 'node:crypto'
import { sameDirectory } from '../project.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { continuation } from '../algorithms/background.js'
import { changePreview } from '../algorithms/change.js'
import { authError, isRecord, isReference, isToken, ProtocolError } from './rpc.js'
import { agyPlan, agyStep } from './agy-steps.js'
import { agyAgents } from './agy-agents.js'
import { agyText } from './agy-text.js'
import { agyForm, agyInteraction } from './questions.js'

const cancelled = { outcome: { outcome: 'cancelled' } }
const selected = optionId => ({ outcome: { outcome: 'selected', optionId } })
const choices = {
  allow_once: '允许本次', reject_once: '拒绝本次',
  allow_always: '始终允许', reject_always: '始终拒绝',
}
const operations = {
  execute: '执行命令', read: '读取文件', edit: '修改文件', delete: '删除文件', move: '移动文件',
  search: '搜索', fetch: '访问网络', switch_mode: '切换模式',
}
const stopErrors = {
  max_tokens: '达到模型输出上限，回复已截断。',
  max_turn_requests: '达到本轮请求上限，工作尚未完成。',
  refusal: '执行器拒绝了本轮请求。',
}

function option(config, category) {
  return config?.find(o => o.category === category || o.id === category)
}

// DSH's ACP option values are JSON-encoded [backend, model] pairs.
// Keep the opaque value inside the adapter, never use a user-supplied pair.
export function dshModels(result) {
  const picker = option(result.configOptions, 'model')
  const rows = picker?.options?.flatMap(item => item.options ?? [item]) ??
    result.models?.availableModels?.map(m => ({ value: m.modelId, name: m.name })) ?? []
  const current = picker?.currentValue ?? result.models?.currentModelId
  return rows.flatMap(({ value, name }) => {
    if (typeof value !== 'string') return []
    let id = value
    if (value.startsWith('[')) {
      let pair
      try { pair = JSON.parse(value) } catch { return [] }
      if (!Array.isArray(pair) || pair[0] !== 'deepseek-official' || typeof pair[1] !== 'string') return []
      id = pair[1]
    }
    return [{ id, name, value, isDefault: value === current }]
  })
}

// agy 1.5 can return only the mode option when loadCodeAssist fails, then
// reject even a valid cached ID. Never expose the provider's error body.
function missingModelConfig(error, { modelId }) {
  if (error.code === -32602 && error.message === 'Unknown model ID: ' + modelId) {
    return 'agy 未能加载模型配置。请检查网络后重试，已保留所选模型。'
  }
}

async function setModel(rpc, sessionId, value, { configId, retryMessage }) {
  const changed = configId
    ? await rpc.setup('session/set_config_option', { sessionId, configId, value })
    : await rpc.setup('session/set_model', { sessionId, modelId: value }, retryMessage)
  if (changed.sessionId != null && changed.sessionId !== sessionId) throw new ProtocolError('ACP 会话不匹配。')
}

export async function openSession(rpc) {
  const { sessionId, model, changeModel, cwd, provider = 'agy' } = rpc.options
  if (rpc.options.transport?.session) {
    const previous = rpc.options.transport.session
    if (previous.reapplyModel && model) {
      await setModel(rpc, previous.sessionId, model, previous.modelControl)
      previous.reapplyModel = false
    }
    rpc.session(previous.sessionId, previous.model)
    return previous
  }
  const hello = await rpc.setup('initialize', {
    protocolVersion: 1,
    ...(provider === 'grok' && { _meta: { clientType: 'extension' } }),
    clientInfo: { name: 'chonkyfish_work', title: '大肥鱼工作台', version: '1.0.0' },
    // agy owns files, commands and permissions. No editor-side replacements.
    clientCapabilities: { session: { notices: {}, compaction: {} },
      ...(provider === 'agy' && rpc.options.ask && { elicitation: { form: {} } }) },
  })
  const caps = hello.agentCapabilities ?? {}
  if (hello.protocolVersion !== 1) {
    throw new ProtocolError(provider + ' 未通过 ACP v1 握手。')
  }
  let method = 'session/new'
  if (sessionId) {
    if (isRecord(caps.sessionCapabilities?.resume)) method = 'session/resume'
    else if (caps.loadSession === true) method = 'session/load'
    else throw new ProtocolError('当前执行器版本不支持继续原会话。')
  }
  // New, load and resume all take the client declarations. Auxiliary calls get none.
  const params = { cwd, mcpServers: rpc.options.mcpServers ?? [], ...(sessionId && { sessionId }) }
  let result
  try { result = await rpc.setup(method, params) }
  catch (error) {
    if (error.message !== authError || !['grok', 'cursor'].includes(provider)) throw error
    const hasKey = rpc.options.runtime?.env?.XAI_API_KEY ?? process.env.XAI_API_KEY
    const methodId = provider === 'cursor' ? 'cursor_login' : hasKey ? 'xai.api_key' : 'cached_token'
    if (hello.authMethods && !hello.authMethods.some(m => m.id === methodId && (!m.type || m.type === 'agent'))) throw error
    await rpc.setup('authenticate', { methodId })
    result = await rpc.setup(method, params)
  }
  if (result.cwd != null && !sameDirectory(result.cwd, cwd)) throw new ProtocolError('执行器返回的工作目录与所选项目不一致。')
  const id = result.sessionId ?? sessionId
  if (!isReference(id) || (sessionId && id !== sessionId)) throw new ProtocolError('ACP 会话不匹配。')
  if (!sessionId && model && !rpc.options.textOnly) {
    // The native session exists even if the following model request disconnects.
    const resumable = isRecord(caps.sessionCapabilities?.resume) || caps.loadSession === true
    rpc.createdSession = { id, resumable }
    if (resumable) rpc.options.onSessionCreated?.(id)
  }
  if (rpc.options.textOnly) {
    const mode = option(result.configOptions, 'mode')
    if ((mode?.currentValue ?? result.modes?.currentModeId) !== 'default') {
      if (!mode && result.modes) await rpc.setup('session/set_mode', { sessionId: id, modeId: 'default' })
      else {
        const changed = await rpc.setup('session/set_config_option', { sessionId: id, configId: mode?.id || 'mode', value: 'default' })
        const confirmed = option(changed.configOptions, 'mode')?.currentValue
        if (confirmed && confirmed !== 'default') throw new ProtocolError('未能切换到默认模式。')
      }
    }
  }
  // A saved choice describes the previous process. agy may restore a different
  // executor on resume/load, even when the returned model metadata matches.
  const modelControl = {
    configId: option(result.configOptions, 'model')?.id,
    retryMessage: provider === 'agy' && !result.models?.availableModels?.length && !result.models?.currentModelId
      ? missingModelConfig : undefined,
  }
  if (model && (provider === 'agy' || !sessionId || changeModel)) {
    const value = provider === 'dsh'
      ? dshModels(result).find(row => row.id === model)?.value ?? JSON.stringify(['deepseek-official', model])
      : model
    await setModel(rpc, id, value, modelControl)
  }
  rpc.session(id, model)
  const version = /^v?(\d+)\.(\d+)\./.exec(hello.agentInfo?.version)
  const supportsSteer = provider === 'agy' && !!version && (+version[1] > 1 || (+version[1] === 1 && +version[2] >= 5))
  const capabilities = { supportsSteer, images: caps.promptCapabilities?.image === true }
  if (rpc.options.transport) rpc.options.transport.session = { ...rpc.identity, ...capabilities, modelControl }
  return capabilities
}

// ACP tool calls are executed by agy. Diffs are reports, never write instructions.
function preview(rpc, part) {
  if (part?.type !== 'diff' || typeof part.newText !== 'string' ||
      (part.oldText != null && typeof part.oldText !== 'string') ||
      typeof part.path !== 'string' || !part.path || /[\r\n\0]/.test(part.path)) return
  const path = isAbsolute(part.path) ? relative(rpc.options.cwd, part.path) : part.path
  const oldText = part.oldText ?? ''
  if (oldText === part.newText) return
  const text = changePreview(path, oldText, part.newText, part.oldText == null)
  if (Buffer.byteLength(text) > DESKTOP.work.maxFileBytes) return { oversized: true }
  return { text }
}

function describeContent(rpc, content, reports) {
  const lines = []
  let oversized = false
  for (const part of content) {
    const diff = preview(rpc, part)
    if (diff?.oversized) oversized = true
    else if (diff?.text) {
      reports?.push(diff.text)
      lines.push(diff.text)
    } else if (part?.type === 'content' && part.content?.type === 'text') lines.push(part.content.text)
  }
  return oversized ? null : lines.join('\n')
}

const unsafeDisplay = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u

// A request may contain only a toolCallId, referring to an earlier tool_call.
async function permission(rpc, msg, tools) {
  const { sessionId, options, toolCall } = msg.params
  if (rpc.options.provider === 'agy' && sessionId === rpc.identity.sessionId &&
      isToken(toolCall?.toolCallId) && toolCall.toolCallId.startsWith('interaction_')) {
    const id = await agyInteraction(rpc, msg.params)
    return id ? selected(id) : cancelled
  }
  if (sessionId !== rpc.identity.sessionId || !rpc.options.approve || !isToken(toolCall?.toolCallId) ||
      !Array.isArray(options) || !options.length || options.length > DESKTOP.work.maxApprovalOptions ||
      options.some(o => !isToken(o?.optionId) || typeof o.kind !== 'string' || !Object.hasOwn(choices, o.kind)) ||
      new Set(options.map(o => o.optionId)).size !== options.length) return cancelled
  const prior = tools.get(toolCall.toolCallId)
  const kind = toolCall.kind ?? prior?.kind
  if (['failed', 'completed'].includes(prior?.status) || ['failed', 'completed'].includes(toolCall.status)) return cancelled
  const locations = toolCall.locations ?? prior?.locations ?? []
  const raw = toolCall.rawInput == null ? prior?.raw : JSON.stringify(toolCall.rawInput, null, 2)
  const content = toolCall.content == null ? prior?.preview : describeContent(rpc, toolCall.content)
  if (raw === null || content === null) return cancelled
  const detail = [
    toolCall.title ?? prior?.title, toolCall.name ?? prior?.name,
    ...locations.map(loc => loc.path), raw, content,
  ].filter(Boolean).join('\n')
  const buttons = options.map(({ optionId, kind, name }) => {
    // Keep the scope of options remembered by agy and disambiguate duplicate kinds.
    const scoped = kind.endsWith('_always') || options.filter(o => o.kind === kind).length > 1
    return { id: optionId, label: choices[kind] + (scoped && name ? ' · ' + name : '') }
  })
  if (!detail.trim() || detail.length > DESKTOP.work.maxApprovalChars || unsafeDisplay.test(detail) ||
      buttons.some(o => o.label.length > DESKTOP.work.maxApprovalChars || unsafeDisplay.test(o.label)) ||
      new Set(buttons.map(o => o.label)).size !== buttons.length) return cancelled
  const choice = await rpc.options.approve({
    id: String(msg.id), title: rpc.options.provider + ' 请求' + (Object.hasOwn(operations, kind) ? operations[kind] : '授权'),
    detail, options: buttons,
  })
  return options.some(o => o.optionId === choice) ? selected(choice) : cancelled
}

function updateTool(rpc, event, tools, agents) {
  const id = event?.toolCallId
  if (!['tool_call', 'tool_call_update'].includes(event?.sessionUpdate) || !isToken(id)) return
  const tool = tools.get(id) ?? { status: 'pending' }
  if (tool.status === 'completed' || tool.status === 'failed') return
  for (const key of ['name', 'kind', 'title', 'status']) {
    if (event[key] != null) tool[key] = event[key]
  }
  if (Array.isArray(event.locations)) {
    if (event.locations.length > DESKTOP.work.maxEntries) throw new ProtocolError('执行器返回的文件位置过多。')
    tool.locations = event.locations.map(({ path, line }) => ({ path, line }))
  }
  const title = tool.title || tool.name || '执行步骤'
  if (typeof title !== 'string' || title.length > DESKTOP.work.maxMessageChars) {
    throw new ProtocolError('ACP 步骤无效。')
  }
  if (event.rawInput != null) tool.raw = JSON.stringify(event.rawInput, null, 2)
  const reports = []
  if (Array.isArray(event.content)) tool.preview = describeContent(rpc, event.content, tool.kind === 'think' ? undefined : reports)
  const status = ['completed', 'failed'].includes(tool.status) ? tool.status : 'running'
  // Do not retain large output between updates or offer an incomplete approval preview.
  if (status === 'running') {
    for (const key of ['raw', 'preview']) {
      if (tool[key]?.length > DESKTOP.work.maxApprovalChars) tool[key] = null
    }
    tools.set(id, tool)
  } else tools.set(id, { status })
  if (agents.observe(tool, event, status)) return
  const step = agyStep(rpc.options.cwd, tool, event, status)
  if (rpc.options.provider === 'agy') {
    if (event.rawInput?.IsDaemon === true) tool.daemon = true
    if (tool.title === 'Run schedule' || tool.title === 'Running schedule') tool.schedule = true
  }
  if (step && rpc.options.background && (step.kind === 'command' || tool.schedule)) {
    tool.background = true
    step.backgroundKind = tool.schedule ? 'background_task' : 'command'
    // AntigravityProtocol.antigravityToolOutlivesPrompt. agy sends its
    // own continuation for finite commands and schedules, even after end_turn.
    step.awaited = !!tool.schedule || (rpc.options.provider === 'agy' && tool.kind === 'execute' && !tool.daemon)
    if (tool.daemon) step.discard = true
  }
  if (step) rpc.emit(step)
  for (const text of reports) {
    // A final tool_call_update may repeat an already displayed edit.
    const fingerprint = createHash('sha256').update(text).digest('hex')
    tool.diffs ??= new Set()
    if (tool.diffs.has(fingerprint)) continue
    tool.diffs.add(fingerprint)
    rpc.emit({ type: 'diff', text })
  }
}

function terminal(response, tools) {
  const reason = response.result?.stopReason
  if (response.error) return { status: 'failed', error: response.error.code === -32000 ? authError : 'ACP 执行失败。' }
  if (reason === 'cancelled') return { status: 'cancelled' }
  if (Object.hasOwn(stopErrors, reason)) return { status: 'failed', error: stopErrors[reason] }
  if (reason !== 'end_turn') throw new ProtocolError('ACP 未返回可确认的结束原因。')
  // A failed tool is a finished step. Only the prompt determines the turn outcome.
  if (tools.some(tool => !['completed', 'failed'].includes(tool.status))) {
    throw new ProtocolError('仍有未结束的工具调用。')
  }
  return { status: 'completed' }
}

export async function agy(rpc) {
  // agy takes the exact combined model ID. Never silently drop a Codex override.
  if (rpc.options.effort != null && rpc.options.effort !== '') {
    throw new ProtocolError('请使用 agy 模型对应的思考强度。')
  }
  const newUnderlyingSession = !rpc.options.sessionId && !rpc.options.transport?.session
  const { supportsSteer, images } = await openSession(rpc)
  const input = (text) => promptBlocks(text, rpc.options.provider, { ...rpc.options, images })
  const compactions = new Map()
  const { sessionId } = rpc.identity
  const compact = rpc.options.text.trim() === '/compact'
  const prompt = []
  // ACP has no developer context field. Leave native slash commands first.
  if (newUnderlyingSession && rpc.options.workbenchInstructions && !rpc.options.text.trimStart().startsWith('/')) {
    prompt.push({ type: 'text', text: '<fish_instructions>\n' + rpc.options.workbenchInstructions + '\n</fish_instructions>\n\n' })
  }
  if (rpc.options.panelInstructions && !rpc.options.text.trimStart().startsWith('/')) {
    prompt.push({ type: 'text', text: '<fish_panel>\n' + rpc.options.panelInstructions + '\n</fish_panel>\n\n' })
  }
  if (rpc.options.taskInstructions && !rpc.options.text.trimStart().startsWith('/')) {
    prompt.push({ type: 'text', text: '<fish_tasks>\n' + rpc.options.taskInstructions + '\n</fish_tasks>\n\n' })
  }
  if ((newUnderlyingSession || rpc.options.injectMemory) && rpc.options.memoryInstructions && !rpc.options.text.trimStart().startsWith('/')) {
    prompt.push({ type: 'text', text: '<fish_memory>\n' + rpc.options.memoryInstructions + '\n</fish_memory>\n\n' })
  }
  if (rpc.options.waitInstructions && !rpc.options.text.trimStart().startsWith('/')) {
    prompt.push({ type: 'text', text: '<fish_wait>\n' + rpc.options.waitInstructions + '\n</fish_wait>\n\n' })
  }
  if (rpc.options.visualInstructions && !rpc.options.text.trimStart().startsWith('/')) {
    prompt.push({ type: 'text', text: '<fish_visual>\n' + rpc.options.visualInstructions + '\n</fish_visual>\n\n' })
  }
  if (rpc.options.browserInstructions && !rpc.options.text.trimStart().startsWith('/')) {
    prompt.push({ type: 'text', text: '<fish_browser>\n' + rpc.options.browserInstructions + '\n</fish_browser>\n\n' })
  }
  if (rpc.options.agentInstructions && !rpc.options.text.trimStart().startsWith('/')) {
    prompt.push({ type: 'text', text: rpc.options.agentInstructions + '\n\n' })
  }
  if (rpc.options.handoff) prompt.push({ type: 'text', text: rpc.options.handoff + '\n\nUser message:\n' })
  prompt.push(...input(rpc.options.text))
  const tools = new Map()
  const agents = agyAgents(rpc)
  const stream = agyText(rpc)
  let plan
  const id = rpc.start('session/prompt', { sessionId, prompt })
  if (rpc.options.handoff) rpc.options.onHandoff?.()
  // agy >= 1.5 reads another prompt on the same ACP session as a steer.
  // Both prompts get responses, in either order. Never cancel to steer.
  const prompts = new Map([[id, null]])
  rpc.interrupt = () => {
    rpc.notify('session/cancel', { sessionId, ...(rpc.options.provider === 'grok' && { _meta:{cancelTrigger:'ctrl_c'} }) })
    return !prompts.size
  }
  const deferred = new Set()
  const group = rpc.options.background
  const nativeWaits = () => group && rpc.options.provider === 'agy'
    ? [...group.items.values()].filter(task => task.native && task.awaited) : []
  let settled = false, replyOpen = false
  function holding(value) {
    if (!group || !!group.holding === value) return
    group.holding = value
    rpc.options.onBackgroundChange?.()
  }
  let boundary = false, last, failure
  function release() {
    for (const input of deferred) rpc.emit({ type: 'steered', id: input })
    deferred.clear()
  }
  function steer(inputId, text) {
    const request = rpc.send('session/prompt', { sessionId, prompt: input(text) })
    prompts.set(request, inputId)
    deferred.add(inputId)
    holding(false)
  }
  function deliverHeldResults() {
    if (!group || !settled || prompts.size || !group.results.length || group.stopping || compact || !nativeWaits().length) {
      return false
    }
    const items = group.results.splice(0)
    const text = continuation(items, DESKTOP.work.background)
    const request = rpc.send('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
    prompts.set(request, null)
    holding(false)
    return true
  }
  if (group) group.onResult = () => { queueMicrotask(() => { deliverHeldResults() }) }
  rpc.options.onSteerReady?.(supportsSteer && !compact ? steer : null)
  let handedOff = false
  try {
  for (;;) {
    // The second reply has no matching JSON-RPC response. Mirror T3's
    // post-settle quiet periods and keep permissions and steering live.
    const waiting = settled && !prompts.size
    const held = waiting ? nativeWaits() : []
    const limits = DESKTOP.work.background
    const timeout = !waiting || held.some(t => t.kind === 'background_task') ? 0 :
      held.length ? limits.acpCommandIdleMs : replyOpen ? limits.acpReplyIdleMs : limits.acpSettleMs
    const msg = await stream.next(timeout)
    if (!msg) {
      if (prompts.size) continue
      for (const task of held) rpc.emit({ type: 'step', id: task.nativeId, kind: 'command',
        title: '执行命令', summary: task.label, detail: task.output, status: 'unknown', discard: true })
      holding(false)
      stream.close()
      agents.close('completed')
      if (plan?.status === 'running') rpc.emit({ ...plan, status: 'completed' })
      return { status: 'completed' }
    }
    if (!msg.method && prompts.has(msg.id)) {
      const input = prompts.get(msg.id)
      prompts.delete(msg.id)
      if (input && msg.error) {
        if (deferred.delete(input)) rpc.emit({ type: 'steerFailed', id: input })
      } else {
        const reason = msg.result?.stopReason
        if (reason !== 'cancelled' && reason !== 'end_turn') failure = msg
        if (!last || msg.id > last.id) last = msg
        if (msg.id === id) boundary = true
      }
      if (prompts.size) continue
      stream.close()
      const remaining = [...tools.values()].filter(tool => !group || !(tool.background || tool.children))
      // agy can finish its prompt while a question on a native continuation
      // is still open. Keep the same RPC reader alive through the answer.
      if (rpc.options.provider === 'agy' && rpc.waitingForInput && !failure && last.result?.stopReason === 'end_turn') {
        release()
        settled = replyOpen = true
        continue
      }
      const result = terminal(failure || last, remaining)
      // A warning delivered as ordinary assistant text is only a manual retry hint.
      if (result.status === 'completed' && stream.suggestRetry()) {
        result.retrySuggested = true
        const session = rpc.options.transport?.session
        if (session && rpc.options.provider === 'agy') session.reapplyModel = true
      }
      if (result.status === 'completed' && nativeWaits().length) {
        release()
        settled = replyOpen = true
        if (!deliverHeldResults()) holding(true)
        continue
      }
      holding(false)
      if (result.status === 'completed' && group?.items.size) {
        handedOff = true
        const prevDispose = group.dispose
        group.dispose = () => {
          prevDispose?.()
          agents.close(group.stopping ? 'cancelled' : group.lost ? 'failed' : 'completed')
        }
        group.receive = ({ method, params }) => {
          if (method !== 'session/update') return false
          const event = params?.update
          if (params?.sessionId !== sessionId) {
            if (!agents.owns(params?.sessionId)) return false
            agents.receive(params.sessionId, event)
            return true
          }
          if (event?.sessionUpdate !== 'tool_call_update') return false
          const prior = tools.get(event.toolCallId)
          if (!prior?.background && !prior?.children) return false
          updateTool(rpc, event, tools, agents)
          return true
        }
      } else {
        agents.close(result.status)
      }
      if (result.status === 'completed') release()
      if (plan?.status === 'running') rpc.emit({ ...plan, status: result.status === 'completed' ? 'completed' : 'failed' })
      return result
    }
    if (msg.method && msg.id != null) {
      if (msg.method === 'elicitation/create' && rpc.options.provider === 'agy') {
        if (msg.params?.sessionId === sessionId) stream.close()
        rpc.handle(msg, { result: { action: 'cancel' } }, () => agyForm(rpc, msg.params))
      } else if (msg.method === 'session/request_permission') {
        if (msg.params?.sessionId === sessionId) stream.close()
        rpc.handle(msg, { result: cancelled }, () => permission(rpc, msg, tools))
      } else rpc.unsupported(msg)
    } else if (msg.method === 'session/update') {
      const event = msg.params?.update
      if (msg.params?.sessionId !== sessionId) {
        agents.receive(msg.params?.sessionId, event)
        continue
      }
      // usage_update ends a model reply. Do not split that reply at the
      // keystroke or mistake progress from an existing tool for a new reply.
      const kind = event?.sessionUpdate
      const isText = ['agent_message_chunk', 'agent_message', 'agent_thought_chunk', 'agent_thought'].includes(kind)
      const newTool = ['tool_call', 'tool_call_update'].includes(kind) && !tools.has(event.toolCallId)
      if (waiting && (isText || newTool)) replyOpen = true
      if (kind === 'compaction_update' || kind === 'compaction_summary_chunk') {
        if (!isToken(event.compactionId)) continue
        stream.close()
        const id = 'compaction:' + event.compactionId
        const previous = compactions.get(id)
        if (previous && previous.status !== 'running') continue
        const status = ['completed', 'failed', 'cancelled'].includes(event.status) ? event.status : 'running'
        let detail = previous?.detail || ''
        if (Array.isArray(event.summary)) detail = event.summary.filter(c => c?.type === 'text').map(c => c.text).join('\n')
        if (kind === 'compaction_summary_chunk' && event.content?.type === 'text') detail += event.content.text
        if (typeof event.error === 'string' && event.error) detail += '\n' + event.error
        const step = { type: 'step', id, kind: 'compaction', title: '压缩上下文', status,
          detail: detail.slice(0, DESKTOP.work.maxStepChars).toWellFormed() }
        compactions.set(id, step)
        rpc.emit(step)
        continue
      }
      if (kind === 'usage_update') {
        if (waiting && !held.length) replyOpen = false
        if (Number.isFinite(event.used)) rpc.options.onUsage?.({ used:event.used, size:event.size })
        stream.close()
        boundary = true
      }
      if (isText || newTool) {
        if (newTool || boundary) stream.close()
        if (boundary) release()
        boundary = false
      }
      if (isText) stream.receive(event)
      else if (kind === 'plan') {
        const next = agyPlan(event.entries)
        if (!next) continue
        stream.close()
        plan = next
        rpc.emit(plan)
      } else updateTool(rpc, event, tools, agents)
      if (waiting) holding(nativeWaits().length > 0)
    }
  }
  } finally {
    if (group?.onResult) group.onResult = null
    if (!handedOff) agents.close(rpc.signal?.aborted ? 'cancelled' : 'failed')
  }
}
