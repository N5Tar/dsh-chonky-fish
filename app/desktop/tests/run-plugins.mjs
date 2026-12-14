import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { DESKTOP, ROUTES } from '../../../core/contracts/spec.js'
import { createResources } from '../../shared/resources/index.js'
import { desktopPlugins } from '../modules/index.js'
import { createPluginHost, planPlugins } from '../plugin-host.js'
import { startPageServer } from '../page-server.js'
import { activeMenus } from '../nav.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-plugins-')))
const directory = join(root, DESKTOP.dataDir)
const { routes, files } = DESKTOP
const logger = { warn: () => {}, info: () => {} }
const start = (homeRoot = root, dshRunning = false) => startPageServer({ homeRoot, dshRunning, logger })
const get = (s, path, method = 'GET') => fetch('http://127.0.0.1:' + s.port + path, { method })
const set = (s, id, enabled) => s.setEnabled({ id, enabled, revision: s.catalog.revision })
const active = (s, id) => s.catalog.active.includes(id)
const byId = id => desktopPlugins.find(entry => entry.id === id)
const blank = { ...byId('pet.avatar'), native: undefined, start: () => {} }
const testEntry = (id, patch) => ({ ...blank, id, ...patch })

async function verifyHost() {
  const a = testEntry('a'), b = testEntry('b')
  assert.throws(() => planPlugins([a, a]), /重复/)
  assert.throws(() => planPlugins([a, { ...b, api: -1 }]), /无效/)
  assert.throws(() => planPlugins([{ ...a, requires: ['b'] }, { ...b, requires: ['a'] }]), /循环/)
  for (const patch of [{ tools: ['test'] }, { views: ['test'] }, { native: 'test' }]) {
    assert.throws(() => planPlugins([{ ...a, ...patch }, { ...b, ...patch }]), /重复/)
  }
  assert.throws(() => planPlugins([
    { ...a, paths: [{ kind: 'prefix', path: ROUTES.models }] },
    { ...b, paths: [{ kind: 'exact', path: ROUTES.modelsPage }] },
  ]), /冲突/)
  const trace = []
  const definitions = [
    testEntry('child', { requires: ['failed'] }),
    testEntry('missing', { requires: ['unknown'] }),
    testEntry('failed', { start({ track }) {
      track(() => trace.push('first'))
      track(() => trace.push('second'))
      throw new Error('error with private details')
    } }),
    testEntry('later', { requires: ['earlier'], start: () => ({ close: () => trace.push('later') }) }),
    testEntry('earlier', { start: () => ({ close: () => trace.push('earlier') }) }),
  ]
  const dir = join(root, 'contract')
  mkdirSync(dir)
  const host = createPluginHost({ definitions, directory: dir, logger })
  await host.start()
  assert.deepEqual(trace, ['second', 'first'])
  assert.deepEqual(host.catalog.active, ['earlier', 'later'])
  assert.equal(host.catalog.plugins.filter(p => p.status === 'blocked').length, 2)
  assert.doesNotMatch(JSON.stringify(host.catalog), /private details/)
  await assert.rejects(host.start(), /不可重复/)
  await Promise.all([host.close(), host.close()])
  assert.deepEqual(trace, ['second', 'first', 'later', 'earlier'])
  const upgraded = createPluginHost({ directory: dir, definitions: [
    testEntry('earlier', { permissions: ['more'] }), testEntry('later', { version: '2.0.0' }),
  ] })
  await upgraded.start()
  assert.deepEqual(upgraded.catalog.active, [])
  assert.ok(upgraded.catalog.plugins.every(p => p.error.includes('重新授权')))
  await upgraded.close()
  const lateDir = join(root, 'late')
  mkdirSync(lateDir)
  const afterReady = []
  const late = createPluginHost({ directory: lateDir, logger, definitions: [
    testEntry('async', { start({ signal }) {
      return { ready: Promise.resolve(), getFailure: () => new Error('failed after boot'), close() { afterReady.push(signal.aborted) } }
    } }),
    testEntry('downstream', { requires: ['async'], start: () => ({ close: () => afterReady.push('child') }) }),
    testEntry('other'),
  ] })
  await late.start()
  await late.settle()
  assert.deepEqual(late.catalog.active, ['other'])
  assert.deepEqual(afterReady, ['child', true])
  await late.close()
  console.log('ok 清单冲突、依赖失败、权限变更、局部回滚和逆序释放')
}

