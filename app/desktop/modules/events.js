/**
 * 桌面版事件引擎模块：对齐 DSH Host startEventEngine 的采集、提取与查询契约。
 *
 * 与 DSH 的差异仅在「来源」与「模型出口」：
 *   - 采集与回读来源从 DSH session/event + sessionQuery 换成 fish-runtime 的
 *     'message' / 'turn/start' / 'turn/end' / 'reset' 事件与 runtime.getEntries()；
 *   - 提取模型从 DSH ctx.get('llm') 换成当前激活的 OpenAI 兼容模型
 *     （getActiveProvider + app/shared/models）；未配置模型时只采集不提取。
 *   - 只读模式（hostMode.readOnly）下不安装，由插件单独装配只读查询。
 */
import { createEventEngine } from '../../../core/modules/event-engine/engine.js'
import { handleEventsRequest } from '../../../core/modules/event-engine/delivery/query.js'
import { makeRecordId, messageText, toIsoTime } from '../../../core/modules/event-engine/domain/contracts.js'
import { createExtractor, resolveModelFromId } from '../../../core/modules/event-engine/extraction/extractor.js'
import { createExtractionRunner } from '../../../core/modules/event-engine/extraction/runner.js'
import { createTurnCollector, toEventEngineEvent, toEventEngineSession } from '../../dsh/adapters/event-engine/dsh-source.js'
import { fetchWithRetry, formatHttpError, readSseRecords } from '../../shared/models/openai-stream.js'
import { getActiveProvider, readModelsState } from '../../shared/models/store.js'
import { platform } from '../../shared/platform/index.js'
import * as persistence from '../../shared/storage/event-engine/sqlite.js'

const RETAINED_RECORD_FALLBACK = 200

