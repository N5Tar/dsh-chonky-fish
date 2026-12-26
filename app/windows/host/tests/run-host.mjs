import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DESKTOP, HOME_DIR, ROUTES } from '../../../../core/contracts/spec.js'
import { createPluginHost, createPluginGrantReader } from '../../../desktop/plugin-host.js'
import { desktopPlugins } from '../../../desktop/modules/index.js'
import { startPageServer } from '../../../desktop/page-server.js'
import { requireWindowsDesktopHome } from '../../../shared/platform/windows-desktop-home.js'
import { windowsHostOptions } from '../main.mjs'
import { windowsPlugins } from '../plugins.js'

const { routes, files } = DESKTOP
const win = { skip: process.platform !== 'win32', timeout: 45_000 }
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fish-windows-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, '独立 资料')
  const dsh = join(dir, 'DSH')
  mkdirSync(join(dsh, HOME_DIR), { recursive: true })
  writeFileSync(join(dsh, HOME_DIR, 'marker'), 'untouched')
  return { dir, home, dsh, env: { CHONKYFISH_DESKTOP_HOME: home, DSH_HOME: dsh } }
}

test('Windows registration leaves the default Mac grants and dependencies intact', () => {
  assert.ok(desktopPlugins.every(p => p.platforms.join() === 'macos'))
  assert.ok(windowsPlugins.every(p => p.platforms.join() === 'windows'))
  const lookup = (entries, id) => entries.find(p => p.id === id)
  const mac = lookup(desktopPlugins, 'work.codex'), pc = lookup(windowsPlugins, 'work.codex')
  assert.equal(mac.defaultEnabled, true)
  assert.equal(mac.defaultWith, 'work.workspace')
  assert.ok(mac.permissions.includes('work.edit'))
  assert.equal(pc.defaultEnabled, true)
  assert.equal(pc.defaultWith, 'work.workspace')
  assert.deepEqual(pc.permissions, ['work.execute', 'work.read', 'work.edit', 'network', 'process'])
  for (const id of ['work.visual', 'work.inspector']) {
    assert.equal(lookup(windowsPlugins, id).follows, 'work.workspace')
    assert.equal(lookup(windowsPlugins, id).required, true)
  }
  for (const id of ['companion.pi', 'companion.tools', 'companion.perception']) {
    assert.ok(lookup(desktopPlugins, id))
    assert.equal(lookup(windowsPlugins, id), undefined)
  }
})

test('reject missing or overlapping homes, junctions and protected children before any writes', win, t => {
  const { home, dsh, dir, env } = fixture(t)
  const alias = join(dir, 'alias')
  symlinkSync(dsh, alias, 'junction')
  for (const path of [undefined, '', 'relative', 'C:', dir, dsh.toUpperCase(), join(dsh, 'missing'),
    alias, join(alias, HOME_DIR), join(alias, 'new', 'home')]) {
    assert.throws(() => requireWindowsDesktopHome({ ...env, CHONKYFISH_DESKTOP_HOME: path }))
  }
  assert.equal(requireWindowsDesktopHome(env), home)
  symlinkSync(join(dsh, HOME_DIR), join(home, DESKTOP.dataDir), 'junction')
  assert.throws(() => requireWindowsDesktopHome(env))
  assert.deepEqual(readdirSync(dsh), [HOME_DIR])
  assert.deepEqual(readdirSync(join(dsh, HOME_DIR)), ['marker'])
  assert.equal(readFileSync(join(dsh, HOME_DIR, 'marker'), 'utf8'), 'untouched')
})

