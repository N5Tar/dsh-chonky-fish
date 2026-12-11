/**
 * 桌面版语音宿主模块（/chonkyfish/voice/* 与 /desktop/voice-bundle.js）：
 * 复用 app/dsh/adapters/voice/http.js 的 registerVoiceRoutes 与 app/shared/voice/providers，
 * 将 sessionQuery / sourcePolicy / foreground 桥接到 desktop fish-runtime。
 * 只读模式（hostMode.readOnly）下仅开放能力、设置查看、目录浏览与静态资源读取，拒绝写入或占用通话租约。
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { messageText } from '../../../core/modules/event-engine/domain/contracts.js'
import { DEFAULT_VOICE_CONFIG, validateVoiceConfig } from '../../../core/modules/voice/config.js'
import { registerVoiceRoutes } from '../../dsh/adapters/voice/http.js'
import { runtimeInfo, voiceTtsTarget } from '../../shared/platform/index.js'
import { createVoiceProviders } from '../../shared/voice/providers/index.js'
import { buildVoiceBundle } from '../voice-bundle.js'

const digest = value => createHash('sha256').update(String(value || '')).digest('hex')

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.filter(part => part && part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('')
  }
  return ''
}

function replyJson(res, status, body, head = false) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(head ? undefined : JSON.stringify(body))
}

async function readJsonBody(req, maxBytes) {
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(req.headers?.['content-type'] || '')) {
    throw Object.assign(new Error(), { code: 'UNSUPPORTED_MEDIA_TYPE' })
  }
  let size = 0
  const chunks = []
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part)
    size += chunk.length
    if (size > maxBytes) throw Object.assign(new Error(), { code: 'LIMIT_EXCEEDED' })
    chunks.push(chunk)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)))
  } catch (error) {
    if (error.code) throw error
    throw Object.assign(new Error(), { code: 'INVALID_ARGUMENT' })
  }
}

/** 桌面版语音输入来源策略：跟踪 lease 内登记的语音输入并校验当前会话回复。 */
function createDesktopSourcePolicy({ runtime, maxEntries = 512, now = Date.now } = {}) {
  const registrations = new Map()
  let closed = false
  const key = (sessionId, submissionId) => `${sessionId}\0${submissionId}`

  return {
    register({ conversationRef, inputId, submissionId, text, callRef } = {}) {
      if (closed) throw Object.assign(new Error('Voice source policy is closed'), { code: 'VOICE_SOURCE_CLOSED', outcome: 'not_applied' })
      const sessionId = conversationRef?.conversationId
      if (sessionId !== runtime.sessionId || typeof inputId !== 'string' || !inputId || typeof submissionId !== 'string' || !submissionId || typeof text !== 'string' || !text.trim()) {
        throw Object.assign(new Error('Invalid voice source registration'), { code: 'INVALID_ARGUMENT', outcome: 'not_applied' })
      }
      const id = key(sessionId, submissionId)
      const textDigest = digest(text)
      const old = registrations.get(id)
      if (old) {
        if (old.textDigest !== textDigest || old.inputId !== inputId || old.callId !== (callRef?.callId || null)) {
          throw Object.assign(new Error('Voice source registration conflicts'), { code: 'VOICE_SOURCE_CONFLICT', outcome: 'not_applied' })
        }
        return { registered: true, duplicate: true }
      }
      if (registrations.size >= maxEntries) {
        throw Object.assign(new Error('Voice source registration capacity is full'), { code: 'VOICE_SOURCE_CAPACITY', outcome: 'not_applied' })
      }
      registrations.set(id, { sessionId, inputId, submissionId, textDigest, callId: callRef?.callId || null, createdAt: now() })
      return { registered: true }
    },
    release({ conversationRef, submissionId, callRef } = {}) {
      if (!conversationRef?.conversationId || typeof submissionId !== 'string') return false
      const id = key(conversationRef.conversationId, submissionId)
      const row = registrations.get(id)
      if (!row || (row.callId && row.callId !== callRef?.callId)) return false
      return registrations.delete(id)
    },
    assertReply({ conversationRef, source, event } = {}) {
      if (conversationRef?.conversationId !== runtime.sessionId || source?.sessionId !== runtime.sessionId) return false
      if (event?.type !== 'assistant/message' || event.seq !== source.seq) return false
      if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return false
      const entry = runtime.getEntries()[source.seq]
      if (!entry || entry.role !== 'assistant' || entry.error) return false
      return digest(textOf(entry.content)) === digest(messageText(event.data?.message?.content))
    },
    authorizeSession({ sessionId } = {}) {
      return sessionId === runtime.sessionId
    },
    render() {
      return ''
    },
    close() {
      closed = true
      registrations.clear()
    },
  }
}