function entryTimeMs(at) {
  if (typeof at === 'number' && Number.isFinite(at)) return at
  if (typeof at === 'string' && at.trim()) {
    const parsed = Date.parse(at)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.now()
}

/** 构造满足 core/isFishSession 判定的桌面会话对象，并经 DSH 适配器投影。 */
export function toDesktopEventSession({ sessionId, workspaceRoot, preset, provider = null }) {
  const header = {
    id: sessionId,
    cwd: workspaceRoot,
    agentPreset: preset,
    origin: 'desktop',
    delegationDepth: 0,
  }
  const session = {
    id: sessionId,
    header,
    requestContext: provider?.id && provider?.model
      ? () => ({ provider: provider.id, model: provider.model })
      : undefined,
  }
  return toEventEngineSession(session)
}

/**
 * 桌面来源适配器：把 fish-runtime 事件桥接为 DSH session/event 顺序，并支持按 seq 回读原文。
 * 注意 fish-runtime.send / deliver 会先发 'message' 再发 'turn/start'，这里按队列配对，
 * 确保触发 turn 的用户消息拿到比 turn/start 更大的 seq 并正确入队。
 */
export function createDesktopTurnBridge({ runtime, engine, resources, getProvider }) {
  const sessionId = runtime.sessionId
  const turnRow = engine.db.prepare('SELECT COALESCE(MAX(turn), 0) AS n FROM extraction_jobs WHERE session_id = ?').get(sessionId)
  const jobSeqRow = engine.db.prepare('SELECT COALESCE(MAX(to_seq), 0) AS n FROM extraction_jobs WHERE session_id = ?').get(sessionId)
  const cursorSeq = engine.getCursor(sessionId)

  let seqCounter = Math.max(0, Number(cursorSeq) || 0, Number(jobSeqRow?.n) || 0)
  let turnCounter = Number(turnRow?.n) || 0
  let currentEpoch = runtime.epoch
  let activeTurn = null
  const pendingTurnUsers = []
  const seqRecords = new Map()
  const disposers = []

  function syncEpoch(nextEpoch) {
    if (!nextEpoch || nextEpoch === currentEpoch) return
    currentEpoch = nextEpoch
    pendingTurnUsers.length = 0
    activeTurn = null
    engine.forgetSession(sessionId)
  }

  function currentSession() {
    let provider = null
    try { provider = getProvider?.() || null } catch { provider = null }
    return toDesktopEventSession({
      sessionId,
      workspaceRoot: resources.paths.workspace,
      preset: resources.spec.PRESET,
      provider,
    })
  }

  function feedEvent(type, data, { time = Date.now(), surfaceOp = 'append' } = {}) {
    const seq = ++seqCounter
    const event = toEventEngineEvent({
      type,
      seq,
      time,
      surface: 'current',
      surfaceOp,
      data,
    })
    engine.feed(currentSession(), event)
    return seq
  }

  disposers.push(runtime.on('message', (entry, session) => {
    syncEpoch(session?.epoch ?? runtime.epoch)
    if (!entry || typeof entry.role !== 'string') return
    if (entry.role === 'user') {
      pendingTurnUsers.push(entry)
      return
    }
    if (entry.role === 'assistant') {
      if (entry.error === true) return
      if (!activeTurn) return
      const time = entryTimeMs(entry.at)
      const seq = feedEvent('assistant/message', {
        turn: activeTurn.turn,
        message: { role: 'assistant', content: entry.content },
      }, { time })
      seqRecords.set(seq, {
        entryId: entry.id,
        epoch: currentEpoch,
        turn: activeTurn.turn,
        sourceKind: 'assistant_message',
        observedAt: toIsoTime(time),
        snapshot: entry,
      })
    }
  }))

  disposers.push(runtime.on('turn/start', (info, session) => {
    syncEpoch(session?.epoch ?? runtime.epoch)
    const turn = ++turnCounter
    activeTurn = { turn, epoch: currentEpoch }
    feedEvent('turn/start', { turn }, { time: Date.now() })

    const userEntry = pendingTurnUsers.shift()
    if (userEntry) {
      const time = entryTimeMs(userEntry.at)
      const source = userEntry.source
        ? { ...userEntry.source }
        : (info?.source ? { ...info.source } : { kind: 'user' })
      const seq = feedEvent('user/message', {
        content: userEntry.content,
        source,
      }, { time })
      seqRecords.set(seq, {
        entryId: userEntry.id,
        epoch: currentEpoch,
        turn,
        sourceKind: 'user_message',
        observedAt: toIsoTime(time),
        snapshot: userEntry,
      })
    } else if (info?.source && info.source.kind !== 'user') {
      feedEvent('user/message', {
        content: '',
        source: { ...info.source },
      }, { time: Date.now() })
    }
  }))

  disposers.push(runtime.on('turn/end', (info, session) => {
    const incomingEpoch = session?.epoch ?? runtime.epoch
    if (incomingEpoch !== currentEpoch) {
      syncEpoch(incomingEpoch)
      feedEvent('turn/end', { turn: 0, reason: { kind: 'aborted' } }, { time: Date.now() })
      return
    }
    const turn = activeTurn ? activeTurn.turn : 0
    activeTurn = null
    feedEvent('turn/end', {
      turn,
      reason: info?.error ? { kind: 'error' } : { kind: 'completed' },
    }, { time: Date.now() })
  }))

  disposers.push(runtime.on('reset', session => {
    syncEpoch(session?.epoch ?? runtime.epoch)
  }))

  async function loadTurnRecords({ sessionId: targetSessionId, fromSeq, toSeq }) {
    if (targetSessionId !== sessionId) return []
    const liveEntries = new Map()
    for (const entry of runtime.getEntries()) {
      if (entry && typeof entry.id === 'string') liveEntries.set(entry.id, entry)
    }
    const records = []
    for (let seq = Number(fromSeq); seq <= Number(toSeq); seq += 1) {
      const meta = seqRecords.get(seq)
      if (!meta) continue
      const entry = (meta.epoch === runtime.epoch ? liveEntries.get(meta.entryId) : null) || meta.snapshot
      if (!entry) continue
      if (entry.role === 'user') {
        if (entry.source && entry.source.kind !== 'user' && entry.source.kind !== 'time-context') {
          return []
        }
        if (entry.source?.kind === 'time-context') continue
      }
      if (entry.role === 'assistant' && entry.error === true) continue
      const text = messageText(entry.content)
      if (text.trim() === '') continue
      records.push({
        recordId: makeRecordId(targetSessionId, seq),
        seq,
        sourceKind: meta.sourceKind,
        observedAt: meta.observedAt,
        text,
      })
    }
    records.sort((a, b) => a.seq - b.seq)
    return records
  }

  function pruneRecords() {
    if (seqRecords.size <= RETAINED_RECORD_FALLBACK) return
    const row = engine.db.prepare(
      `SELECT MIN(from_seq) AS min_seq FROM extraction_jobs
       WHERE session_id = ? AND status IN ('pending', 'processing', 'failed_retryable')`,
    ).get(sessionId)
    const minPending = row?.min_seq == null ? Number.POSITIVE_INFINITY : Number(row.min_seq)
    const cutoff = Math.min(minPending, seqCounter - RETAINED_RECORD_FALLBACK)
    for (const seq of seqRecords.keys()) {
      if (seq < cutoff) seqRecords.delete(seq)
    }
  }

  function dispose() {
    while (disposers.length) {
      const stop = disposers.pop()
      try { stop?.() } catch { /* already gone */ }
    }
    pendingTurnUsers.length = 0
    seqRecords.clear()
  }

  return { loadTurnRecords, pruneRecords, dispose }
}

/** 用当前激活的 OpenAI 兼容模型实现 createExtractor 所需的 llm.stream 接口（兼容 SSE 与 JSON 响应）。 */
export function createDesktopLlm({ modelsFile, fetchImpl = fetch }) {
  return {
    async *stream(request) {
      const { providers, activeId } = readModelsState(modelsFile)
      const matched = (request.provider && providers.find(item => item.id === request.provider))
        || providers.find(item => item.id === activeId)
        || providers[0]
        || null
      if (!matched || !matched.baseUrl) {
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { message: '尚未配置模型厂商', code: 'no_model_configured' } },
        }
        return
      }
      const model = request.model || matched.model
      const messages = []
      if (request.system) messages.push({ role: 'system', content: request.system })
      for (const message of request.messages || []) {
        if (!message || typeof message !== 'object') continue
        messages.push({ role: message.role, content: messageText(message.content) })
      }
      const body = { model, messages, stream: true }
      if (typeof request.temperature === 'number') body.temperature = request.temperature
      if (typeof request.maxTokens === 'number' && request.maxTokens > 0) body.max_tokens = request.maxTokens

      const root = String(matched.baseUrl).replace(/\/$/, '')
      const response = await fetchWithRetry(root + '/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream, application/json',
          ...(matched.apiKey ? { authorization: 'Bearer ' + matched.apiKey } : {}),
        },
        body: JSON.stringify(body),
      }, { fetchImpl, signal: request.signal })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        const error = new Error(formatHttpError(response.status, detail))
        error.code = `http_${response.status}`
        throw error
      }

      const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase()
      if (contentType.includes('application/json')) {
        const payload = await response.json()
        const text = payload?.choices?.[0]?.message?.content ?? ''
        if (typeof text === 'string' && text) yield { type: 'text-delta', text }
        if (payload?.usage) yield { type: 'usage', usage: payload.usage }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }

      for await (const record of readSseRecords(response.body)) {
        const delta = record?.choices?.[0]?.delta
        if (typeof delta?.content === 'string' && delta.content) {
          yield { type: 'text-delta', text: delta.content }
        }
        if (record?.usage) yield { type: 'usage', usage: record.usage }
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

export async function install(runtime, context = {}) {
  const { resources, hostMode, ready = Promise.resolve(), logger, fetchImpl } = context
  const warn = (message, error) => {
    try { logger?.warn?.(message, error) } catch { /* best effort */ }
  }
  if (hostMode?.readOnly || runtime?.readOnly) {
    return { close: async () => {} }
  }

  await ready
  const engineConfig = resources.getConfig().eventEngine
  if (!engineConfig?.enabled) {
    return { close: async () => {} }
  }

  const engine = createEventEngine({
    file: resources.paths.events,
    workspaceRoot: resources.paths.workspace,
    preset: resources.spec.PRESET,
    maxRecordsPerTurn: engineConfig.maxRecordsPerTurn,
    logger,
    pathSemantics: platform,
    createTurnCollector,
    persistence,
  })

  const disposeRoute = runtime.routes.register({
    kind: 'exact',
    path: resources.routes.events,
    handler: (request, response) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405)
        response.end()
        return
      }
      const result = handleEventsRequest({ engine, headers: request.headers, url: request.url })
      const body = JSON.stringify(result.body)
      response.writeHead(result.status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(request.method === 'HEAD' ? undefined : body)
    },
  })

  const activeProvider = () => context.isActive?.('connections.models') === false ? null : getActiveProvider(resources.paths.models)
  const bridge = createDesktopTurnBridge({
    runtime,
    engine,
    resources,
    getProvider: activeProvider,
  })

  const extractor = createExtractor({
    llm: createDesktopLlm({ modelsFile: resources.paths.models, fetchImpl }),
    resolveModel: modelId => {
      const active = activeProvider()
      const fallback = active ? { provider: active.id, model: active.model } : { provider: '', model: '' }
      return resolveModelFromId(modelId, fallback)
    },
    logger,
  })

  const runner = createExtractionRunner({
    engine,
    extractor,
    readTurnRecords: range => bridge.loadTurnRecords(range),
    logger,
  })

  let closed = false
  let inFlight = null
  let activeAbort = null

  async function runOnce({ limit } = {}) {
    if (closed) return null
    if (inFlight) return inFlight
    const provider = activeProvider()
    if (!provider || !provider.baseUrl || !provider.model) {
      // 未配置模型时只采集不提取，待用户配置后再消费队列。
      return null
    }
    const batch = limit ?? resources.getConfig().eventEngine.extractBatch
    activeAbort = new AbortController()
    inFlight = runner.runOnce({ limit: batch, signal: activeAbort.signal })
      .then(summary => {
        bridge.pruneRecords()
        return summary
      })
      .finally(() => {
        inFlight = null
        activeAbort = null
      })
    return inFlight
  }

  const timer = setInterval(() => {
    void runOnce().catch(error => {
      if (!closed && error?.name !== 'AbortError') warn('[chonkyfish] 桌面事件提取轮询失败', error)
    })
  }, engineConfig.extractTickMs)
  timer.unref?.()

  let closing = null
  function close() {
    if (!closing) {
      closing = (async () => {
        closed = true
        clearInterval(timer)
        try { activeAbort?.abort() } catch { /* already gone */ }
        if (inFlight) {
          try { await inFlight } catch { /* aborted or settled */ }
        }
        try { disposeRoute() } catch { /* already gone */ }
        bridge.dispose()
        engine.close()
      })()
    }
    return closing
  }

  return { engine, runner, runOnce, close }
}
