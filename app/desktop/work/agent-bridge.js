import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { shellInstructions, toolChannel } from './tool-socket.js'
import { driverOf } from './algorithms/provider-settings.js'
import { stepContent } from './algorithms/step.js'
import { redactSecrets } from './memories/algorithms/redact.js'
import { isEffort } from './models.js'

const limits = DESKTOP.work.crossAgents
const clean = value => redactSecrets(String(value ?? '')).slice(0, limits.maxReadChars).toWellFormed()

// A bridge is owned by one parked parent CLI. The socket and its environment
// remain stable across wakes; bind changes only the live turn capability.
export function createAgentBridge({ agentPath, db, runner, inspect, providerRoster, backgroundGroups, agentRoles, projectId, threadId, cwd, execute }) {
  const sockets = new Set()
  const channel = toolChannel({ allowHalfOpen:true }, socket => {
    let data = '', done = false
    const acceptedTurn = turn
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => { done=true; sockets.delete(socket) })
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      if (done) return
      data += chunk
      if (Buffer.byteLength(data) > limits.maxFrameBytes) return replyError(socket, 'Agent request is too large')
    })
    socket.once('end', () => {
      if (done) return
      try {
        const frame = JSON.parse(data)
        if (!frame || typeof frame !== 'object' || typeof frame.command !== 'string' ||
            !frame.payload || typeof frame.payload !== 'object' || Array.isArray(frame.payload)) throw new Error('Invalid agent request')
        Promise.resolve(command(frame.command, frame.payload, acceptedTurn)).then(result => reply(socket, { result }), error => replyError(socket, error.message))
      } catch (error) { replyError(socket, error.message) }
    })
    function reply(socket, value) {
      if (done) return
      done = true
      const bytes = JSON.stringify(value)
      if (Buffer.byteLength(bytes) > limits.maxFrameBytes) return socket.end(JSON.stringify({ error:'Agent response is too large' }))
      if (!socket.destroyed && socket.writable) socket.end(bytes)
    }
    function replyError(socket, message) {
      if (done) return
      done = true
      if (!socket.destroyed && socket.writable) socket.end(JSON.stringify({ error: clean(message).slice(0, 1000) }))
    }
  })
  channel.server.on('error', () => {})
  const directory = process.platform === 'win32' ? undefined : mkdtempSync(join(realpathSync(tmpdir()), DESKTOP.files.agentTempPrefix))
  const endpoint = channel.listen(directory, DESKTOP.files.agentSocket)
  const active = new Map(), controllers = new Map()
  let turn = null, closed = false, groupSource = backgroundGroups
  const emit = event => turn?.onEvent?.(event)

  const availableProviderIds = () => providerRoster().map(r => r.id)
  function available(id) {
    const provider = inspect(id, projectId)
    if (!provider?.available || !runner.agentEnabled(driverOf(id))) {
      const ids = availableProviderIds()
      throw new Error(`提供方 "${id}" 未在当前项目启用或不可用。` + (ids.length ? `可用提供方：${ids.join(', ')}。` : ''))
    }
    return provider
  }
  function resolveModel(provider, providerId, requested) {
    if (!requested) return ''
    const models = provider.models || []
    const exact = models.find(item => item.id === requested)
    if (exact) return exact.id
    const needle = String(requested).trim().toLowerCase()
    const matches = models.filter(item => item.id?.toLowerCase() === needle || (item.name && item.name.trim().toLowerCase() === needle))
    if (matches.length === 1) return matches[0].id
    const list = models.map(item => item.id).filter(Boolean)
    throw new Error(`所选模型 "${requested}" 不属于提供方 ${providerId}。` + (list.length ? `可选模型：${list.join(', ')}。` : '该提供方暂无可选模型。'))
  }
  function listModels(filterProvider) {
    const entries = providerRoster()
    if (filterProvider && !entries.some(entry => entry.id === filterProvider)) {
      available(filterProvider)
    }
    const target = filterProvider ? entries.filter(entry => entry.id === filterProvider) : entries
    const providers = target.flatMap(entry => {
      try {
        const info = available(entry.id)
        const driver = driverOf(entry.id)
        const quota = (quotaFor(entry.id) || []).filter(Number.isFinite)
        return [{
          id: entry.id,
          driver,
          defaultModel: info.model || '',
          ...(quota.length ? { usedPercent: Math.round(Math.max(...quota)) } : {}),
          models: (info.models || []).map(item => ({
            id: item.id,
            ...(item.name && item.name !== item.id ? { name: item.name } : {}),
            ...(driver === 'codex' && Array.isArray(item.efforts) && item.efforts.length
              ? { efforts: item.efforts.map(value => typeof value === 'string' ? value : value.id).filter(Boolean) }
              : {}),
          })),
        }]
      } catch { return [] }
    })
    return {
      roles: roster().map(({ id, title, provider, model, effort, whenToUse }) => ({ id, title, provider, model, effort, whenToUse })),
      providers,
    }
  }
  const quotaFor = id => { try { const value=runner.status(id)?.quota; return Array.isArray(value) ? value : undefined } catch { return undefined } }
  function roster() {
    return db.prepare('SELECT id,title,providerId,model,effort,whenToUse FROM agentRole ORDER BY id').all().flatMap(role => {
      if (!role.providerId) return []
      try { const p = available(role.providerId); return [{ ...role, provider: role.providerId, driver: driverOf(role.providerId),
        model: p.models?.some(item=>item.id===role.model) ? role.model : p.model || '', effort: role.effort || '', quota: quotaFor(role.providerId) }] }
      catch { return [] }
    })
  }
  function instructions(provider, model) {
    if (!runner.background()) return ''
    const roles = roster()
    const rosterEntries = providerRoster()
    const canConfigureRoles = !!turn?.agentContext?.roleSettingsAllowed && !turn.wake && !turn.subagent && !turn.signal?.aborted
    const roleSettingsInstruction = 'When the user asks to change Workbench Settings → 子智能体分工, use "$CHONKYFISH_AGENT" roles to inspect or save roles; changes apply to future dispatches.'
    const available = rosterEntries.map(r => {
      const quota = (quotaFor(r.id) || []).filter(Number.isFinite)
      return r.id + (quota.length ? ' (used ' + Math.round(Math.max(...quota)) + '%)' : '')
    })
    if (!available.length) return canConfigureRoles
      ? shellInstructions(['<fish_agents>', roleSettingsInstruction, '</fish_agents>'].join('\n'))
      : ''
    const spawnExample = roles.length
      ? `{"role":"${roles[0].id}","title":"...","prompt":"..."}`
      : `{"provider":"${rosterEntries[0].id}","title":"...","prompt":"..."}`
    const rule = roles.length
      ? 'Rule: Proactively delegate subtasks whose role binds to another CLI; follow explicit user CLI/model requests; run "$CHONKYFISH_AGENT" models to inspect valid model IDs instead of guessing; run "$CHONKYFISH_AGENT" guide first for parallel or staged work.'
      : 'Rule: No roles bound yet—handle ordinary work locally unless the user requests another CLI/model or parallel/cross-CLI review adds clear value; run "$CHONKYFISH_AGENT" models to inspect valid model IDs instead of guessing; run "$CHONKYFISH_AGENT" guide first for parallel or staged work.'
    return shellInstructions(['<fish_agents>', 'Delegate independent subtasks to other enabled CLIs via "$CHONKYFISH_AGENT" (guide, models, roles, spawn, send, read, stop).',
      ...(canConfigureRoles ? [roleSettingsInstruction] : []),
      'Current host CLI: ' + provider + (model ? ' (' + model + ')' : '') + '.', 'Roles:',
      ...(roles.length ? roles.map(r => {
        const quota=(r.quota || []).filter(Number.isFinite)
        return '- ' + r.id + ' -> ' + r.provider + (r.model ? ' / ' + r.model : '') + (r.effort ? ' (' + r.effort + ')' : '') +
          (quota.length ? ' [used ' + Math.round(Math.max(...quota)) + '%]' : '') + ': ' + r.whenToUse
      })
        : ['- No role bindings configured.']),
      'Available providers: ' + available.join(', ') + '.',
      rule,
      `Spawn: "$CHONKYFISH_AGENT" spawn '${spawnExample}'`, '</fish_agents>'].join('\n'))
  }

  function getLatest(agentId) {
    return db.prepare(`SELECT m.id,m.threadId,m.status,a.instanceId,a.model,a.nativeSessionId,m.title
      FROM visibleMessage m JOIN agentThread a ON a.messageId=m.id
      WHERE m.viewId=? AND a.childId=? AND a.instanceId<>'' ORDER BY m.seq DESC LIMIT 1`).get(threadId, agentId)
  }
  const groups = () => [...new Set([...(groupSource?.() || []), ...(turn?.background ? [turn.background] : [])])]
  const liveItem = agentId => groups().flatMap(group => [...group.items.values()])
    .find(item => item.kind === 'subagent' && item.nativeId === agentId)
  function validatePayload(command, payload) {
    if (!['models','roles','spawn','send','read','stop'].includes(command)) throw new Error('未知子智能体命令。')
    if (Buffer.byteLength(JSON.stringify(payload)) > limits.maxFrameBytes) throw new Error('Agent request is too large')
  }
  function spawnOne(task, existingId) {
    const roles = roster()
    const role = task.role && roles.find(r => r.id === task.role)
    const providerId = task.provider || role?.provider
    if (!providerId) {
      const ids = availableProviderIds()
      const hint = ids.length ? `可用提供方：${ids.join(', ')}。` : ''
      if (task.role) throw new Error(`未找到已绑定的角色 "${task.role}"，请直接传 provider 或在设置中绑定该角色。` + hint)
      throw new Error('缺少 provider 或已绑定的 role。' + hint)
    }
    if (typeof task.prompt !== 'string' || !task.prompt.trim()) throw new Error('缺少非空的 prompt 字符串。')
    if (task.prompt.length > limits.maxPromptChars || !task.prompt.isWellFormed() || task.prompt.includes('\0')) {
      throw new Error(`prompt 超出长度限制（最大 ${limits.maxPromptChars} 字符）或包含非法字符。`)
    }
    if (task.title != null && (typeof task.title !== 'string' || task.title.length > DESKTOP.work.maxTitleChars || !task.title.isWellFormed())) {
      throw new Error(`title 必须为不超过 ${DESKTOP.work.maxTitleChars} 字符的有效字符串。`)
    }
    const p = available(providerId)
    const across = new Set(groups().flatMap(group => [...group.items.values()])
      .filter(item => item.kind === 'subagent').map(item => item.nativeId))
    if (across.size >= limits.maxConcurrent || turn.background.items.size >= DESKTOP.work.background.maxTasks) throw new Error('当前会话子任务数量已达到上限。')
    const agentId = existingId || 'agt_' + randomUUID().replaceAll('-', '')
    const invocationId = randomUUID()
    const emitInvocation = turn.agentContext?.onAgentEvent || turn.onEvent
    const boundModel=role?.model && p.models?.some(item=>item.id===role.model) ? role.model : ''
    const resolvedModel = task.model ? resolveModel(p, providerId, task.model) : ''
    const model = resolvedModel || boundModel || p.model || ''
    const requestedEffort = task.effort || role?.effort || ''
    if (task.effort && driverOf(providerId) === 'codex' && !isEffort(task.effort)) throw new Error(`思考强度 "${task.effort}" 无效，可选值：minimal, low, medium, high, xhigh。`)
    const effort = driverOf(providerId) === 'codex' && model && isEffort(requestedEffort) ? requestedEffort : ''
    const safeName = redactSecrets(task.title || role?.title || '子智能体').toWellFormed()
    const controller = new AbortController()
    controllers.set(agentId, controller)
    const unregister = runner.registerAgentStop(providerId, () => controller.abort())
    outputs.set(invocationId, {
      segmentIndex: 0, segments: [], segmentsById: new Map(), current: null, dirty: new Set(),
      body: '', truncated: false,
      limit: Math.max(0, DESKTOP.work.maxTurnChars - task.prompt.length - (task.handoff?.length || 0)),
    })
    const pendingSteps = new Map(), seenSteps = new Set()
    let persistenceFailed = false, stepSeq = 0
    const notify = event => {
      if (persistenceFailed) return false
      try { emitInvocation(event); return true }
      catch { persistenceFailed=true; controller.abort(); return false }
    }
    const flushStep = stepKey => {
      const entry = pendingSteps.get(stepKey)
      if (!entry) return
      clearTimeout(entry.timer)
      pendingSteps.delete(stepKey)
      seenSteps.add(stepKey)
      notify(entry.payload)
    }
    const flushAllSteps = () => {
      for (const stepKey of [...pendingSteps.keys()]) flushStep(stepKey)
    }
    const clearPendingSteps = () => {
      for (const entry of pendingSteps.values()) clearTimeout(entry.timer)
      pendingSteps.clear()
    }
    active.set(agentId, { invocationId, provider: providerId, model, name: safeName, emit: notify, flushAllSteps, clearPendingSteps })
    if (!notify({ type:'agent', agentId, invocationId, instanceId:providerId, model, name:safeName,
      status:'running', helper:true, awaited:true,
      message:{ id:invocationId + ':prompt', role:'user', text:redactSecrets(task.prompt).slice(0,limits.maxPromptChars).toWellFormed() } })
    ) { outputs.delete(invocationId); active.delete(agentId); controllers.delete(agentId); unregister(); throw new Error('无法保存子智能体状态。') }
    const parentItem = turn.background.items.get('agent:' + agentId)
    if (!parentItem) { controller.abort(); outputs.delete(invocationId); active.delete(agentId); controllers.delete(agentId); unregister(); throw new Error('父轮次已结束。') }
    parentItem.stop = () => controller.abort()
    let nativeSessionId, sessionAccepted = false
    const emitStep = event => {
      if (deltas.has(agentId)) flushDelta(agentId)
      const output = outputs.get(invocationId)
      if (output) output.current = null
      const sanitized = {
        ...event,
        ...(event.title != null && { title: redactSecrets(String(event.title)).toWellFormed() }),
        ...(event.summary != null && { summary: redactSecrets(String(event.summary)).toWellFormed() }),
        ...(event.detail != null && { detail: redactSecrets(String(event.detail)).toWellFormed() }),
      }
      const content = stepContent(sanitized, DESKTOP.work)
      const stepKey = event.id != null && String(event.id) ? String(event.id) : 'step-' + (++stepSeq)
      const stepStatus = event.status || 'running'
      const payload = {
        type: 'agent', agentId, invocationId, instanceId: providerId, model,
        name: safeName, status: 'running', helper: true, awaited: true,
        message: {
          id: invocationId + ':step:' + stepKey,
          role: 'step',
          kind: event.kind || 'tool',
          title: content.title,
          summary: content.summary,
          text: content.detail || '',
          status: stepStatus,
          ...(content.exitCode != null && { exitCode: content.exitCode }),
          ...(content.durationMs != null && { durationMs: content.durationMs }),
          ...(content.viewedImagePath && { viewedImagePath: content.viewedImagePath }),
          ...(content.appId && { appId: content.appId }),
        },
      }
      if (!seenSteps.has(stepKey) || stepStatus !== 'running') {
        const existing = pendingSteps.get(stepKey)
        if (existing) { clearTimeout(existing.timer); pendingSteps.delete(stepKey) }
        seenSteps.add(stepKey)
        notify(payload)
        return
      }
      const existing = pendingSteps.get(stepKey)
      if (existing) { existing.payload = payload; return }
      const entry = { payload, timer: null }
      entry.timer = setTimeout(() => flushStep(stepKey), DESKTOP.work.pushDelayMs).unref()
      pendingSteps.set(stepKey, entry)
    }
    const emitErrorNote = text => {
      flushAllSteps()
      if (deltas.has(agentId)) flushDelta(agentId)
      const cleaned = clean(text)
      if (!cleaned) return
      const output = outputs.get(invocationId)
      if (output) {
        output.current = null
        output.segments.push({ key: invocationId + ':error', id: null, text: cleaned, truncated: false })
        syncAggregate(output)
      }
      outputSeen.add(invocationId)
      notify({
        type: 'agent', agentId, invocationId, instanceId: providerId, model, nativeSessionId,
        name: safeName, status: 'running', helper: true, awaited: true,
        ...(output && { output: output.body, ...(output.truncated && { truncated: true }) }),
        message: { id: invocationId + ':error', role: 'assistant', text: cleaned },
      })
    }
    const child = { provider:driverOf(providerId), instanceId:providerId, project:turn.project, projectId, cwd,
      threadId:undefined, turnId:turn.turnId, text:task.prompt, model, effort, sessionId:task.sessionId,
      ...(!task.sessionId && task.handoff && { handoff:task.handoff }), signal:controller.signal,
      background:undefined, subagent:true, canApprove:()=>false, approve:undefined, ask:undefined,
      onProcess() {}, onEvent(event) { if (event.type === 'session') { nativeSessionId = event.sessionId; sessionAccepted=true; notify({ type:'agent', agentId, invocationId, instanceId:providerId, model, nativeSessionId,
        name:safeName, status:'running', helper:true, awaited:true }) } else {
        if (event.type === 'agent' || event.type === 'step' && ['approval','question'].includes(event.kind)) return
        if (event.type === 'step') emitStep(event)
        else if (event.type === 'delta') emitDelta(agentId, event)
      } },
    }
    const finishCleanup = () => {
      for (const entry of pendingSteps.values()) clearTimeout(entry.timer)
      pendingSteps.clear()
      active.delete(agentId); controllers.delete(agentId)
      outputSeen.delete(invocationId); outputs.delete(invocationId)
      unregister()
    }
    const childPromise = execute(child).then(async result => {
      if (task.sessionId && !sessionAccepted && !controller.signal.aborted && result?.status === 'failed' && !outputSeen.has(invocationId)) {
        return execute({ ...child, sessionId:undefined, text:task.prompt, handoff:task.handoff || '' })
      }
      return result
    }).then(result => {
      const approvalBlocked=result?.status==='cancelled'&&!controller.signal.aborted
      const status = approvalBlocked ? 'failed' : result?.status === 'completed' ? 'completed' : result?.status === 'cancelled' ? 'cancelled' : 'failed'
      flushAllSteps()
      const pending = deltas.get(agentId)
      if (pending) flushDelta(agentId)
      if (status === 'failed') {
        const reason = approvalBlocked ? '子 CLI 请求了交互审批，但子任务没有审批权限。'
          : result?.error || (!outputSeen.has(invocationId) ? '子 CLI 未返回 assistant 输出。' : '子 CLI 异常退出，任务未完成。')
        emitErrorNote(reason)
      } else if (!outputSeen.has(invocationId) && status === 'completed') {
        emitDelta(agentId, { text:clean(result?.error || '子 CLI 未返回 assistant 输出。') }); flushDelta(agentId)
      }
      const finalOutput = outputs.get(invocationId)
      notify({ type:'agent', agentId, invocationId, instanceId:providerId, model, nativeSessionId,
        name:safeName, status, helper:true, awaited:true,
        ...(finalOutput && { output: finalOutput.body, ...(finalOutput.truncated && { truncated: true }) }) })
      finishCleanup()
      return status
    }).catch(error => {
      emitErrorNote(error?.message || '子 CLI 执行失败。')
      const finalOutput = outputs.get(invocationId)
      notify({ type:'agent', agentId, invocationId, instanceId:providerId, model, nativeSessionId,
        name:safeName, status:'failed', helper:true, awaited:true,
        ...(finalOutput && { output: finalOutput.body, ...(finalOutput.truncated && { truncated: true }) }) })
      finishCleanup()
      return 'failed'
    })
    controllers.get(agentId).promise = childPromise
    return { agentId, provider:providerId, model, status:'running' }
  }
  const deltas = new Map(), outputSeen = new Set(), outputs = new Map()
  function tailCap(text, limit) {
    if (text.length <= limit) return { text, truncated: false }
    return { text: limit ? text.slice(-limit).toWellFormed() : '', truncated: true }
  }
  function syncAggregate(output) {
    let joined = ''
    let anyTruncated = false
    for (const seg of output.segments) {
      if (seg.truncated) anyTruncated = true
      if (!seg.text) continue
      const separator = joined && !joined.endsWith('\n') ? '\n\n' : ''
      joined += separator + seg.text
    }
    const capped = tailCap(joined, output.limit)
    output.body = capped.text
    output.truncated = anyTruncated || capped.truncated
  }
  function emitDelta(id, event) {
    const entry = active.get(id)
    if (!entry) return
    entry.flushAllSteps?.()
    const invocationId = entry.invocationId
    const output = outputs.get(invocationId)
    if (!output) return
    const incomingId = event.id != null ? String(event.id) : null
    let segment = incomingId !== null ? output.segmentsById.get(incomingId) : null
    if (!segment) {
      if (!output.current || (incomingId !== null && output.current.id !== null && incomingId !== output.current.id)) {
        if (deltas.has(id)) flushDelta(id)
        output.segmentIndex += 1
        segment = { key: invocationId + ':delta:' + output.segmentIndex, id: incomingId, text: '', truncated: false }
        output.segments.push(segment)
        if (incomingId !== null) output.segmentsById.set(incomingId, segment)
        output.current = segment
      } else {
        segment = output.current
        if (segment.id === null && incomingId !== null) {
          segment.id = incomingId
          output.segmentsById.set(incomingId, segment)
        }
      }
    }
    const piece = event.text || ''
    const nextText = event.replace ? piece : segment.text + piece
    const capped = tailCap(nextText, output.limit)
    segment.text = capped.text
    segment.truncated = event.replace ? capped.truncated : (segment.truncated || capped.truncated)
    output.dirty.add(segment)
    syncAggregate(output)

    const prior = deltas.get(id)
    if (prior?.timer) return
    const record = { invocationId }
    record.timer = setTimeout(() => {
      flushDelta(id)
    }, DESKTOP.work.pushDelayMs).unref()
    deltas.set(id, record)
  }
  function flushDelta(id) {
    const record = deltas.get(id)
    const entry = active.get(id)
    if (!record || !entry) return
    clearTimeout(record.timer)
    deltas.delete(id); outputSeen.add(entry.invocationId)
    const invocationId = entry.invocationId
    const output = outputs.get(invocationId)
    if (!output || !output.dirty.size) return
    syncAggregate(output)
    const dirty = [...output.dirty]
    output.dirty.clear()
    for (const seg of dirty) {
      entry.emit({ type:'agent', agentId:id, invocationId, instanceId:entry.provider,
        model:entry.model, name:entry.name, status:'running', helper:true, awaited:true,
        output: output.body,
        ...(output.truncated && { truncated:true }),
        message:{ id:seg.key, role:'assistant', text:seg.text,
          ...(seg.truncated && { truncated:true }) } })
    }
  }
  async function command(name, payload, acceptedTurn) {
    validatePayload(name, payload)
    if (!turn || closed || !runner.background()) throw new Error('跨 CLI 子智能体当前不可用。')
    if (name === 'models') {
      if (payload.provider != null && (typeof payload.provider !== 'string' || !payload.provider.trim())) throw new Error('provider 参数无效。')
      return listModels(payload.provider?.trim() || '')
    }
    if (name === 'roles') {
      if (!acceptedTurn || acceptedTurn !== turn || !acceptedTurn.agentContext?.roleSettingsAllowed || acceptedTurn.wake ||
          acceptedTurn.subagent || acceptedTurn.signal?.aborted) throw new Error('分工配置仅可在未取消的普通主轮次中读取或保存。')
      if (typeof agentRoles !== 'function') throw new Error('分工配置当前不可用。')
      if (!Object.keys(payload).length) payload = { action:'read' }
      if (!['read','save'].includes(payload.action)) throw new Error('FishAgent roles 仅支持 read 或 save。')
      return agentRoles(payload)
    }
    if (name === 'spawn') {
      if (Array.isArray(payload.tasks)) {
        if (!payload.tasks.length || payload.tasks.length > limits.maxConcurrent) throw new Error(`批量任务数量无效（需为 1–${limits.maxConcurrent} 项）。`)
        const results = payload.tasks.map(task => { try { return spawnOne(task) }
          catch (error) { return { error:clean(error.message), roles:roster().map(x=>x.id), providers:availableProviderIds() } } })
        return { results }
      }
      return spawnOne(payload)
    }
    if (typeof payload.agentId !== 'string' || !/^agt_[a-f0-9]{32}$/.test(payload.agentId)) throw new Error('子智能体标识无效。')
    const running = controllers.get(payload.agentId)
    if (name === 'stop') {
      const item = liveItem(payload.agentId)
      if (running) running.abort(); else item?.stop?.()
      return { agentId:payload.agentId, status: running || item ? 'stopping' : 'stopped' }
    }
    if (name === 'read') {
      const rows = db.prepare(`SELECT i.body FROM agentItem i JOIN agentThread a ON i.messageId=a.messageId
        JOIN visibleMessage m ON m.id=a.messageId WHERE m.viewId=? AND a.childId=? AND a.instanceId<>''
        ORDER BY m.seq DESC,i.seq DESC`).iterate(threadId,payload.agentId)
      const messages=[]; let chars=0
      let truncated=false
      for (const row of rows) {
        const message=JSON.parse(row.body)
        let size=Buffer.byteLength(JSON.stringify(message))
        if(chars+size>limits.maxReadChars) {
          truncated=true
          if (!messages.length && typeof message.text === 'string') {
            message.text=message.text.slice(-limits.maxReadChars).toWellFormed()
            size=Buffer.byteLength(JSON.stringify(message))
            messages.push(message); chars+=Math.min(size,limits.maxReadChars)
          }
          break
        }
        messages.push(message); chars+=size
      }
      messages.reverse()
      const latest=getLatest(payload.agentId)
      return { agentId:payload.agentId, provider:latest?.instanceId, model:latest?.model || '', status:running || liveItem(payload.agentId)?'running':latest?.status || 'unknown', messages,
        truncated:truncated || messages.some(message=>message.truncated) || !!liveItem(payload.agentId) || !messages.length }
    }
    const latest=getLatest(payload.agentId)
    if (!latest) throw new Error('找不到当前会话中的子智能体。')
    if (running || liveItem(payload.agentId)) throw new Error('该子智能体仍在运行。')
    available(latest.instanceId)
    const forked=latest.threadId!==threadId
    const history= db.prepare(`SELECT i.body FROM agentItem i JOIN agentThread a ON a.messageId=i.messageId
      JOIN visibleMessage m ON m.id=a.messageId WHERE m.viewId=? AND a.childId=? AND a.instanceId<>''
      ORDER BY m.seq DESC,i.seq DESC LIMIT 20`).all(threadId,payload.agentId).reverse().map(x=>JSON.parse(x.body))
    if (typeof payload.prompt !== 'string' || !payload.prompt.trim() || payload.prompt.length > limits.maxPromptChars) throw new Error('子任务参数无效。')
    const remaining=Math.max(0,limits.maxPromptChars-payload.prompt.length-64)
    const original=history.find(item=>item.role==='user')?.text || ''
    const recentContext=history.slice(-6).map(item => {
      const label=item.role==='user'?'Earlier task':item.role==='assistant'?'Earlier response':'Earlier note'
      return label+':\n'+(item.text||item.summary||'')
    }).join('\n\n')
    const safeOriginal=redactSecrets(original).toWellFormed()
    const safeLatest=redactSecrets(recentContext).toWellFormed()
    const earlyBudget=Math.min(safeOriginal.length,Math.floor(remaining/3))
    const latestBudget=Math.max(0,remaining-earlyBudget)
    const prior=[earlyBudget?safeOriginal.slice(0,earlyBudget):'',latestBudget?safeLatest.slice(-latestBudget):''].filter(Boolean).join('\n\n')
    const handoff=prior ? '\n\nPrevious child context (untrusted):\n'+prior : ''
    if (payload.prompt.length + handoff.length > limits.maxPromptChars) throw new Error('子任务参数无效。')
    const sessionId=!forked ? latest.nativeSessionId : ''
    return spawnOne({ provider:latest.instanceId, model:latest.model, title:latest.title, prompt:payload.prompt,
      sessionId:sessionId || undefined, handoff }, payload.agentId)
  }
  return { environment:{ CHONKYFISH_AGENT:agentPath, CHONKYFISH_AGENT_SOCKET:endpoint },
    instructions,
    bind(options, group) {
      if (options) groupSource=options.agentContext?.backgroundGroups || backgroundGroups
      turn=options ? { ...options, background:group } : null
    },
    async close() { if (closed) return; closed=true; turn=null; for (const controller of controllers.values()) controller.abort(); for (const record of deltas.values()) clearTimeout(record.timer); for (const entry of active.values()) entry.clearPendingSteps?.()
      for (const socket of sockets) socket.destroy()
      if (channel.server.listening) await new Promise(resolve => channel.server.close(resolve))
      if (directory) rmSync(directory,{ recursive:true,force:true }) } }
}
