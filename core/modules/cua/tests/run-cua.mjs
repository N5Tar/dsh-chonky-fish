import assert from 'node:assert/strict'
import { cuaRegistry, classifyCuaTool, DEFAULT_CUA_CONFIG } from '../registry.js'

// 1. normalizeConfig defaults and sanitization
{
  const def = cuaRegistry.normalizeConfig(null)
  assert.equal(def.schema, DEFAULT_CUA_CONFIG.schema)
  assert.equal(def.backend, 'driver')
  assert.equal(def.deliveryMode, 'background')
  assert.equal(def.codexPolicy, 'auto')
  assert.equal(def.scopes.work.enabled, true)
  assert.deepEqual(def.scopes.work.disabledTools, [])
  assert.equal(def.scopes.pet.enabled, false)
  assert.deepEqual(def.scopes.pet.disabledTools, ['kill_app'])

  const dirty = cuaRegistry.normalizeConfig({
    backend: 'evil',
    binaryPath: '/opt/bin/cua-driver\nrm -rf /',
    deliveryMode: 'invalid',
    codexPolicy: 'prefer_cua',
    scopes: {
      work: { enabled: false, disabledTools: ['click', 'click', 'bad tool!', '  drag  '] },
      pet: { enabled: true, disabledTools: ['kill_app', 'launch_app'] },
    },
  })
  assert.equal(dirty.backend, 'driver')
  assert.equal(dirty.binaryPath, '')
  assert.equal(dirty.deliveryMode, 'background')
  assert.equal(dirty.codexPolicy, 'prefer_cua')
  assert.equal(dirty.scopes.work.enabled, false)
  assert.deepEqual(dirty.scopes.work.disabledTools, ['click', 'drag'])
  assert.equal(dirty.scopes.pet.enabled, true)
  assert.deepEqual(dirty.scopes.pet.disabledTools, ['kill_app', 'launch_app'])
}

// 2. resolveWorkAttachment & Codex conflict policy
{
  const base = cuaRegistry.normalizeConfig({})
  const codexWithNative = [{ name: 'computer-use', enabled: true, computer: true }]
  assert.deepEqual(
    cuaRegistry.resolveWorkAttachment({ config: base, provider: 'codex', nativeInventory: codexWithNative, binaryAvailable: true }),
    { attach: false, reason: 'codex_native_computer' },
  )
  assert.deepEqual(
    cuaRegistry.resolveWorkAttachment({ config: base, provider: 'agy', nativeInventory: [], binaryAvailable: true }),
    { attach: true, reason: 'ready' },
  )
  assert.deepEqual(
    cuaRegistry.resolveWorkAttachment({
      config: { ...base, codexPolicy: 'prefer_cua' },
      provider: 'codex',
      nativeInventory: codexWithNative,
      binaryAvailable: true,
    }),
    { attach: true, reason: 'ready' },
  )
  assert.deepEqual(
    cuaRegistry.resolveWorkAttachment({ config: base, provider: 'agy', nativeInventory: [], binaryAvailable: false }),
    { attach: false, reason: 'binary_unavailable' },
  )
  assert.deepEqual(
    cuaRegistry.resolveWorkAttachment({
      config: { ...base, scopes: { ...base.scopes, work: { enabled: false, disabledTools: [] } } },
      provider: 'agy',
      nativeInventory: [],
      binaryAvailable: true,
    }),
    { attach: false, reason: 'work_scope_disabled' },
  )
}

// 3. Tool filtering & deliveryMode injection
{
  const cfg = cuaRegistry.normalizeConfig({
    scopes: { pet: { enabled: true, disabledTools: ['kill_app'] } },
  })
  const tools = [{ name: 'list_apps' }, { name: 'click' }, { name: 'kill_app' }]
  assert.deepEqual(cuaRegistry.filterTools(tools, cfg, 'pet').map(t => t.name), ['list_apps', 'click'])
  assert.equal(cuaRegistry.isToolEnabled('kill_app', cfg, 'pet'), false)
  assert.equal(cuaRegistry.isToolEnabled('click', cfg, 'pet'), true)
  assert.equal(classifyCuaTool('list_windows'), 'perception')
  assert.equal(classifyCuaTool('click'), 'interaction')
  assert.equal(classifyCuaTool('kill_app'), 'lifecycle')

  assert.deepEqual(cuaRegistry.applyDeliveryMode('click', { x: 10, y: 20 }, 'background'), { x: 10, y: 20, delivery_mode: 'background' })
  assert.deepEqual(cuaRegistry.applyDeliveryMode('click', { x: 10, delivery_mode: 'foreground' }, 'background'), { x: 10, delivery_mode: 'foreground' })
  assert.deepEqual(cuaRegistry.applyDeliveryMode('list_apps', {}, 'background'), {})
  assert.deepEqual(cuaRegistry.applyDeliveryMode('click', { x: 10 }, 'foreground'), { x: 10 })
}

// 4. Image payload protection
{
  const largeBase64 = 'A'.repeat(900_000)
  const out = cuaRegistry.formatOutput({
    content: [
      { type: 'text', text: 'window ok' },
      { type: 'image', mimeType: 'image/png', data: largeBase64 },
    ],
  })
  assert.ok(out.includes('window ok'))
  assert.ok(out.includes('已省略超大桌面截图'))
  assert.ok(!out.includes('AAAA'))

  const smallOut = cuaRegistry.formatOutput({
    content: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
  })
  assert.ok(smallOut.includes('已捕获桌面截图'))
  assert.ok(!smallOut.includes('iVBORw0KGgo='))
}

// 5. Projection for work step display
{
  assert.equal(cuaRegistry.isCuaServer('chonkyfish_cua'), true)
  assert.equal(cuaRegistry.isCuaServer('cua-driver'), true)
  assert.equal(cuaRegistry.isCuaServer('other'), false)

  const step = cuaRegistry.projectCall({
    server: 'chonkyfish_cua',
    tool: 'click',
    arguments: { app_name: 'Finder', bundle_id: 'com.apple.finder', label: '下载' },
  })
  assert.deepEqual(step, {
    kind: 'computer',
    title: 'Finder',
    summary: '点击界面元素「下载」',
    appId: 'com.apple.finder',
  })

  const hotkeyStep = cuaRegistry.projectCall({
    tool: 'mcp__chonkyfish_cua__hotkey',
    arguments: { keys: ['cmd', 'c'] },
  }, step)
  assert.deepEqual(hotkeyStep, {
    kind: 'computer',
    title: 'Finder',
    summary: '触发快捷键 cmd+c',
    appId: 'com.apple.finder',
  })
}

console.log('ok core/modules/cua tests passed')
