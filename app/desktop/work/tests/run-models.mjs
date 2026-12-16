// No local login, project or real CLI is needed for these tests.
import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { drivers } from '../drivers.js'
import { agyModels, codexModels, createModelCatalog, isModelId, listModels } from '../models.js'

const { maxModelsPerProvider, maxModelNameChars, maxRequestIdChars } = DESKTOP.work
const one = { id: 'v1', name: 'Model One' }
const two = { id: 'v2', name: 'Model Two' }

function fakeCodex(pages) {
  const calls = []
  return {
    calls,
    async setup(method, params) {
      calls.push(method)
      if (method === 'initialize') return { userAgent: 'codex' }
      assert.equal(method, 'model/list')
      assert.equal(params.includeHidden, false)
      assert.equal(params.limit, maxModelsPerProvider)
      return pages[params.cursor ?? 'first']
    },
    notify(method) {
      assert.equal(method, 'initialized')
      calls.push(method)
    },
  }
}

test('Codex only initializes and lists, follows pagination and keeps visible CLI order and invocation IDs', async () => {
  const rpc = fakeCodex({
    first: { data: [
      { id: 'alias', model: 'v2', displayName: 'Model Two', description: 'not exposed' },
      { model: 'hidden', hidden: true },
      { model: 'offline', available: false },
    ], nextCursor: 'a/b==' },
    'a/b==': { data: [
      { model: 'v1', displayName: 'Model One', isDefault: true },
      { model: 'v2', displayName: 'Duplicate' },
      { id: 'fallback' },
    ] },
  })
  assert.deepEqual(await codexModels(rpc), [two, { ...one, isDefault: true }, { id: 'fallback', name: 'fallback' }])
  assert.deepEqual(rpc.calls, ['initialize', 'initialized', 'model/list', 'model/list'])
})

test('listing rejects bad or looping pages and unknown CLIs before any execution', async () => {
  await assert.rejects(codexModels(fakeCodex({ first: { data: [] , nextCursor: 'first' } })))
  await assert.rejects(codexModels(fakeCodex({ first: { data: 'invalid' } })))
  await assert.rejects(listModels('other'))
  await assert.rejects(listModels('agy', AbortSignal.abort()))
})

test('Codex keeps only the advertised per-model efforts in CLI order and a supported default', async () => {
  const choices = ['low', 'high', 'xhigh', 'ultra', 'persistent']
  const supportedReasoningEfforts = [...choices, 'high', '--bad', 'bad\nlevel', 'x'.repeat(maxRequestIdChars + 1), {}]
    .map(reasoningEffort => ({ reasoningEffort, description: 'do not forward' }))
  const rpc = fakeCodex({ first: { data: [
    { id: 'v1', displayName: one.name, supportedReasoningEfforts, defaultReasoningEffort: 'high' },
    { id: 'v2', displayName: two.name, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'high' },
    { id: 'v3', supportedReasoningEfforts: [null, {}], defaultReasoningEffort: 'high' },
  ] } })
  assert.deepEqual(await codexModels(rpc), [
    { ...one, efforts: choices, defaultEffort: 'high' },
    { ...two, efforts: ['low'] },
    { id: 'v3', name: 'v3' },
  ])
})

