import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { argumentsOf, authIssue, defaults, providerModels } from '../algorithms/provider-settings.js'
import { providerRuntime } from '../provider-runtime.js'
import { openWorkspace } from '../store.js'

test('模型排序、思考强度、云端账号配置与启动参数', () => {
  assert.deepEqual(argumentsOf(' --flag "a b" \'\' $(test) '), ['--flag', 'a b', '', '$(test)'])
  assert.throws(() => argumentsOf('"unfinished'))
  const config = { ...defaults('agy'), authMethod: 'agent-platform', favorites: ['b','a'],
    modelOrder: ['b','a','c'], hidden: ['a'], customModels: [{ id: 'a' }, { id: 'c' }] }
  assert.ok(authIssue(config))
  assert.equal(authIssue({ ...config, hasKey: true }), '')
  const rows = providerModels(config, [{ id: 'a' }, { id: 'b' }])
  assert.deepEqual(rows, [{ id: 'b', favorite: true }, { id: 'a', hidden: true, favorite: true }, { id: 'c', custom: true }])
})

test('实例存储、工作区覆盖、密钥保护与同一 CLI 不同实例的会话恢复', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-providers-')))
  const directory = join(root, 'work'), path = join(root, 'project')
  mkdirSync(directory)
  mkdirSync(path)
  const secret = randomUUID(), id = 'codex.lab'
  const calls = []
  let ws, runner
  function open() {
    const runtime = providerRuntime(directory, () => false)
    runner = {
      ...runtime, notices: () => false,
      inspect(id) { return { ...runtime.inspect(id), available: true, reason: '', modelsStatus: 'ready' } },
      async run(options) {
        calls.push(options)
        options.onEvent({ type: 'session', sessionId: 's-' + options.instanceId, model: options.model })
        options.onEvent({ type: 'delta', text: '完成' })
        return { status: 'completed' }
      },
    }
    ws = openWorkspace({ runner, directory, protectedRoots: [] })
  }
  open()
  t.after(async () => { await ws.close(); rmSync(root, { recursive: true, force: true }) })
  function request(type, args = {}, ok = true) {
    const result = ws.handle({ requestId: randomUUID(), type, ...args })
    assert.equal(result.ok, ok, type + ' ' + result.error)
    assert.equal(JSON.stringify(result).includes(secret), false)
    return result
  }
  const settings = (action, args = {}, ok = true) => request('providerSettings', { input: { action, id, ...args } }, ok)
  assert.deepEqual(settings('read').data.map(r => r.id), ['codex','agy','dsh','grok','cursor'])
  settings('interval', { seconds: -1 }, false)
  assert.equal(settings('interval', { seconds: 300 }).state.providerRefreshSeconds, 300)
  const config = { ...defaults(id), name: '实验', color: '#006633', homePath: '~/codex-lab',
    launchArgs: '--config "example=hello world"', environment: [{ name: 'API_KEY', value: secret }],
    customModels: [{ id: 'lab', name: '实验模型', efforts: ['high'], defaultEffort: 'high' }] }
  settings('add', { id: 'claude', config }, false)
  settings('add', { config: { ...config, binaryPath: '/tmp/untrusted' } }, false)
  settings('add', { config: { ...config, environment: [{ name: 'HOME', value: '/tmp' }] } }, false)
  const added = settings('add', { config })
  assert.equal(added.state.providers[id].models[0].custom, true)
  const entry = added.data.find(c => c.id === id)
  assert.deepEqual(entry.environment, [{ name: 'API_KEY', sensitive: true }])
  settings('save', { config: { ...entry, name: '研发' } })
  assert.equal(runner.runtime(id).env.API_KEY, secret)
  assert.deepEqual(runner.runtime(id).args, ['--config', 'example=hello world'])
  assert.match(runner.runtime(id).homePath, /^\/.*\/codex-lab$/)
  settings('login', {}, false)
  const { projectId } = request('openProject', { path })
  const { threadId } = request('createThread', { projectId, provider: id })
  const draft = '继续工作'
  const save = provider => request('saveDraft', { threadId, draft, provider, model: provider === id ? 'lab' : '',
    effort: provider === id ? 'high' : '' })
  const start = ok => request('startTurn', { threadId, draft, inputId: randomUUID() }, ok)
  save(id)
  settings('scope', { projects: [projectId], enabled: false })
  settings('scope', { projects: [projectId,'missing'], enabled: true }, false)
  start(false)
  assert.equal(calls.length, 0)
  settings('scope', { projects: [projectId], enabled: null })
  settings('save', { config: { ...entry, enabled: false } })
  start(false)
  settings('scope', { projects: [projectId], enabled: true })
  start()
  await setImmediate()
  assert.equal(calls[0].provider, 'codex')
  assert.equal(calls[0].instanceId, id)
  assert.equal(calls[0].effort, 'high')
  save('codex')
  start()
  await setImmediate()
  assert.equal(calls[1].sessionId, null)
  await ws.close()
  const data = join(directory, DESKTOP.files.workDirectory)
  assert.equal(statSync(join(data, DESKTOP.files.workProviderKey)).mode & 0o777, 0o600)
  assert.equal(readFileSync(join(data, DESKTOP.files.workStore)).includes(secret), false)
  open()
  assert.equal(request('snapshot').state.providerRefreshSeconds, 300)
  settings('interval', { seconds: 0 })
  assert.equal(runner.runtime(id).env.API_KEY, secret)
  save(id)
  start()
  await setImmediate()
  assert.equal(calls[2].sessionId, 's-' + id)
  const agy = { ...defaults('agy'), authMethod: 'gemini-api-key', apiKey: secret }
  const saved = settings('save', { id: 'agy', config: agy }).data.find(v => v.id === 'agy')
  assert.equal(saved.hasKey, true)
  assert.equal(saved.apiKey, undefined)
  settings('save', { id: 'agy', config: { ...saved, color: '#22cc11' } })
  assert.equal(runner.runtime('agy').env.GEMINI_API_KEY, secret)
  settings('save', { id: 'agy', config: { ...saved, apiKey: '' } })
  assert.equal(runner.runtime('agy').env.GEMINI_API_KEY, undefined)
  settings('reset')
  assert.equal(runner.runtime(id).env.API_KEY, undefined)
  const removed = settings('delete')
  assert.equal(removed.state.threads[0].provider, 'codex')
  assert.equal(removed.state.threads[0].model, '')
  assert.equal(removed.state.providers[id], undefined)
  settings('delete', { id: 'codex' }, false)
  request('createThread', { projectId, provider: id }, false)
})