/** 桌面版前台打断控制：把 inspect / interrupt / query 映射到 runtime.isRunning / runtime.stop。 */
function createDesktopForeground({ runtime } = {}) {
  let turnCounter = 0
  let activeTurn = null
  const receipts = new Map()

  const offStart = runtime.on('turn/start', () => {
    turnCounter += 1
    const turnId = `desktop:${runtime.sessionId}:turn:${turnCounter}`
    activeTurn = {
      turn: turnCounter,
      expected: {
        conversationTurnId: turnId,
        responseId: `${turnId}:resp`,
        stepId: `${turnCounter}:1`,
      },
    }
  })
  const offEnd = runtime.on('turn/end', () => {
    activeTurn = null
  })
  const offReset = runtime.on('reset', () => {
    activeTurn = null
  })

  const expectedEquals = (left, right) => Boolean(
    left && right
    && left.conversationTurnId === right.conversationTurnId
    && left.responseId === right.responseId
    && left.stepId === right.stepId
  )

  return {
    async inspect(ref) {
      if (!ref || ref.conversationId !== runtime.sessionId) {
        return { available: false, valid: false, reason: 'stale' }
      }
      if (!runtime.isRunning() || !activeTurn) {
        return { available: false, valid: true, reason: 'unavailable', running: false }
      }
      return { available: true, valid: true, running: true, expected: { ...activeTurn.expected } }
    },
    async interrupt(request) {
      const { conversationRef: ref, interruptionId, expected, acceptedInputId, acceptedSubmissionId } = request || {}
      if (!ref || ref.conversationId !== runtime.sessionId) return { status: 'stale' }
      if (typeof interruptionId !== 'string' || !interruptionId || typeof acceptedInputId !== 'string' || !acceptedInputId || typeof acceptedSubmissionId !== 'string' || !acceptedSubmissionId) {
        return { status: 'unavailable', reason: 'invalid' }
      }
      const key = `${ref.conversationId}\0${interruptionId}`
      const fingerprint = JSON.stringify([expected?.conversationTurnId, expected?.responseId, expected?.stepId, acceptedInputId, acceptedSubmissionId])
      const existing = receipts.get(key)
      if (existing) {
        return existing.fingerprint === fingerprint ? existing.result : { status: 'unavailable', reason: 'conflict' }
      }
      if (!runtime.isRunning() || !activeTurn || !expectedEquals(activeTurn.expected, expected)) {
        return { status: 'stale' }
      }
      runtime.stop()
      const result = { status: 'applied', interruptionId }
      receipts.set(key, { fingerprint, result })
      if (receipts.size > 512) receipts.delete(receipts.keys().next().value)
      return result
    },
    async query({ conversationRef, interruptionId } = {}) {
      if (!conversationRef || typeof interruptionId !== 'string') return { status: 'unavailable', reason: 'not-found' }
      return receipts.get(`${conversationRef.conversationId}\0${interruptionId}`)?.result || { status: 'unavailable', reason: 'not-found' }
    },
    dispose() {
      try { offStart?.() } catch {}
      try { offEnd?.() } catch {}
      try { offReset?.() } catch {}
      receipts.clear()
      activeTurn = null
    },
  }
}

/** 桌面版会话事件查询适配：将 runtime.getEntries() 投影为 registerVoiceRoutes 期望的事件结构。 */
function createDesktopSessionQuery({ runtime } = {}) {
  return {
    async listEvents(sessionId) {
      if (sessionId !== runtime.sessionId) return []
      const entries = runtime.getEntries()
      const out = []
      for (let seq = 0; seq < entries.length; seq += 1) {
        const entry = entries[seq]
        if (!entry || entry.role !== 'assistant' || entry.error || !textOf(entry.content).trim()) continue
        out.push({ seq, type: 'assistant/message', surface: 'current' })
      }
      return out
    },
    async readEvent({ sessionId, seq } = {}) {
      if (sessionId !== runtime.sessionId || !Number.isSafeInteger(seq) || seq < 0) return { target: null }
      const entry = runtime.getEntries()[seq]
      const text = entry && entry.role === 'assistant' && !entry.error ? textOf(entry.content) : ''
      if (!text.trim()) return { target: null }
      return {
        target: {
          seq,
          type: 'assistant/message',
          surface: 'current',
          surfaceOp: 'append',
          data: {
            turn: seq,
            step: 1,
            message: { role: 'assistant', content: [{ type: 'text', text }] },
          },
        },
      }
    },
  }
}

