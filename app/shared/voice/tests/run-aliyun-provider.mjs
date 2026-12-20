import assert from 'node:assert/strict'
import { createAliyunQwenTts } from '../providers/aliyun-qwen-tts.js'

const chunks = [Buffer.from([1, 0, 2, 0]), Buffer.from([3, 0, 4, 0])]
const frame = value => Buffer.from(`data: ${JSON.stringify(value)}\n\n`)
let request
const provider = createAliyunQwenTts({
  env: { DASHSCOPE_API_KEY: 'secret-test-key' },
  fetcher: async (url, init) => {
    request = { url, init }
    const values = [
      { request_id: 'req-1', output: { finish_reason: 'null', type: 'sentence-synthesis', audio: { data: chunks[0].toString('base64') } } },
      { request_id: 'req-1', output: { finish_reason: 'stop', audio: { data: chunks[1].toString('base64') } } },
    ]
    return { ok: true, body: { async *[Symbol.asyncIterator]() { for (const value of values) yield frame(value) } } }
  },
})
const binding = { providerId: 'aliyun-qwen-tts', region: 'cn-beijing', workspaceId: 'workspace_123', credentialRef: 'DASHSCOPE_API_KEY', modelId: 'qwen-audio-3.1-tts-flash', voiceId: 'longanhuan_v3.1' }
assert.equal(provider.inspect(binding).credentialConfigured, true)
const results = []
for await (const event of provider.synthesize({ binding: { ...binding, rate: 5 }, text: '整条回复。', expressionTag: 'empathetic', operationId: 'op-1' })) results.push(event)
assert.equal(results.length, 3)
assert.deepEqual(Buffer.from(results[0].data), chunks[0])
assert.deepEqual(results.at(-1).type, 'complete')
assert.equal(request.url, 'https://workspace_123.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer')
assert.equal(request.init.headers['X-DashScope-SSE'], 'enable')
assert.equal(request.init.headers.authorization, 'Bearer secret-test-key')
const payload = JSON.parse(request.init.body)
assert.equal(payload.input.text, '[empathetic]整条回复。')
assert.equal(payload.input.format, 'pcm')
assert.equal(payload.input.sample_rate, 24000)
assert.equal(payload.input.rate, 1.5)

const incomplete = createAliyunQwenTts({ env: { DASHSCOPE_API_KEY: 'key' }, fetcher: async () => ({ ok: true, body: { async *[Symbol.asyncIterator]() { yield frame({ output: { finish_reason: 'null', audio: { data: chunks[0].toString('base64') } } }) } } }) })
await assert.rejects(async () => { for await (const _event of incomplete.synthesize({ binding, text: '未完成。' })) {} }, { code: 'TTS_INCOMPLETE' })
await assert.rejects(async () => { for await (const _event of provider.synthesize({ binding: { ...binding, workspaceId: 'https://bad' }, text: 'bad' })) {} }, { code: 'VOICE_PROVIDER_NOT_CONFIGURED' })
console.log('Aliyun Qwen TTS provider: SSE parsing, terminal status and endpoint policy passed')