test('agy marks thought-level variants without changing invocation IDs or grouping standalone models', () => {
  assert.deepEqual(agyModels([
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
    'v1-low\tMismatched (Medium)',
    'v2-high\tStandalone',
  ].join('\n')), [
    { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)', familyId: 'gemini-4-neon', familyName: 'Gemini 4 Neon', effort: 'high' },
    { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)', familyId: 'gemini-4-neon', familyName: 'Gemini 4 Neon', effort: 'xhigh' },
    { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
    { id: 'v1-low', name: 'Mismatched (Medium)' },
    { id: 'v2-high', name: 'Standalone' },
  ])
})

test('agy tabular output preserves model aliases and does not leak malformed diagnostics', () => {
  assert.deepEqual(agyModels([
    'unrelated warning',
    'v1\tModel One',
    'v2\tModel Two',
    'v1\tDuplicate',
    'wrong\tname\tother',
    'untrusted\tcontrol\x1b[0m',
    'bad id\tInvalid',
    'code\tClaude Code',
    'long\t' + 'x'.repeat(maxModelNameChars + 1),
  ].join('\r\n')), [one, two])
  const entries = Array.from({ length: maxModelsPerProvider + 1 }, (_, i) => 'v' + i + '\tModel ' + i)
  assert.equal(agyModels(entries.join('\n')).length, maxModelsPerProvider)
  for (const invalid of ['', '--flag', '-p', '\r', 'bad\nid', 'x'.repeat(maxRequestIdChars + 1), {}]) {
    assert.equal(isModelId(invalid), false)
  }
  assert(isModelId('vendor/model-v1.0:2_x'))
})

test('only enabled providers load on demand, concurrently, once per in-flight query, with independent notifications', async () => {
  const enabled = new Set(['codex', 'agy'])
  const requests = []
  const load = (name, signal) => {
    const job = Promise.withResolvers()
    requests.push({ name, ...job })
    signal.addEventListener('abort', () => job.reject(signal.reason), { once: true })
    return job.promise
  }
  const catalog = createModelCatalog(name => ({ available: enabled.has(name) }), { load })
  let changes = 0
  const refresh = () => catalog.refreshModels(() => { changes++ })
  const state = name => catalog.inspect(name)
  assert.equal(state('codex').modelsStatus, 'idle')
  assert.equal(requests.length, 0)
  refresh()
  refresh()
  assert.deepEqual(requests.map(item => item.name), ['codex', 'agy'])
  requests[1].resolve([one])
  await setImmediate()
  assert.equal(changes, 1)
  assert.equal(state('codex').modelsStatus, 'loading')
  assert.deepEqual(state('agy'), { available: true, models: [one], modelsStatus: 'ready' })
  requests[0].reject(new Error('sensitive diagnostics'))
  await setImmediate()
  assert.equal(changes, 2)
  assert.equal(state('codex').modelsStatus, 'error')
  assert(!JSON.stringify(state('codex')).includes('sensitive diagnostics'))
  refresh()
  assert.equal(state('agy').modelsStatus, 'loading')
  assert.deepEqual(state('agy').models, [one])
  requests[2].resolve([two])
  requests[3].resolve([])
  await setImmediate()
  assert.deepEqual(state('codex'), { available: true, models: [two], modelsStatus: 'ready' })
  assert.equal(state('agy').modelsStatus, 'error')
  assert.deepEqual(state('agy').models, [one])
  enabled.delete('agy')
  assert.deepEqual(state('agy').models, [one])
  refresh()
  assert.equal(requests.length, 5)
  assert.equal(requests.at(-1).name, 'codex')
  await catalog.close()
  refresh()
  assert.equal(changes, 4)
  assert.equal(requests.length, 5)
})

function diskFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'cf-model-cache-'))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  const work = join(directory, DESKTOP.files.workDirectory)
  mkdirSync(work, { mode: 0o700 })
  const file = id => join(work, id + DESKTOP.files.workModelCacheSuffix)
  return { directory, work, file }
}

test('reopening reuses cached effort choices, fills only missing groups and respects plugin and CLI readiness', async t => {
  const { directory, work, file } = diskFixture(t)
  const calls = []
  const codex = { ...one, isDefault: true, efforts: ['low', 'high'], defaultEffort: 'low' }
  const agy = agyModels('neon-high\tNeon (High)\nneon-low\tNeon (Low)')
  const status = { codex: { available: true }, agy: { available: false }, grok: { available: false }, cursor: { available: false }, dsh: { available: false } }
  const open = () => createModelCatalog(id => status[id], { directory, load: async id => {
    calls.push(id)
    return id === 'codex' ? [{ ...codex, account: 'private', diagnostics: 'private' }] : agy
  } })
  const first = open()
  assert.equal(first.inspect('codex').modelsStatus, 'idle')
  assert.deepEqual(readdirSync(work), [])
  first.refreshModels(null, true)
  await setImmediate()
  assert.deepEqual(calls, ['codex'])
  assert.deepEqual(first.inspect('codex').models, [codex])
  assert.deepEqual(readdirSync(work), ['codex-models.json'])
  assert.equal(lstatSync(file('codex')).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(file('codex'), 'utf8')), { provider: 'codex', models: [codex] })
  await first.close()

  status.codex = { available: false, checking: true }
  status.agy = { available: true }
  const second = open()
  assert.deepEqual(second.inspect('codex').models, [codex])
  assert.equal(second.inspect('codex').modelsStatus, 'ready')
  second.refreshModels(null, true)
  await setImmediate()
  status.codex = { available: true }
  second.refreshModels(null, true)
  await setImmediate()
  assert.deepEqual(calls, ['codex', 'agy'])
  await second.close()

  const third = open()
  assert.deepEqual(third.inspect('agy').models, agy)
  assert.deepEqual(third.inspect('codex').models, [codex])
  third.refreshModels(null, true)
  assert.deepEqual(calls, ['codex', 'agy'])
  status.agy = { available: false }
  assert.deepEqual(third.inspect('agy').models, agy)
  third.refreshModels()
  await setImmediate()
  assert.deepEqual(calls, ['codex', 'agy', 'codex'])
  await third.close()
})

