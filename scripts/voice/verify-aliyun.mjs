import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createResources } from '../../app/shared/resources/index.js'
import { createVoiceCredentials } from '../../app/shared/storage/voice/credentials.js'
import { createVoiceWavHeader } from '../../app/shared/storage/voice/repository.js'
import { createAliyunQwenTts } from '../../app/shared/voice/providers/aliyun-qwen-tts.js'

// Real vendor request only. No fixture fetcher, no key argument, no configuration writes.
const args = process.argv.slice(2), options = {}
for (let i = 0; i < args.length; i += 2) {
  if (!['--workspace', '--region', '--model', '--voice'].includes(args[i]) || !args[i + 1]) throw new Error('Usage: npm run test:voice:aliyun:live -- --workspace <id> [--region cn-beijing|ap-southeast-1] [--model <model>] [--voice <voice>]')
  options[args[i]] = args[i + 1]
}
const resources = createResources()
const saved = resources.getConfig().voice?.tts || {}
const binding = {
  ...saved, providerId: 'aliyun-qwen-tts', credentialRef: 'DASHSCOPE_API_KEY', rate: 0,
  region: options['--region'] || saved.region || 'cn-beijing',
  workspaceId: options['--workspace'] || saved.workspaceId,
  modelId: options['--model'] || saved.modelId || 'qwen-audio-3.1-tts-flash',
  voiceId: options['--voice'] || (saved.providerId === 'aliyun-qwen-tts' ? saved.voiceId : null) || 'longanhuan_v3.1',
}
try {
  const credentials = createVoiceCredentials({ path: resources.paths.voiceCredentials })
  const provider = createAliyunQwenTts({ getCredential: region => credentials.get(region) })
  const chunks = []; let receipt = null, format = null
  for await (const event of provider.synthesize({ binding, text: '你好呀，我是大肥鱼。这是一条百炼真实语音接口的联调测试。' })) {
    if (event.type === 'audio') { chunks.push(Buffer.from(event.data)); format ||= event.format }
    if (event.type === 'complete') receipt = event.receipt
  }
  const pcm = Buffer.concat(chunks)
  if (!receipt?.requestId || receipt.bytes !== pcm.length || pcm.length < 4800 || format?.codec !== 'pcm_s16le') throw Object.assign(new Error(), { code: 'LIVE_AUDIO_INVALID' })
  const sample = pcm.readInt16LE(0)
  let varied = false
  for (let i = 2; i < pcm.length; i += 2) if (pcm.readInt16LE(i) !== sample) { varied = true; break }
  if (!varied) throw Object.assign(new Error(), { code: 'LIVE_AUDIO_SILENT' })
  const directory = await mkdtemp(join(tmpdir(), 'chonkyfish-aliyun-live-'))
  const outputPath = join(directory, 'bailian-live.wav')
  const wav = Buffer.concat([createVoiceWavHeader(pcm.length, format), pcm])
  await writeFile(outputPath, wav)
  console.log(JSON.stringify({ status: 'vendor-audio-received', providerId: binding.providerId, modelId: binding.modelId, voiceId: binding.voiceId, region: binding.region, ...receipt, sha256: createHash('sha256').update(wav).digest('hex'), outputPath }, null, 2))
} catch (error) {
  console.error(JSON.stringify({ status: 'failed', code: error.code || 'LIVE_REQUEST_FAILED', requestId: error.requestId || null, providerCode: error.providerCode || null }))
  process.exitCode = 1
}
