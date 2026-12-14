/** 在临时目录验证首次设置与桌面插件生命周期的交界。 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { createResources } from '../../shared/resources/index.js'
import { createDesktopRegistry } from '../fish-runtime.js'
import { detectDesktopInstallation, install } from '../modules/hello.js'
import { statePlugin } from '../modules/panel-state.js'

function fixture(t) {
  const homeRoot = mkdtempSync(join(tmpdir(), 'cf-hello-plugins-'))
  const resources = createResources({ homeRoot })
  const registry = createDesktopRegistry()
  t.after(async () => {
    await registry.close()
    rmSync(homeRoot, { recursive: true, force: true })
  })
  return { homeRoot, resources, registry }
}

test('业务启动前识别新用户，空目录、插件偏好和后续自动建库不改变判定', async t => {
  const { resources, homeRoot } = fixture(t)
  mkdirSync(resources.paths.workspace, { recursive: true })
  const desktop = join(homeRoot, DESKTOP.dataDir)
  mkdirSync(desktop, { recursive: true })
  writeFileSync(join(desktop, DESKTOP.files.pluginState), '{}')
  writeFileSync(join(desktop, DESKTOP.files.pluginLock), '')
  assert.equal(await detectDesktopInstallation({ resources }), false)
  await resources.ensureLayout()
  writeFileSync(resources.paths.events, '')
  assert.equal(await detectDesktopInstallation({ resources }), false)
})

test('旧用户仅保留技能数据也能在升级时识别', async t => {
  const { resources } = fixture(t)
  mkdirSync(resources.paths.skills, { recursive: true })
  writeFileSync(join(resources.paths.skills, 'learned.json'), '{}')
  assert.equal(await detectDesktopInstallation({ resources }), true)
})

async function openHello(t, disabled, ports = {}) {
  const { resources, registry } = fixture(t)
  await resources.ensureLayout()
  const isActive = id => !disabled.has(id)
  const state = statePlugin({
    resources, isActive, hostMode: {},
    route: (path, handler) => registry.track(registry.routes.register({ path, handler })),
  })
  registry.track(state.close)
  async function request(method, payload) {
    const input = Readable.from(payload ? [Buffer.from(JSON.stringify(payload))] : [])
    input.method = method
    const result = {}
    await registry.routes.match(resources.routes.state)(input, {
      writeHead(status) { result.status = status },
      end(text) { if (text) result.body = JSON.parse(text) },
    })
    return result
  }
  const hello = await install(registry, {
    resources,
    installationExisting: false,
    isActive,
    panel: state.panel,
    absService: { syncClock() {} },
    ...ports,
  })
  registry.track(hello.close)
  const service = hello.getService()
  assert.ok(service)
  return { service, resources, panel: state.panel, request }
}

test('同版本的两次面板保存只有一次成功，首次设置保留账本且旧页面无法回写', async t => {
  const { request, service, panel } = await openHello(t, new Set())
  assert.deepEqual(await request('GET'), { status: 200, body: {} })
  const saves = await Promise.all([10, 20].map(balance => request('PUT', {
    generation: 0, state: { name: '鱼', ledger: [{ amount: balance }], balance },
  })))
  assert.deepEqual(saves.map(item => item.status).sort(), [204, 409])
  assert.equal(saves.find(item => item.status === 409).body.error.code, 'STALE_TARGET')
  const before = (await request('GET')).body
  assert.equal(before.generation, 1)
  const { state, expectedSources } = await service.bootstrap()
  assert.equal(expectedSources.panelGeneration, before.generation)
  const draft = await service.saveDraft({ expectedRevision: state.revision, patch: { name: '小鱼', perceptionRequested: false } })
  const result = await service.applyBase({ operationId: 'setup', expectedRevision: draft.revision, expectedSources })
  assert.equal(result.status, 'completed')
  assert.equal((await request('PUT', before)).status, 409)
  const current = await panel.read()
  assert.equal(current.generation, 2)
  assert.equal(current.state.name, '小鱼')
  assert.deepEqual(current.state.ledger, before.state.ledger)
  assert.equal(current.state.balance, before.state.balance)
})

test('迁移会等到已受理的身份保存完成，维护中拒绝面板与首次设置的新写入', async t => {
  const { resources, panel, request } = await openHello(t, new Set())
  const saving = panel.patchIdentity({ expectedGeneration: 0, name: '原名' })
  resources.setMigrationMaintenance(true)
  try {
    await resources.waitForMigrationAccesses()
    assert.equal(JSON.parse(readFileSync(resources.paths.state, 'utf8')).state.name, '原名')
    assert.equal((await saving).generation, 1)
    const blocked = await request('PUT', { generation: 1, state: { name: '另一个名字' } })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.error.code, 'MIGRATION_BUSY')
    await assert.rejects(panel.patchIdentity({ expectedGeneration: 1, name: '新名' }), { code: 'MIGRATION_BUSY' })
  } finally {
    resources.setMigrationMaintenance(false)
  }
  assert.equal((await panel.read()).state.name, '原名')
  assert.equal((await panel.patchIdentity({ expectedGeneration: 1, name: '新名' })).generation, 2)
})

test('停用人格及钱包后，面板保存不能改写它们保留的字段', async t => {
  const disabled = new Set()
  const { request, panel } = await openHello(t, disabled)
  const state = { name: '原名', prompt: '原设定', balance: 8, ledger: [{ amount: 8 }] }
  assert.equal((await request('PUT', { state })).status, 204)
  disabled.add('companion.wallet')
  disabled.add('companion.persona')
  const patch = { name: '新名', prompt: '新设定', balance: 0, ledger: [], profileDirectory: 'relative' }
  assert.equal((await request('POST', { generation: 1, state: patch })).status, 204)
  const current = await panel.read()
  for (const key of Object.keys(state)) assert.deepEqual(current.state[key], state[key])
  assert.notEqual(current.state.profileDirectory, patch.profileDirectory)
})

test('首次设置沿用宿主判定，停用人格、状态、作息或配置时不会留下半次提交', async t => {
  const disabled = new Set()
  const { service, resources } = await openHello(t, disabled)
  const { state, expectedSources } = await service.bootstrap()
  assert.equal(state.entryKind, 'new')
  const draft = await service.saveDraft({ expectedRevision: state.revision, patch: { perceptionRequested: false } })
  const input = { operationId: 'setup', expectedRevision: draft.revision, expectedSources }
  const originalConfig = readFileSync(resources.paths.config, 'utf8')
  for (const id of ['companion.persona', 'companion.state', 'companion.abs', 'desktop.config']) {
    disabled.add(id)
    await assert.rejects(service.applyBase(input), /UNAVAILABLE/)
    await assert.rejects(service.resume(input), /UNAVAILABLE/)
    disabled.delete(id)
  }
  assert.equal((await service.bootstrap()).state.operations.length, 0)
  assert.equal(existsSync(resources.paths.state), false)
  assert.equal(readFileSync(resources.paths.config, 'utf8'), originalConfig)
})

test('停用感知和社交后不检查配置或调用服务，明确不开启感知仍可完成设置', async t => {
  const disabled = new Set(['companion.social', 'companion.perception'])
  const { service, resources } = await openHello(t, disabled, {
    perception: { getService() { assert.fail('不可调用感知服务') } },
    social: { capabilityState() { assert.fail('不可调用社交服务') } },
  })
  for (const path of [resources.paths.socialConfig, resources.paths.perceptionPreferences]) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, 'invalid file')
  }
  const { state, expectedSources, current } = await service.bootstrap()
  assert.equal(current.perception.supported, false)
  assert.equal(current.social.configured, false)
  const requested = await service.saveDraft({ expectedRevision: state.revision, patch: { perceptionRequested: true } })
  const submit = draft => service.applyBase({ operationId: 'setup', expectedRevision: draft.revision, expectedSources })
  await assert.rejects(submit(requested), /HELLO_PERCEPTION_UNSUPPORTED/)
  const declined = await service.saveDraft({ expectedRevision: requested.revision, patch: { perceptionRequested: false } })
  assert.equal((await submit(declined)).status, 'completed')
  assert.equal(readFileSync(resources.paths.perceptionPreferences, 'utf8'), 'invalid file')
})
