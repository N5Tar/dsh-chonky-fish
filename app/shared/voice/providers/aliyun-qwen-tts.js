import { aliyunVoices } from './aliyun-voices.js'

const ENDPOINTS = Object.freeze({
  'cn-beijing': workspace => `https://${workspace}.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer`,
  'ap-southeast-1': workspace => `https://${workspace}.ap-southeast-1.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer`,
})
const MODEL_IDS = new Set(['qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-plus'])
const EMOTION_TAGS = Object.freeze(['sad', 'amazed', 'angry', 'excited', 'sarcastic', 'curious', 'bored', 'tired', 'scornful', 'shouting', 'panicked', 'mischievously', 'empathetic', 'whispers', 'reluctantly', 'crying', 'serious'])
const MAX_RESPONSE_BYTES = 12 * 1024 * 1024

const failure = (code, message = code, extra = {}) => Object.assign(new Error(message), { code, ...extra })

function providerFailure(value, status = 200) {
  const code = typeof value?.code === 'string' ? value.code : ''
  const diagnostic = `${code} ${typeof value?.message === 'string' ? value.message : ''}`.toLowerCase()
  const mapped = /invalidapikey|invalid_api_key|invalid api.key|authentication/.test(diagnostic) || status === 401 ? 'INVALID_CREDENTIAL'
    : /insufficient|arrearage|quota|balance/.test(diagnostic) ? 'TTS_QUOTA_EXCEEDED'
    : /throttl|ratelimit|rate.limit/.test(diagnostic) || status === 429 ? 'TTS_RATE_LIMITED'
    : /modelnotfound|model.*not.*(exist|support|found)/.test(diagnostic) ? 'VOICE_MODEL_UNSUPPORTED'
    : /invalidparameter|invalid.parameter|badrequest/.test(diagnostic) || status === 400 ? 'TTS_INVALID_REQUEST'
    : /workspace|accessdenied|forbidden/.test(diagnostic) || status === 403 ? 'TTS_ACCESS_DENIED'
    : 'TTS_PROVIDER_FAILED'
  return failure(mapped, mapped, {
    ...(typeof value?.request_id === 'string' && /^[\w-]{1,128}$/.test(value.request_id) ? { requestId: value.request_id } : {}),
    ...(code && /^[\w.:-]{1,100}$/.test(code) ? { providerCode: code } : {}),
  })
}

async function responseError(response) {
  let bytes = 0, body = ''
  if (response.body) for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > 65536) break
    body += Buffer.from(chunk).toString('utf8')
  }
  try { return providerFailure(JSON.parse(body), response.status) }
  catch { return providerFailure(null, response.status) }
}

function validateBinding(binding) {
  if (!binding || binding.providerId !== 'aliyun-qwen-tts') throw failure('VOICE_PROVIDER_UNAVAILABLE')
  if (!Object.hasOwn(ENDPOINTS, binding.region) || typeof binding.workspaceId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/.test(binding.workspaceId)) throw failure('VOICE_PROVIDER_NOT_CONFIGURED')
  if (!MODEL_IDS.has(binding.modelId)) throw failure('VOICE_MODEL_UNSUPPORTED')
  if (typeof binding.voiceId !== 'string' || !binding.voiceId.trim() || binding.voiceId.length > 200) throw failure('VOICE_NOT_CONFIGURED')
}

async function* parseSse(body, signal) {
  let pending = '', received = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for await (const chunk of body) {
    if (signal?.aborted) throw failure('TTS_CANCELLED')
    received += chunk.byteLength
    if (received > MAX_RESPONSE_BYTES * 2) throw failure('TTS_LIMIT_EXCEEDED')
    try { pending += decoder.decode(chunk, { stream: true }) }
    catch { throw failure('TTS_INVALID_RESPONSE') }
    if (pending.length > 4 * 1024 * 1024) throw failure('TTS_INVALID_RESPONSE')
    let boundary
    while ((boundary = pending.search(/\r?\n\r?\n/)) >= 0) {
      const frame = pending.slice(0, boundary)
      pending = pending.slice(boundary + (pending[boundary] === '\r' ? 4 : 2))
      const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
      if (!data || data === '[DONE]') continue
      let value
      try { value = JSON.parse(data) } catch { throw failure('TTS_INVALID_RESPONSE') }
      yield value
    }
  }
  try { pending += decoder.decode() }
  catch { throw failure('TTS_INVALID_RESPONSE') }
  if (pending.trim()) {
    const data = pending.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
    if (data) { try { yield JSON.parse(data) } catch { throw failure('TTS_INVALID_RESPONSE') } }
  }
}

function normalizedFormat(format) {
  if (format === 'pcm') return { codec: 'pcm_s16le', sampleRate: 24000, channels: 1 }
  throw failure('TTS_FORMAT_UNSUPPORTED')
}

function normalizedRate(value = 0) {
  if (!Number.isInteger(value) || value < -10 || value > 10) throw failure('TTS_INVALID_RATE')
  return value < 0 ? 1 + value * 0.05 : 1 + value * 0.1
}