test('all CLI catalogs keep the last good list across failures, loss of availability and restart', async t => {
  const { directory, file } = diskFixture(t)
  const names = Object.keys(drivers)
  let available = true
  const open = () => createModelCatalog(() => ({ available }), { directory, names })
  const catalog = open()
  const refresh = async load => {
    catalog.refreshModels(null, false, names, load)
    await setImmediate()
  }
  await refresh(async () => [one])
  for (const load of [
    () => { throw new Error('launch failed') },
    async () => { throw new DOMException('expired', 'TimeoutError') },
    async () => [],
    async () => [two, null],
    async () => ({ error: 'failed' }),
  ]) {
    await refresh(load)
    for (const id of names) {
      assert.equal(catalog.inspect(id).modelsStatus, 'error')
      assert.deepEqual(catalog.inspect(id).models, [one])
    }
  }
  const pending = refresh(async () => [two])
  available = false
  await pending
  for (const id of names) {
    assert.deepEqual(catalog.inspect(id).models, [one])
    assert.deepEqual(JSON.parse(readFileSync(file(id), 'utf8')).models, [one])
  }
  await catalog.close()
  const reopened = open()
  for (const id of names) assert.deepEqual(reopened.inspect(id).models, [one])
  await reopened.close()
})

test('a failed or cancelled refresh keeps the last valid list on disk until a successful explicit refresh', async t => {
  const { directory, file } = diskFixture(t)
  const health = id => ({ available: id === 'codex' })
  const open = load => createModelCatalog(health, { directory, load })
  let calls = 0
  const first = open(async () => {
    if (++calls === 1) return [one]
    throw new Error('sensitive')
  })
  first.refreshModels()
  await setImmediate()
  first.refreshModels()
  await setImmediate()
  const failure = first.inspect('codex')
  assert.equal(failure.modelsStatus, 'error')
  assert.deepEqual(failure.models, [one])
  assert(!failure.modelError.includes('sensitive'))
  first.refreshModels(null, true)
  assert.equal(calls, 2)
  await first.close()
  const pending = Promise.withResolvers()
  const second = open(() => pending.promise)
  second.refreshModels()
  assert.deepEqual(second.inspect('codex').models, [one])
  const closed = second.close()
  pending.resolve([two])
  await closed
  const third = open(async () => [two])
  assert.deepEqual(third.inspect('codex').models, [one])
  third.refreshModels()
  await setImmediate()
  assert.deepEqual(JSON.parse(readFileSync(file('codex'), 'utf8')).models, [two])
  await third.close()
})

test('invalid, cross-CLI, oversized and symlinked model caches are ignored without following or overwriting links', async t => {
  const { directory, file } = diskFixture(t)
  const open = () => createModelCatalog(id => ({ available: id === 'codex' }), { directory, load: async () => [two] })
  const record = JSON.stringify({ provider: 'codex', models: [one] })
  for (const data of ['invalid', JSON.stringify({ provider: 'agy', models: [one] }),
    JSON.stringify({ provider: 'codex', models: [{ ...one, id: '--flag' }] }),
    JSON.stringify({ provider: 'codex', models: [{ ...one, name: 'Claude Code' }] }),
    record + ' '.repeat(DESKTOP.work.maxModelCacheBytes)]) {
    writeFileSync(file('codex'), data, { mode: 0o600 })
    const catalog = open()
    assert.equal(catalog.inspect('codex').modelsStatus, 'idle')
    await catalog.close()
  }
  const target = join(directory, 'leave-intact')
  writeFileSync(target, record, { mode: 0o600 })
  rmSync(file('codex'))
  symlinkSync(target, file('codex'))
  const catalog = open()
  assert.equal(catalog.inspect('codex').modelsStatus, 'idle')
  catalog.refreshModels(null, true)
  await setImmediate()
  assert.deepEqual(catalog.inspect('codex').models, [two])
  assert.equal(readFileSync(target, 'utf8'), record)
  assert(lstatSync(file('codex')).isFile())
  await catalog.close()
})

test('oversized fresh effort metadata never replaces a usable catalog or reaches snapshots', async t => {
  const { directory, file } = diskFixture(t)
  const efforts = Array.from({ length: maxModelsPerProvider }, (_, i) => ('level' + i).padEnd(maxRequestIdChars, 'x'))
  const excessive = Array.from({ length: maxModelsPerProvider }, (_, i) => ({ id: 'model' + i, name: 'Test', efforts }))
  const loads = [[one], excessive]
  const catalog = createModelCatalog(id => ({ available: id === 'codex' }), { directory, load: async () => loads.shift() })
  catalog.refreshModels()
  await setImmediate()
  catalog.refreshModels()
  await setImmediate()
  assert.equal(catalog.inspect('codex').modelsStatus, 'error')
  assert.deepEqual(catalog.inspect('codex').models, [one])
  assert.deepEqual(JSON.parse(readFileSync(file('codex'), 'utf8')).models, [one])
  await catalog.close()
})