/** 注册 /desktop/voice-bundle.js，返回浏览器端 ChonkyFishVoiceBundle IIFE。 */
function registerVoiceBundleRoute(runtime) {
  return runtime.routes.register({
    kind: 'exact',
    path: '/desktop/voice-bundle.js',
    handler: (request, response) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        replyJson(response, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED' } })
        return
      }
      const code = buildVoiceBundle()
      response.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
      })
      response.end(request.method === 'HEAD' ? undefined : code)
    },
  })
}

/** 只读模式下的语音路由：只允许能力查询、设置读取、目录浏览与静态资源读取，绝不写盘或开通话租约。 */
function installReadOnlyVoice(runtime, { resources, hostMode, tts, providers, assetRoot }) {
  const { routes, limits } = resources
  const serviceGeneration = randomUUID()
  const assetNames = new Set(['silero_vad.onnx', 'onnxruntime-web.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm', 'vad.worker.js', 'capture.worklet.js'])
  const assetDirectory = resolve(assetRoot)
  const parentWebDirectory = resolve(assetDirectory, '..')
  const assetPathFor = name => (name === 'vad.worker.js' || name === 'capture.worklet.js' ? resolve(parentWebDirectory, name) : resolve(assetDirectory, name))
  const verifiedAssetBytes = new Map()
  let assetManifestPromise = null

  function loadAssetManifest() {
    assetManifestPromise ||= readFile(join(assetDirectory, 'manifest.json'), 'utf8').then(text => {
      const manifest = JSON.parse(text)
      if (manifest?.version !== 1 || !manifest.files || typeof manifest.files !== 'object') {
        throw Object.assign(new Error('Invalid voice asset manifest'), { code: 'ASSET_MANIFEST_INVALID' })
      }
      const entries = new Map()
      for (const [name, entry] of Object.entries(manifest.files)) {
        if (!assetNames.has(entry?.file) || !/^[0-9a-f]{64}$/i.test(entry.sha256) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 1 || !entry.key?.includes(entry.sha256)) {
          throw Object.assign(new Error(`Invalid voice asset entry: ${name}`), { code: 'ASSET_MANIFEST_INVALID' })
        }
        entries.set(entry.key, { name, ...entry })
      }
      return { manifest, entries }
    })
    return assetManifestPromise
  }

  function publicSettings() {
    const voice = resources.getConfig()?.voice || null
    const binding = { ...(voice?.tts || {}) }
    const provider = providers.getProvider()
    const providerInfo = provider ? providers.inspect(provider.binding) : { supported: false, audioOutput: 'unknown', emotionSupported: false, emotionTags: [] }
    return {
      version: voice?.version || 1,
      tts: binding,
      credentialConfigured: provider?.credentialConfigured === true,
      capabilities: {
        providerId: provider?.providerId || binding.providerId,
        audioOutput: providerInfo.audioOutput || 'unknown',
        emotionSupported: providerInfo.emotionSupported === true,
        emotionTags: providerInfo.emotionTags || [],
        conversationEmotionEnabled: false,
        stream: providerInfo.audioOutput === 'stream',
      },
    }
  }

  function previewBinding(value) {
    if (value === undefined) return { ...providers.getBinding() }
    const allowed = ['providerId', 'modelId', 'region', 'workspaceId', 'credentialRef']
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)) || typeof value.providerId !== 'string') {
      throw Object.assign(new Error(), { code: 'INVALID_ARGUMENT' })
    }
    try {
      return { ...validateVoiceConfig({ ...DEFAULT_VOICE_CONFIG, tts: { ...DEFAULT_VOICE_CONFIG.tts, ...value } }).tts }
    } catch {
      throw Object.assign(new Error(), { code: 'INVALID_ARGUMENT' })
    }
  }

  const disposers = []
  disposers.push(registerVoiceBundleRoute(runtime))

  disposers.push(runtime.routes.register({
    kind: 'exact',
    path: routes.voiceCapabilities,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return replyJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED' } })
      const binding = providers.getBinding()
      const provider = providers.providerFor(binding)
      const capability = provider?.inspect(binding) || { supported: false, providerId: binding.providerId, reason: 'VOICE_PROVIDER_UNAVAILABLE' }
      let voices = []
      if (capability.supported) { try { voices = await provider.listVoices(binding) } catch {} }
      const info = runtimeInfo()
      replyJson(res, 200, {
        ok: true,
        readOnly: true,
        contractVersion: 1,
        host: { ...info, local: info.os === 'win32' },
        synthesis: { ...capability, providerId: binding.providerId, modelId: binding.modelId || null, voiceId: binding.voiceId || null, voices },
        ownership: { available: false, reason: 'VOICE_HOSTED_BY_DSH', serviceGeneration, leaseMs: 15000, renewMs: 5000 },
        assets: { endpoint: routes.voiceAssets },
      }, req.method === 'HEAD')
    },
  }))

  disposers.push(runtime.routes.register({
    kind: 'exact',
    path: routes.voiceSettings,
    handler: (req, res) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        return replyJson(res, 200, { ok: true, readOnly: true, data: publicSettings() }, req.method === 'HEAD')
      }
      if (req.method !== 'PUT') return replyJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED' } })
      replyJson(res, 409, { ok: false, error: { code: 'VOICE_HOSTED_BY_DSH', message: hostMode?.reason || 'DSH 正在运行并托管语音设置' } })
    },
  }))

  disposers.push(runtime.routes.register({
    kind: 'exact',
    path: routes.voicePreview,
    handler: async (req, res) => {
      if (req.method !== 'POST') return replyJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED' } })
      let data
      try {
        data = await readJsonBody(req, limits.voiceControlBodyBytes)
      } catch (error) {
        const code = error?.code || 'INVALID_ARGUMENT'
        const status = code === 'UNSUPPORTED_MEDIA_TYPE' ? 415 : code === 'LIMIT_EXCEEDED' ? 413 : 400
        return replyJson(res, status, { ok: false, error: { code } })
      }
      if (data?.action === 'catalog') {
        if (Object.keys(data || {}).some(key => !['action', 'binding'].includes(key))) {
          return replyJson(res, 400, { ok: false, error: { code: 'INVALID_ARGUMENT' } })
        }
        try {
          const binding = previewBinding(data.binding)
          const provider = providers.providerFor(binding)
          const voices = provider ? await provider.listVoices(binding) : []
          const capability = provider?.inspect(binding) || { supported: false, audioOutput: 'unknown', emotionSupported: false, emotionTags: [] }
          return replyJson(res, 200, {
            ok: true,
            data: {
              providerId: binding.providerId,
              modelId: binding.modelId || null,
              voices,
              audioOutput: capability.audioOutput || 'unknown',
              emotionTags: capability.emotionTags || [],
              credentialConfigured: capability.credentialConfigured === true,
              workspaceConfigured: binding.providerId !== 'aliyun-qwen-tts' || Boolean(binding.workspaceId),
              officialSampleStatus: 'unverified',
            },
          })
        } catch (error) {
          return replyJson(res, error?.code === 'INVALID_ARGUMENT' ? 400 : 500, { ok: false, error: { code: error?.code || 'VOICE_FAILED' } })
        }
      }
      return replyJson(res, 409, { ok: false, error: { code: 'VOICE_HOSTED_BY_DSH', message: hostMode?.reason || 'DSH 正在运行并托管语音试听' } })
    },
  }))

  disposers.push(runtime.routes.register({
    kind: 'exact',
    path: routes.voiceAssets,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return replyJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED' } })
      const key = new URL(req.url, 'http://localhost').searchParams.get('key')
      if (!key) return replyJson(res, 404, { ok: false, error: { code: 'NOT_FOUND' } })
      const { manifest, entries } = await loadAssetManifest()
      if (key === 'manifest.json') {
        const bytes = Buffer.from(JSON.stringify(manifest))
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': bytes.length, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' })
        res.end(req.method === 'HEAD' ? undefined : bytes)
        return
      }
      const asset = entries.get(key)
      if (!asset) return replyJson(res, 404, { ok: false, error: { code: 'NOT_FOUND' } })
      const file = assetPathFor(asset.file)
      const expectedRoot = asset.file === 'vad.worker.js' || asset.file === 'capture.worklet.js' ? parentWebDirectory : assetDirectory
      if (relative(expectedRoot, file).startsWith('..' + sep) || relative(expectedRoot, file) === '..') {
        return replyJson(res, 404, { ok: false, error: { code: 'NOT_FOUND' } })
      }
      let bytes = verifiedAssetBytes.get(key)
      if (!bytes) {
        bytes = await readFile(file)
        const hash = createHash('sha256').update(bytes).digest('hex')
        if (bytes.length !== asset.bytes || hash !== asset.sha256.toLowerCase()) {
          return replyJson(res, 500, { ok: false, error: { code: 'ASSET_INTEGRITY_FAILED' } })
        }
        verifiedAssetBytes.set(key, bytes)
      }
      const type = asset.file.endsWith('.wasm') ? 'application/wasm' : /\.(?:m?js)$/.test(asset.file) ? 'text/javascript; charset=utf-8' : 'application/octet-stream'
      res.writeHead(200, { 'content-type': type, 'content-length': bytes.length, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' })
      res.end(req.method === 'HEAD' ? undefined : bytes)
    },
  }))

  for (const path of [routes.voiceAudio, routes.voiceCalls, routes.voiceSources, routes.voiceForeground, routes.voiceSynthesis, routes.voiceCancel]) {
    disposers.push(runtime.routes.register({
      kind: 'exact',
      path,
      handler: (req, res) => {
        const allowed = path === routes.voiceAudio ? ['GET', 'HEAD'] : ['POST']
        if (!allowed.includes(req.method)) return replyJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED' } })
        replyJson(res, 409, { ok: false, error: { code: 'VOICE_HOSTED_BY_DSH', message: hostMode?.reason || 'DSH 正在运行并托管语音服务' } })
      },
    }))
  }

  return {
    isConversationActive: () => false,
    close() {
      for (const dispose of disposers.splice(0)) {
        try { dispose() } catch {}
      }
      providers.close?.()
    },
  }
}