async function verifyToggles() {
  const first = await start()
  try {
    await assert.rejects(start(), /另一桌面宿主/)
    assert.deepEqual(first.catalog.active, planPlugins(desktopPlugins).filter(p => p.defaultEnabled).map(p => p.id))
    assert.equal((await get(first, routes.plugins)).status, 200)
    assert.equal((await get(first, routes.plugins, 'POST')).status, 405)
    assert.equal((await get(first, routes.hostStatus)).status, 200)
    assert.ok(!(await get(first, routes.hostStatus).then(res => res.text())).includes(first.catalog.revision))
    assert.throws(() => set(first, 'desktop.plugins', false), /不可修改/)
    const revision = first.catalog.revision
    set(first, 'desktop.ui-kit', false)
    assert.throws(() => first.setEnabled({ id: 'desktop.ui-kit', enabled: true, revision }), /已变更/)
    assert.equal((await get(first, routes.uiKitPage)).status, 200)
    set(first, 'desktop.ui-kit', true)
    assert.ok(!first.catalog.plugins.find(p => p.id === 'desktop.ui-kit').pendingRestart)
    assert.ok(!active(first, 'companion.pi'))
    assert.ok(!active(first, 'work.workspace'))
    set(first, 'work.workspace', true)
    for (const id of ['work.codex', 'work.agy', 'work.notice']) set(first, id, true)
    set(first, 'companion.pi', true)
  } finally { await first.close() }

  let count = 0
  for (const definition of desktopPlugins.filter(entry => !entry.required)) {
    const { id, views, tools, paths } = definition
    const previous = await start()
    try {
      assert.ok(active(previous, id), id)
      set(previous, id, false)
      assert.ok(active(previous, id))
    } finally { await previous.close() }
    const server = await start()
    try {
      assert.ok(!active(server, id))
      const expected = new Set()
      for (const entry of planPlugins(desktopPlugins)) {
        if (entry.id !== id && entry.requires.every(dep => expected.has(dep))) expected.add(entry.id)
      }
      assert.deepEqual(new Set(server.catalog.active), expected, id)
      for (const { path } of paths) assert.equal((await get(server, path)).status, 404, id + ' ' + path)
      for (const name of tools) assert.equal(server.runtime.tools.has(name), false, name)
      const menu = activeMenus(server.hostMode).map(([view]) => view)
      for (const view of views) {
        assert.ok(!menu.includes(view))
        const path = view === 'home' ? routes.page : routes.page + '?view=' + view
        assert.equal((await get(server, path)).status, 404, id)
      }
      if (id === 'connections.models') {
        assert.equal((await get(server, ROUTES.mcpPage)).status, 200)
        assert.ok(!active(server, 'companion.pi'))
        assert.equal((await server.runtime.send('没有模型')).ok, false)
      }
      if (id === 'connections.mcp') assert.equal((await get(server, ROUTES.modelsPage)).status, 200)
      if (id === 'desktop.home') assert.equal((await get(server, routes.page + '?view=chat')).status, 200)
      if (id === 'companion.voice') assert.ok(!(await get(server, routes.page + '?view=chat').then(r => r.text())).includes(routes.voiceBundle))
      if (id === 'companion.chat') assert.equal(server.runtime.send, undefined)
      if (id === 'pet.avatar') assert.ok(!active(server, 'pet.quick-chat'))
      set(server, id, true)
      count++
    } finally { await server.close() }
    assert.deepEqual(server.runtime.routes.list(), [])
    assert.deepEqual(server.runtime.tools.available(), [])
  }
  assert.equal(existsSync(join(directory, files.workDirectory)), false)
  console.log('ok ' + count + ' 个可选插件逐个停用、重启、验证依赖、页面、工具和接口')
}

async function verifyReadOnly() {
  const home = join(root, 'observe')
  const resources = createResources({ env: {}, homeRoot: home })
  const s = await start(home, true)
  try {
    for (const path of [ROUTES.models, ROUTES.mcp, ROUTES.modelsPage, ROUTES.mcpPage, ROUTES.skills + '?action=list']) {
      assert.equal((await get(s, path)).status, 200, path)
    }
    for (const [path, method] of [
      [ROUTES.models, 'PUT'], [ROUTES.mcp, 'PUT'], [ROUTES.modelsProbe], [ROUTES.modelsCatalog], [ROUTES.mcpTools],
      [ROUTES.mcpGoogleClient, 'PUT'], [ROUTES.mcpGoogleAuth], [ROUTES.mcpGoogleAuth, 'DELETE'],
      [routes.chatSend], [routes.chatReset], [routes.chatStop], [routes.turn], [ROUTES.skills],
    ]) assert.equal((await get(s, path, method || 'POST')).status, 409, path)
    assert.deepEqual(s.runtime.tools.available(), [])
    assert.equal(existsSync(resources.paths.home), false)
    assert.equal(existsSync(join(home, DESKTOP.dataDir, files.session)), false)
  } finally { await s.close() }
  console.log('ok 只读连接、探测、技能和聊天全部拒写，空陪伴目录无落盘')
}