/** One full-text Qwen TTS request. SSE audio frames are transport chunks only. */
export function createAliyunQwenTts({ env = process.env, getCredential, fetcher = globalThis.fetch, timeoutMs = 60000, maxAudioBytes = MAX_RESPONSE_BYTES } = {}) {
  if (typeof fetcher !== 'function') throw new TypeError('fetch is required')
  function credentialFor(binding) {
    if (binding?.credentialRef !== 'DASHSCOPE_API_KEY') return null
    return getCredential ? getCredential(binding.region) : env.DASHSCOPE_API_KEY
  }
  function inspect(binding) {
    const configured = binding?.providerId === 'aliyun-qwen-tts'
    let apiKey = null
    try { apiKey = credentialFor(binding) } catch {}
    return { supported: true, providerId: 'aliyun-qwen-tts', configured, credentialConfigured: typeof apiKey === 'string' && apiKey.trim().length > 0, connectionVerified: false, audioOutput: 'stream', emotionSupported: MODEL_IDS.has(binding?.modelId), emotionTags: MODEL_IDS.has(binding?.modelId) ? [...EMOTION_TAGS] : [] }
  }
  return {
    id: 'aliyun-qwen-tts',
    inspect,
    async listVoices(binding) {
      if (binding?.providerId !== 'aliyun-qwen-tts' || !MODEL_IDS.has(binding.modelId)) throw failure('VOICE_MODEL_UNSUPPORTED')
      return aliyunVoices(binding)
    },
    synthesize({ binding, text, expressionTag = null, operationId, signal, format = 'pcm' }) {
      validateBinding(binding)
      if (typeof text !== 'string' || !text.trim() || text.length > 12000) throw failure('TTS_INVALID_TEXT')
      if (expressionTag !== null && !EMOTION_TAGS.includes(expressionTag)) throw failure('TTS_INVALID_EXPRESSION')
      const credential = credentialFor(binding)
      if (typeof credential !== 'string' || !credential.trim()) throw failure('MISSING_CREDENTIAL')
      const audioFormat = normalizedFormat(format)
      const url = ENDPOINTS[binding.region](binding.workspaceId)
      const synthesisText = expressionTag ? `[${expressionTag}]${text}` : text
      return (async function* () {
        if (signal?.aborted) throw failure('TTS_CANCELLED')
        const controller = new AbortController()
        const abort = () => controller.abort(failure('TTS_CANCELLED'))
        signal?.addEventListener('abort', abort, { once: true })
        const startedAt = Date.now()
        const timer = setTimeout(() => controller.abort(failure('TTS_TIMEOUT')), timeoutMs)
        let total = 0, completed = false, firstAudioAt = null, requestId = null
        const usage = {}
        try {
          const response = await fetcher(url, {
            method: 'POST',
            headers: { authorization: `Bearer ${credential.trim()}`, 'content-type': 'application/json', 'X-DashScope-SSE': 'enable', accept: 'text/event-stream' },
            body: JSON.stringify({ model: binding.modelId, input: { text: synthesisText, voice: binding.voiceId, format, sample_rate: 24000, rate: normalizedRate(binding.rate) } }),
            signal: controller.signal,
            redirect: 'error',
          })
          if (!response.ok) throw await responseError(response)
          if (!response.body) throw failure('TTS_INVALID_RESPONSE')
          const contentType = response.headers?.get?.('content-type') || ''
          if (/application\/json/i.test(contentType)) throw await responseError(response)
          if (contentType && !/^text\/event-stream(?:;|$)/i.test(contentType)) throw failure('TTS_INVALID_RESPONSE')
          for await (const item of parseSse(response.body, controller.signal)) {
            if (item?.code) throw providerFailure(item)
            const output = item?.output
            if (!output || typeof output !== 'object') throw failure('TTS_INVALID_RESPONSE')
            if (typeof item.request_id === 'string' && /^[\w-]{1,128}$/.test(item.request_id)) requestId = item.request_id
            for (const key of ['input_tokens', 'output_tokens', 'total_tokens', 'characters']) {
              if (Number.isSafeInteger(item.usage?.[key]) && item.usage[key] >= 0) usage[key] = item.usage[key]
            }
            if (output.finish_reason && output.finish_reason !== 'null' && output.finish_reason !== 'stop') throw failure('TTS_PROVIDER_FAILED')
            const data = output.audio?.data
            if (data) {
              if (typeof data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) throw failure('TTS_INVALID_AUDIO')
              const bytes = Buffer.from(data, 'base64')
              if (!bytes.length || bytes.length > maxAudioBytes || total + bytes.length > maxAudioBytes) throw failure('TTS_LIMIT_EXCEEDED')
              total += bytes.length; firstAudioAt ??= Date.now()
              yield { type: 'audio', data: new Uint8Array(bytes), format: audioFormat, firstAudioAt }
            }
            if (output.finish_reason === 'stop') {
              if (!total) throw failure('TTS_EMPTY_AUDIO')
              if (total % 2) throw failure('TTS_INVALID_AUDIO')
              completed = true
              yield { type: 'complete', receipt: { requestId, bytes: total, firstAudioMs: firstAudioAt - startedAt, elapsedMs: Date.now() - startedAt, durationMs: Math.round(total / 48), usage } }
              return
            }
          }
          if (!completed) throw failure('TTS_INCOMPLETE')
        } catch (error) {
          if (controller.signal.aborted) {
            const reason = controller.signal.reason
            if (reason?.code) throw reason
            throw failure(signal?.aborted ? 'TTS_CANCELLED' : 'TTS_TIMEOUT')
          }
          if (error?.code && error.code !== 'ECONNRESET' && error.code !== 'ETIMEDOUT') throw error
          throw failure('TTS_NETWORK_ERROR')
        } finally {
          clearTimeout(timer); signal?.removeEventListener('abort', abort)
          if (!completed) controller.abort()
        }
      })()
    },
  }
}

export const ALIYUN_QWEN_EMOTION_TAGS = EMOTION_TAGS