async function collect(instance, options = {}) {
  const events = []
  for await (const event of instance.synthesize({ binding, text: '真实协议测试', ...options })) events.push(event)
  return events
}
const complete = { request_id: 'official-request-123', output: { finish_reason: 'stop', audio: { data: chunks[1].toString('base64') } }, usage: { input_tokens: 3, output_tokens: 8, total_tokens: 11 } }
const splitUtf8 = createAliyunQwenTts({ env: {}, getCredential: region => region === 'cn-beijing' ? 'sk-local-key' : null, fetcher: async (_url, init) => {
  assert.equal(init.headers.authorization, 'Bearer sk-local-key')
  const bytes = Buffer.concat([
    Buffer.from(': keepalive\r\n\r\n'),
    Buffer.from(`data: ${JSON.stringify({ output: { type: 'sentence-begin', original_text: '你好', finish_reason: null } })}\r\n\r\n`),
    frame({ output: { type: 'sentence-synthesis', audio: { data: chunks[0].toString('base64') }, finish_reason: 'null' } }),
    frame(complete),
  ])
  return new Response(new ReadableStream({ start(controller) { for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3)); controller.close() } }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
} })
assert.equal(splitUtf8.inspect(binding).connectionVerified, false, 'credential presence is never a successful connection test')
const fragmented = await collect(splitUtf8)
assert.deepEqual(Buffer.concat(fragmented.filter(e => e.type === 'audio').map(e => e.data)), Buffer.concat(chunks))
assert.equal(fragmented.at(-1).receipt.requestId, 'official-request-123')
assert.equal(fragmented.at(-1).receipt.bytes, 8)
assert.equal(fragmented.at(-1).receipt.usage.total_tokens, 11)
assert.ok(fragmented.at(-1).receipt.firstAudioMs >= 0)
const flash = await provider.listVoices(binding)
const plus = await provider.listVoices({ ...binding, modelId: 'qwen-audio-3.1-tts-plus' })
const singapore = await provider.listVoices({ ...binding, region: 'ap-southeast-1' })
assert(flash.some(v => v.id === 'longfeifei_v3.1'))
assert(!plus.some(v => v.id === 'longfeifei_v3.1'))
assert(!singapore.some(v => v.id === 'longfeifei_v3.1'))
assert(flash.every(v => v.sample === null && v.verifiedAt === null), 'a documented catalog never invents a successful sample or live verification')
for (const [status, value, expected] of [
  [401, { code: 'InvalidApiKey' }, 'INVALID_CREDENTIAL'],
  [403, { code: 'AccessDenied' }, 'TTS_ACCESS_DENIED'],
  [429, { code: 'Throttling' }, 'TTS_RATE_LIMITED'],
  [400, { code: 'InvalidParameter', message: 'voice mismatch' }, 'TTS_INVALID_REQUEST'],
  [400, { code: 'DataInspectionFailed' }, 'TTS_INVALID_REQUEST'],
  [400, { code: 'ModelNotFound' }, 'VOICE_MODEL_UNSUPPORTED'],
  [403, { code: 'Arrearage' }, 'TTS_QUOTA_EXCEEDED'],
  [200, { code: 'InvalidParameter', request_id: 'failed-request-1' }, 'TTS_INVALID_REQUEST'],
]) {
  const failed = createAliyunQwenTts({ env: { DASHSCOPE_API_KEY: 'do-not-leak-key' }, fetcher: async () => new Response(JSON.stringify({ ...value, message: (value.message || '') + ' do-not-leak-key' }), { status, headers: { 'content-type': 'application/json' } }) })
  await assert.rejects(() => collect(failed), error => { assert.equal(error.code, expected); assert(!error.message.includes('do-not-leak-key')); return true })
}
const sseError = createAliyunQwenTts({ env: { DASHSCOPE_API_KEY: 'test' }, fetcher: async () => new Response(frame({ code: 'InvalidParameter', message: 'secret should never echo', request_id: 'failed-request-2' }), { headers: { 'content-type': 'text/event-stream' } }) })
await assert.rejects(() => collect(sseError), { code: 'TTS_INVALID_REQUEST', requestId: 'failed-request-2', providerCode: 'InvalidParameter' })
for (const [content, expected] of [[frame({ output: { finish_reason: 'stop', audio: { data: '' } } }), 'TTS_EMPTY_AUDIO'], [frame({ output: { finish_reason: 'stop', audio: { data: 'bad!!' } } }), 'TTS_INVALID_AUDIO'], [Buffer.from('data: {bad}\n\n'), 'TTS_INVALID_RESPONSE']]) {
  const invalid = createAliyunQwenTts({ env: { DASHSCOPE_API_KEY: 'test' }, fetcher: async () => new Response(content, { headers: { 'content-type': 'text/event-stream' } }) })
  await assert.rejects(() => collect(invalid), { code: expected })
}
let fetches = 0
const never = createAliyunQwenTts({ env: { DASHSCOPE_API_KEY: 'test' }, fetcher: async () => { fetches++; throw new Error('should not fetch') } })
const aborted = new AbortController(); aborted.abort()
await assert.rejects(() => collect(never, { signal: aborted.signal }), { code: 'TTS_CANCELLED' })
assert.equal(fetches, 0)
const timeout = createAliyunQwenTts({ env: { DASHSCOPE_API_KEY: 'test' }, timeoutMs: 15, fetcher: async (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) })
await assert.rejects(() => collect(timeout), { code: 'TTS_TIMEOUT' })
console.log('Aliyun official protocol: fragmented UTF-8 SSE, usage receipts, model/region voices, provider errors, redaction, malformed audio, cancellation and timeout passed')
