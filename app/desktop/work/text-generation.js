import { randomUUID } from 'node:crypto'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { cleanGeneration, generationPrompt } from './algorithms/text-generation.js'
import { drivers } from './drivers.js'
import { isModelId } from './models.js'
import { providerId } from './algorithms/provider-settings.js'
import { formatBranchName } from './algorithms/branch-name.js'
import { generatorApi, generatorEndpoint } from './text-api.js'
import { encrypt, decrypt } from './provider-settings.js'
import { reject } from './database.js'

const { work } = DESKTOP
const limits = work.textGeneration
const valid = (s, max) => typeof s === 'string' && s.length <= max && !/[\x00-\x1f\x7f]/.test(s)

// These connections are never registered as agents, sessions or composer models.
export function textGeneration({ db, directory, transaction, runner, inspect, push }) {
  const shutdown = new AbortController()
  const find = id => db.prepare('SELECT * FROM textGenerator WHERE id=?').get(id)
  const task = name => db.prepare('SELECT provider,model FROM textTask WHERE task=?').get(name)
  const selection = name => (['commit','pr','branch'].includes(name) ? task('git') :
    name === 'speech' ? task('speech') : null) || task('title')
  const voice = () => !!task('cleanup')
  const secret = row => decrypt(directory, 'generator:' + row.id, row.secret).key || ''
  const signalFor = signal => AbortSignal.any([shutdown.signal, AbortSignal.timeout(limits.timeoutMs), ...(signal ? [signal] : [])])
  function read() {
    const generators = db.prepare('SELECT id,kind,name,endpoint,secret IS NOT NULL AS hasKey,models FROM textGenerator ORDER BY rowid')
      .all().map(row => ({ ...row, models: JSON.parse(row.models) }))
    const selections = Object.fromEntries(['title','git','speech'].map(name => [name, task(name) || null]))
    return { generators, selections, cleanup: voice() }
  }
  function validate({ provider, model }) {
    if (!valid(provider, work.providerSettings.name) || !valid(model, limits.modelChars)) reject('请选择模型。')
    if (providerId(provider)) {
      if (!drivers[provider.split('.')[0]].text) reject('该 CLI 不支持独立文本生成。')
      if (!isModelId(model)) reject('请选择有效模型。')
      if (!inspect(provider).enabled) reject('请先启用提供方。')
    } else {
      const row = find(provider)
      if (!row || !JSON.parse(row.models).includes(model)) reject('模型不可用，请重新连接生成器。')
    }
  }
  async function complete({ provider, model }, prompt, signal, projectId) {
    signal.throwIfAborted()
    if (providerId(provider)) {
      const info = inspect(provider, projectId)
      if (!info.available || (!projectId && !info.enabled) || !runner.generateText) return
      return runner.generateText({ provider, model, prompt, signal })
    }
    const row = find(provider)
    if (!row || !JSON.parse(row.models).includes(model)) return
    return generatorApi({ ...row, key: secret(row) }, signal).generate(model, prompt)
  }
  // A failed or unavailable helper must never fail the actual work turn.
  async function generate(name, text, { provider, projectId, signal } = {}) {
    try {
      const chosen = selection(name) || { provider }
      const prompt = generationPrompt(name, text, limits.inputChars)
      if (!prompt || !chosen.provider) return
      const bounded = signalFor(signal)
      const output = await complete(chosen, prompt, bounded, projectId)
      bounded.throwIfAborted()
      return cleanGeneration(name, output, limits.outputChars)
    } catch { return undefined }
  }
  async function connect(input) {
    const { kind, name } = input
    if (!valid(name, work.providerSettings.name) || !name.trim() || !valid(input.key, work.providerSettings.variableChars)) {
      reject('请检查名称和密钥。')
    }
    const endpoint = generatorEndpoint(kind, input.endpoint)
    const id = input.id || randomUUID()
    const previous = find(id)
    if (input.id && !previous) reject('生成器已移除。')
    const reuse = previous && previous.endpoint === endpoint && previous.kind === kind && !input.clearKey
    const key = input.key.trim() || (reuse ? secret(previous) : '')
    if (!key && kind !== 'compatible') reject('请填写 API 密钥。')
    const models = await generatorApi({ kind, endpoint, key }, signalFor()).models()
    shutdown.signal.throwIfAborted()
    transaction(() => {
      if (previous && (!find(id) || find(id).endpoint !== previous.endpoint)) reject('生成器已变化，请重新打开设置。')
      if (!previous && read().generators.length >= limits.generators) reject('生成器数量已达上限。')
      const encrypted = encrypt(directory, 'generator:' + id, key ? { key } : {})
      db.prepare('INSERT INTO textGenerator VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET ' +
        'name=excluded.name,kind=excluded.kind,endpoint=excluded.endpoint,secret=excluded.secret,models=excluded.models')
        .run(id, name.trim(), kind, endpoint, encrypted, JSON.stringify(models))
      if (Buffer.byteLength(JSON.stringify(read())) > limits.maxBytes) reject('模型列表过大。')
    })
    return id
  }
  async function handle(input) {
    const { op, id, name, provider, model } = input
    let connected
    if (op === 'read') return read()
    if (op === 'speech') {
      const thread = db.prepare('SELECT coalesce(instanceId,provider) provider,projectId FROM thread WHERE id=?').get(input.threadId) ||
        (providerId(input.provider) && { provider: input.provider, projectId: input.projectId })
      return { text: voice() && thread ? await generate('speech', input.text, thread) : undefined }
    }
    if (op === 'test') {
      validate(input)
      const result = await complete(input, 'Reply with the single word OK.', signalFor())
      if (!result?.trim()) reject('模型未能返回文本，请检查配置。')
      return { ok: true }
    }
    if (op === 'connect') connected = await connect(input)
    else if (op === 'remove') transaction(() => {
      db.prepare('DELETE FROM textTask WHERE provider=?').run(id)
      db.prepare('DELETE FROM textGenerator WHERE id=?').run(id)
    })
    else if (op === 'cleanup') transaction(() => {
      if (input.enabled === true) db.prepare("INSERT OR REPLACE INTO textTask VALUES('cleanup','','')").run()
      else db.prepare("DELETE FROM textTask WHERE task='cleanup'").run()
    })
    else if (op === 'select' && ['title','git','speech'].includes(name)) {
      if (provider !== null) validate(input)
      transaction(() => {
        if (provider === null) db.prepare('DELETE FROM textTask WHERE task=?').run(name)
        else db.prepare('INSERT OR REPLACE INTO textTask VALUES(?,?,?)').run(name,provider,model)
      })
    } else reject('文本生成器操作无效。')
    push()
    return { ...read(), connected }
  }
  return {
    handle, voice, generate,
    close: () => shutdown.abort(),
    async branch(options) {
      if (!selection('branch')) return runner.branchName?.(options)
      const value = await generate('branch', options.text, options)
      return value && formatBranchName(value, work.maxBranchFragmentChars)
    },
    hasWriter: () => !!selection('commit'),
    async title(threadId, original, text, options) {
      const value = await generate('title', text, options)
      if (shutdown.signal.aborted || options.signal.aborted || !value) return
      const title = Array.from(value).slice(0, work.maxTitleChars).join('')
      transaction(() => db.prepare('UPDATE thread SET title=? WHERE id=? AND title=?').run(title, threadId, original))
      push()
    },
  }
}