test('independent local host, panel registration, streaming chat, recovery and native-only grants', win, async t => {
  const { home, dsh, env } = fixture(t)
  const requests = []
  const mock = createServer(async (req, res) => {
    let data = ''
    req.setEncoding('utf8')
    for await (const part of req) data += part
    requests.push(JSON.parse(data))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const content of ['欢迎', '回来']) {
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  let host
  const options = windowsHostOptions(env)
  const get = (path, init) => fetch('http://127.0.0.1:' + host.port + path, init)
  const send = (path, value, method = 'POST') => get(path, { method,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) })
  try {
    host = await startPageServer(options)
    assert.equal(host.hostMode.sharedWithDsh, false)
    assert.deepEqual(host.catalog.plugins.filter(p => p.status !== 'active').map(p => p.id).sort(),
      ['connections.cua', 'work.cua', 'work.memories', 'work.notice'])
    await assert.rejects(startPageServer(options), /另一桌面宿主/)
    assert.equal((await get(routes.page, { headers: { Origin: 'https://example.invalid' } })).status, 403)
    assert.equal((await get(routes.page, { headers: { Origin: 'null' } })).status, 403)
    const landing = await (await get(routes.page)).text()
    assert.match(landing, /window\.chrome\.webview\.postMessage\(\{ type: 'work\.open'/)
    assert.doesNotMatch(landing, /macOS|\.webkit\.messageHandlers/)
    assert.match(landing, /Codex 执行器以全权限运行/)
    const plugins = await (await get(routes.plugins)).text()
    assert.match(plugins, /type: 'plugins\.set'/)
    assert.doesNotMatch(plugins, /Computer Use|\.webkit\.messageHandlers/)
    assert.match(plugins, /Codex 执行器（全权限）/)
    assert.match(plugins, /无需逐次确认/)
    assert.equal((await send(routes.plugins, {})).status, 405)
    for (const path of [routes.page + '?view=chat', routes.settingsPage, ROUTES.modelsPage, ROUTES.voiceCapabilities]) {
      assert.equal((await get(path)).status, 200)
    }
    assert.equal((await get(ROUTES.cuaPage)).status, 404)
    assert(host.catalog.active.includes('desktop.appearance'))
    assert(host.catalog.active.includes('work.mcp'))
    const workMcp = ROUTES.mcp + '?scope=work'
    assert.equal((await get(ROUTES.mcpPage)).status, 200)
    const config = { mcpServers: { isolated: { url: 'https://example.invalid/mcp', headers: { Authorization: 'PRIVATE_TEST' } } } }
    assert.equal((await (await send(workMcp, { action: 'import', config })).json()).ok, true)
    const connections = await (await get(workMcp)).json()
    assert.equal(connections.scope, 'work')
    assert(connections.servers.some(row => row.name === 'isolated' && row.enabled))
    assert(!JSON.stringify(connections).includes('PRIVATE_TEST'))
    assert(!(await (await get(ROUTES.mcp)).json()).servers.find(row => row.name === 'isolated')?.enabled)
    assert.equal((await get(workMcp, { headers: { Origin: 'https://example.invalid' } })).status, 403)
    assert.equal((await send(ROUTES.proactive, {})).status, 409)
    assert.equal((await send(ROUTES.proactive, { sessionId: DESKTOP.sessionId })).status, 409)
    assert.equal((await send(ROUTES.session, { sessionId: 'wrong' })).status, 400)
    assert.equal((await send(ROUTES.session, { sessionId: DESKTOP.sessionId, panelFocused: true })).status, 200)
    const api = 'http://127.0.0.1:' + mock.address().port
    assert.equal((await send(ROUTES.models, { activeId: 'deepseek',
      providers: [{ id: 'deepseek', name: 'test', baseUrl: api, model: 'test', apiKey: 'fake' }] }, 'PUT')).status, 200)
    assert.deepEqual(await (await send(routes.turn, { text: '一轮测试' })).json(), { ok: true, text: '欢迎回来' })
    assert.match(requests[0].messages[0].content, /Windows 桌面版/)
    assert.equal(requests[0].stream, true)
    const { revision } = host.catalog
    host.setEnabled({ id: 'work.workspace', enabled: false, revision })
    assert.throws(() => host.setEnabled({ id: 'work.workspace', enabled: true, revision }), /状态已变更/)
    await host.close()
    host = await startPageServer(windowsHostOptions(env))
    assert.ok(!host.catalog.active.includes('work.workspace'))
    assert.doesNotMatch(await (await get(routes.page)).text(), /work\.open/)
    assert.match(await (await get(routes.chat)).text(), /欢迎回来/)
    await host.close()
    writeFileSync(join(home, DESKTOP.dataDir, files.pluginState), '{')
    host = await startPageServer(windowsHostOptions(env))
    assert.deepEqual(host.catalog.active, ['desktop.plugins'])
    assert.equal((await get(routes.chat)).status, 404)
    assert.deepEqual(readdirSync(join(dsh, HOME_DIR)), ['marker'])
  } finally {
    await host?.close()
    await new Promise(done => mock.close(done))
  }
})

test('Windows parent pipe, pet animation, approval, shutdown and EOF cleanup', win, async t => {
  const { home, env } = fixture(t)
  for (const eof of [false, true]) {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../main.mjs', import.meta.url))], {
      env: { ...process.env, ...env, CHONKYFISH_DESKTOP_PARENT: '1' },
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, timeout: 15_000,
    })
    const closed = once(child, 'close')
    const rows = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    async function read(key) {
      const row = await rows.next()
      assert.equal(row.done, false, 'missing ' + key)
      assert.equal(row.value.split('=')[0], key)
      return row.value.slice(key.length + 1)
    }
    const send = command => child.stdin.write(JSON.stringify(command) + '\n')
    try {
      const catalog = JSON.parse(await read('PLUGINS'))
      assert.ok(Number(await read('PORT')) > 0)
      assert.match(await read('PREF:preventIdleSleep'), /^[01]$/)
      assert.match(await read('PREF:locale'), /^(zh-CN|en)$/)
      if (eof) {
        assert.ok(!catalog.active.includes('pet.quick-chat'))
        child.stdin.end()
      } else {
        send({ type: 'pet.motion', enabled: true })
        assert.match(await read('AVATAR'), /^\d+$/)
        send({ type: 'pet.motion', enabled: false })
        assert.match(await read('AVATAR'), /^\d+$/)
        send({ type: 'plugins.set', id: 'pet.quick-chat', enabled: false, revision: catalog.revision })
        assert.notEqual(JSON.parse(await read('PLUGINS')).revision, catalog.revision)
        assert.ok(JSON.parse(await read('PLUGIN_RESULT')).ok)
        send({ type: 'shutdown' })
      }
      assert.equal(await read('SHUTDOWN'), 'OK')
      assert.equal((await closed)[0], 0)
      assert.ok(!existsSync(join(home, DESKTOP.dataDir, files.running)))
    } finally {
      if (child.exitCode === null) child.kill()
      await closed
    }
  }
})

test('a Windows read-only grant requires a new decision before file writes', win, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cf-codex-upgrade-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const definitions = windowsPlugins.filter(p => p.id.startsWith('work.')).map(p => ({ ...p, start() {} }))
  const old = definitions.map(p => ['work.codex','work.details'].includes(p.id)
    ? { ...p, permissions: p.id === 'work.codex' ? ['work.read', 'network', 'process'] : ['work.read','process'] } : p)
  const previous = createPluginHost({ definitions: old, directory })
  await previous.start({})
  assert(previous.active.has('work.codex'))
  await previous.close()
  const current = createPluginHost({ definitions, directory })
  await current.start({})
  const plugin = definitions.find(p => p.id === 'work.codex')
  const reader = createPluginGrantReader(directory, definitions, new Set(definitions.map(p => p.id)))
  assert(!current.active.has(plugin.id))
  assert(!reader(plugin))
  assert(!current.active.has('work.details'))
  assert(!reader(definitions.find(p => p.id === 'work.details')))
  assert(current.active.has('work.workspace'))
  current.setEnabled({ id: plugin.id, enabled: true, revision: current.catalog.revision })
  await current.close()
  const restarted = createPluginHost({ definitions, directory })
  await restarted.start({})
  assert(restarted.active.has(plugin.id))
  assert(reader(plugin))
  await restarted.close()
})