async function verifyRecovery() {
  const server = await start()
  try {
    for (const item of desktopPlugins) if (!item.required) set(server, item.id, false)
  } finally { await server.close() }
  const privateHome = join(root, 'empty')
  const privateDir = join(privateHome, DESKTOP.dataDir)
  mkdirSync(privateDir, { recursive: true })
  writeFileSync(join(privateDir, files.pluginState), readFileSync(join(directory, files.pluginState)))
  const resources = createResources({ env: {}, homeRoot: privateHome })
  const empty = await start(privateHome)
  try {
    assert.deepEqual(empty.catalog.active, ['desktop.plugins'])
    assert.equal(existsSync(resources.paths.home), false)
    assert.equal((await get(empty, routes.runtime)).status, 404)
    assert.equal((await get(empty, routes.page)).status, 404)
    assert.equal((await get(empty, routes.plugins)).status, 200)
    assert.deepEqual(empty.runtime.tools.available(), [])
    set(empty, 'companion.state', true)
  } finally { await empty.close() }
  mkdirSync(join(resources.paths.migration, 'transactions', 'broken'), { recursive: true })
  writeFileSync(join(resources.paths.migration, 'transactions', 'broken', 'transaction.json'), '{')
  for (const readOnly of [false, true]) {
    const s = await start(privateHome, readOnly)
    try {
      assert.deepEqual(s.catalog.active, ['desktop.plugins'])
      assert.equal(existsSync(resources.paths.hello), false)
    } finally { await s.close() }
  }
  writeFileSync(join(directory, files.pluginState), '{')
  writeFileSync(join(directory, files.running), '{}')
  const broken = await start()
  try {
    assert.ok(broken.catalog.interrupted)
    assert.deepEqual(broken.catalog.active, ['desktop.plugins'])
    assert.equal((await get(broken, routes.plugins)).status, 200)
    set(broken, 'desktop.home', true)
  } finally { await broken.close() }
  const repaired = await start()
  try {
    assert.ok(!repaired.catalog.interrupted)
    assert.deepEqual(repaired.catalog.active, ['desktop.plugins', 'desktop.home'])
  } finally { await repaired.close() }
  console.log('ok 空宿主、导入中断、授权损坏、强退恢复、逐项重新授权')
}

async function verifyControl() {
  const home = join(root, 'parent')
  const child = spawn(process.execPath, [fileURLToPath(new URL('../page-server.js', import.meta.url))], {
    env: { ...process.env, CHONKYFISH_DESKTOP_HOME: home, CHONKYFISH_DESKTOP_PARENT: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const timeout = setTimeout(() => child.kill('SIGKILL'), DESKTOP.plugins.startupTimeoutMs)
  const exited = once(child, 'exit')
  let catalog, result, drained = false
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line.startsWith('PLUGINS=')) catalog = JSON.parse(line.slice('PLUGINS='.length))
      if (line.startsWith('PORT=')) {
        assert.ok(catalog)
        child.stdin.write(JSON.stringify({ type: 'plugins.set', revision: catalog.revision, id: 'pet.avatar', enabled: false }) + '\n')
      }
      if (line.startsWith('PLUGIN_RESULT=')) {
        result = JSON.parse(line.slice('PLUGIN_RESULT='.length))
        assert.ok(result.ok)
        assert.equal(result.revision, catalog.revision)
        assert.ok(catalog.plugins.find(p => p.id === 'pet.avatar').pendingRestart)
        child.stdin.end()
      }
      if (line === 'SHUTDOWN=OK') drained = true
    }
    assert.equal((await exited)[0], 0)
    assert.ok(drained && result.ok)
    assert.equal(existsSync(join(home, DESKTOP.dataDir, files.running)), false)
  } finally { clearTimeout(timeout); if (child.exitCode === null) child.kill() }
  console.log('ok 原生管道握手、授权回执、父进程退出自动排空')
}

try {
  await verifyHost()
  await verifyToggles()
  await verifyReadOnly()
  await verifyRecovery()
  await verifyControl()
} finally { rmSync(root, { recursive: true, force: true }) }