export function install(runtime, context) {
  const { resources, hostMode, ready = Promise.resolve(), ctx, logger } = context
  const readOnly = Boolean(hostMode?.readOnly || runtime.readOnly)
  const tts = voiceTtsTarget()
  const providers = createVoiceProviders({ getConfig: () => resources.getConfig(), windowsTts: tts })
  const assetRoot = fileURLToPath(new URL('../../shared/audio/web/assets/', import.meta.url))

  if (readOnly) {
    return installReadOnlyVoice(runtime, { resources, hostMode, tts, providers, assetRoot })
  }

  let closed = false
  const sourcePolicy = createDesktopSourcePolicy({ runtime })
  const foreground = createDesktopForeground({ runtime })
  const sessionQuery = createDesktopSessionQuery({ runtime })

  // 为 registerVoiceRoutes 补全桌面主会话的身份校验面（sessions / agents / sessionPersistence）。
  const canonicalHeader = {
    id: runtime.sessionId,
    agentPreset: resources.spec.PRESET,
    cwd: resources.paths.workspace,
  }
  const desktopCtx = {
    ...ctx,
    sessions: {
      list: {
        getSnapshot: () => ({
          byId: {
            [runtime.sessionId]: { cwd: resources.paths.workspace, removed: false, header: canonicalHeader },
          },
        }),
      },
    },
    agents: {
      get: id => (id === runtime.sessionId ? { id: runtime.sessionId, session: { sessionId: runtime.sessionId, header: canonicalHeader } } : null),
    },
    get: name => (name === 'sessionPersistence' ? { stat: async id => (id === runtime.sessionId ? { header: canonicalHeader } : null) } : ctx.get(name)),
  }

  const voice = registerVoiceRoutes(desktopCtx, {
    resources,
    ready,
    assetRoot,
    tts,
    providers,
    sourcePolicy,
    sessionQuery,
    foreground,
    isClosed: () => closed,
    logger,
  })
  const disposeBundle = registerVoiceBundleRoute(runtime)

  return {
    repository: voice.repository,
    isConversationActive: sessionId => voice.isConversationActive(sessionId),
    inspect: () => voice.inspect(),
    /** 语音识别文字后走主会话提交的等价入口。 */
    submitText: text => runtime.send(text),
    close() {
      if (closed) return
      closed = true
      try { disposeBundle() } catch {}
      try { voice.close() } catch {}
    },
  }
}
