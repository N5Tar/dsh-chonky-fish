import { rm } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { DESKTOP, ROUTES } from '../../../../core/contracts/spec.js'
import { writeCuaConfig } from '../../../shared/cua/store.js'
import { startPageServer } from '../../page-server.js'
import { install as installCuaTools } from '../../modules/cua-tools.js'
import { workCuaPlan } from '../cua.js'
import { projectComputer } from '../algorithms/codex-computer.js'
import { agyStep } from '../protocol/agy-steps.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-cua-e2e-')))
const win = process.platform === 'win32'
const mockBin = join(root, win ? 'cua-driver.exe' : 'cua-driver')
const script = win ? join(root,'driver.cjs') : mockBin
const logger = { warn: () => {}, info: () => {} }

writeFileSync(script, `#!/usr/bin/env node
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('cua-driver 0.5.1')
  process.exit(0)
}
if (args[0] === 'doctor') {
  console.log('cua-driver version 0.5.1')
  console.log('CuaDriver.app daemon: ready')
  console.log('Accessibility: granted')
  console.log('Screen Recording: granted')
  process.exit(0)
}
if (args[0] === 'permissions' && args[1] === 'grant') {
  console.log('Grant dialog opened')
  process.exit(0)
}
if (args[0] === 'mcp') {
  const rl = readline.createInterface({ input: process.stdin })
  rl.on('line', line => {
    if (!line.trim()) return
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} } } }) + '\\n')
    } else if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            { name: 'list_apps', description: 'List apps', inputSchema: { type: 'object', properties: {} } },
            { name: 'get_window_state', description: 'Window state', inputSchema: { type: 'object', properties: {} } },
            { name: 'click', description: 'Click UI', inputSchema: { type: 'object', properties: {} } },
            { name: 'kill_app', description: 'Kill app', inputSchema: { type: 'object', properties: {} } },
          ],
        },
      }) + '\\n')
    } else if (msg.method === 'tools/call') {
      if (msg.params.name === 'get_window_state') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [
              { type: 'text', text: 'AXWindow: Finder (pid=' + process.pid + ')' },
              { type: 'image', mimeType: 'image/png', data: 'B'.repeat(800_000) },
            ],
          },
        }) + '\\n')
      } else {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, tool: msg.params.name, args: msg.params.arguments }) }],
          },
        }) + '\\n')
      }
    }
  })
}
`, 'utf8')
if (win) {
  // Windows cannot exec a shebang file. Run the identical fixture through a
  // local console launcher, without installing a driver or touching the desktop.
  const src = join(root, 'fixture.cs')
  writeFileSync(src, `using System.Diagnostics;
class Fixture {
  static int Main(string[] args) {
    var info = new ProcessStartInfo(${JSON.stringify(process.execPath)}, ${JSON.stringify('"'+script+'" ')} + string.Join(" ",args));
    info.UseShellExecute = false;
    using (var p = Process.Start(info)) { p.WaitForExit(); return p.ExitCode; }
  }
}`)
  execFileSync(join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),
    ['/nologo','/out:'+mockBin,src],{windowsHide:true})
} else chmodSync(mockBin, 0o755)

async function testPluginsAndHttp() {
  const home = join(root, 'home-http')
  const server = await startPageServer({ homeRoot: home, dshRunning: false, logger })
  try {
    // Default disabled: all three Cua plugins inactive, routes return 404
    for (const id of ['connections.cua', 'work.cua', 'companion.cua-tools']) {
      assert.equal(server.catalog.active.includes(id), false, `${id} must default to disabled`)
    }
    const r404 = await fetch(`http://127.0.0.1:${server.port}${ROUTES.cua}`)
    assert.equal(r404.status, 404)
    const p404 = await fetch(`http://127.0.0.1:${server.port}${ROUTES.cuaPage}`)
    assert.equal(p404.status, 404)

    // Opt in connections.cua + work.cua only (companion.cua-tools stays off)
    server.setEnabled({ id: 'connections.cua', enabled: true, revision: server.catalog.revision })
    server.setEnabled({ id: 'work.cua', enabled: true, revision: server.catalog.revision })
  } finally {
    await server.close()
  }

  const server2 = await startPageServer({ homeRoot: home, dshRunning: false, logger })
  try {
    assert.equal(server2.catalog.active.includes('connections.cua'), true)
    assert.equal(server2.catalog.active.includes('work.cua'), true)
    assert.equal(server2.catalog.active.includes('companion.cua-tools'), false)

    // Cross-site blocked
    const evil = await fetch(`http://127.0.0.1:${server2.port}${ROUTES.cua}`, {
      headers: { origin: 'https://evil.example' },
    })
    assert.equal(evil.status, 403)

    // Page renders without innerHTML
    const pageRes = await fetch(`http://127.0.0.1:${server2.port}${ROUTES.cuaPage}`)
    assert.equal(pageRes.status, 200)
    const html = await pageRes.text()
    assert.ok(html.includes('cuaPage'))
    assert.ok(html.includes('mountCuaPanel'))

    // Read & Save config
    const putRes = await fetch(`http://127.0.0.1:${server2.port}${ROUTES.cua}?scope=work`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ binaryPath: mockBin, deliveryMode: 'background' }),
    })
    assert.equal(putRes.status, 200)
    const putData = await putRes.json()
    assert.equal(putData.ok, true)
    assert.equal(putData.binary.found, true)

    // Doctor
    const docRes = await fetch(`http://127.0.0.1:${server2.port}${ROUTES.cuaDoctor}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(docRes.status, 200)
    const docData = await docRes.json()
    assert.equal(docData.doctor.installed, true)
    assert.equal(docData.doctor.version, '0.5.1')
    assert.equal(docData.doctor.accessibility, 'granted')

    // Grant
    const grantRes = await fetch(`http://127.0.0.1:${server2.port}${ROUTES.cuaGrant}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(grantRes.status, 200)
    assert.equal((await grantRes.json()).ok, true)

    // Tools discovery
    const toolsRes = await fetch(`http://127.0.0.1:${server2.port}${ROUTES.cuaTools}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(toolsRes.status, 200)
    const toolsData = await toolsRes.json()
    assert.equal(toolsData.ok, true)
    assert.deepEqual(toolsData.tools.map(t => t.name), ['list_apps', 'get_window_state', 'click', 'kill_app'])
  } finally {
    await server2.close()
  }

  // Read-only mode blocks writes with 409
  const roServer = await startPageServer({ homeRoot: home, dshRunning: true, logger })
  try {
    const getRo = await fetch(`http://127.0.0.1:${roServer.port}${ROUTES.cua}`)
    assert.equal(getRo.status, 200)
    assert.equal((await getRo.json()).readOnly, true)

    const putRo = await fetch(`http://127.0.0.1:${roServer.port}${ROUTES.cua}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deliveryMode: 'foreground' }),
    })
    assert.equal(putRo.status, 409)
  } finally {
    await roServer.close()
  }
}

async function testWorkPlanAndBridge() {
  const cfgFile = join(root, 'work-cua.json')
  writeCuaConfig(cfgFile, {
    binaryPath: mockBin,
    deliveryMode: 'background',
    codexPolicy: 'auto',
    scopes: { work: { enabled: true, disabledTools: ['kill_app'] } },
  })

  // Codex native conflict avoidance under auto vs prefer_cua
  const nativeWithComputer = [{ name: 'computer-use', enabled: true, computer: true }]
  assert.deepEqual(workCuaPlan(cfgFile, 'codex', root, null, root, { nativeInventory: nativeWithComputer }), [])
  const agyPlan = workCuaPlan(cfgFile, 'agy', root, null, root)
  assert.equal(agyPlan.length, 1)
  assert.equal(agyPlan[0].name, DESKTOP.cua.serverName)

  writeCuaConfig(cfgFile, { codexPolicy: 'prefer_cua' })
  const codexPreferPlan = workCuaPlan(cfgFile, 'codex', root, null, root, { nativeInventory: nativeWithComputer })
  assert.equal(codexPreferPlan.length, 1)

  // Spawn cua-bridge.js and verify filtering + delivery_mode injection + clean teardown
  const child = spawn(agyPlan[0].command, agyPlan[0].args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide:true })
  const rl = createInterface({ input: child.stdout })
  const queue = []
  let waiter = null
  rl.on('line', line => {
    const msg = JSON.parse(line)
    if (waiter) { const fn = waiter; waiter = null; fn(msg) }
    else queue.push(msg)
  })
  const nextMessage = () => queue.length ? Promise.resolve(queue.shift()) : new Promise(r => { waiter = r })
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n')

  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  const initRes = await nextMessage()
  assert.equal(initRes.id, 1)

  send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  const listRes = await nextMessage()
  assert.deepEqual(listRes.result.tools.map(t => t.name), ['list_apps', 'get_window_state', 'click'])

  // Disabled tool rejected
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'kill_app', arguments: { app: 'Finder' } } })
  const blockedRes = await nextMessage()
  assert.equal(blockedRes.error.code, -32601)

  // Enabled interaction tool gets delivery_mode: 'background' injected
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'click', arguments: { x: 100, y: 200 } } })
  const clickRes = await nextMessage()
  const payload = JSON.parse(clickRes.result.content[0].text)
  assert.equal(payload.tool, 'click')
  assert.equal(payload.args.delivery_mode, 'background')
  const childPid = payload.pid

  // Closing stdin tears down bridge and child cleanly
  child.stdin.end()
  await once(child, 'exit')
  rl.close()
  let childAlive = true
  try { process.kill(childPid, 0) } catch { childAlive = false }
  assert.equal(childAlive, false, 'cua-driver child should exit cleanly when bridge closes')
}

async function testCompanionTools() {
  const cfgFile = join(root, 'pet-cua.json')
  writeCuaConfig(cfgFile, {
    binaryPath: mockBin,
    deliveryMode: 'background',
    scopes: { pet: { enabled: true, disabledTools: ['kill_app'] } },
  })

  const registered = new Map()
  const listeners = new Map()
  const runtime = {
    readOnly: false,
    tools: {
      register(def) {
        registered.set(def.name, def)
        return () => registered.delete(def.name)
      },
    },
    on(event, fn) {
      listeners.set(event, fn)
      return () => listeners.delete(event)
    },
  }

  const handle = await installCuaTools(runtime, {
    resources: { paths: { cua: cfgFile } },
    hostMode: { readOnly: false },
    cuaIdleMs: 5000,
    logger,
  })

  try {
    assert.deepEqual(handle.listRegistered(), ['cua__list_apps', 'cua__get_window_state', 'cua__click'])
    assert.equal(registered.has('cua__kill_app'), false)

    // Image block protection (no 800KB base64 dump!)
    const stateOut = await registered.get('cua__get_window_state').execute({})
    assert.ok(stateOut.includes('AXWindow: Finder'))
    assert.ok(stateOut.includes('已省略超大桌面截图'))
    assert.ok(!stateOut.includes('BBBB'))

    // Session reuse + delivery_mode injection
    const pidMatch = stateOut.match(/pid=(\d+)/)
    assert.ok(pidMatch)
    const clickOut = await registered.get('cua__click').execute({ x: 5, y: 6 })
    const clickJson = JSON.parse(clickOut)
    assert.equal(String(clickJson.pid), pidMatch[1])
    assert.equal(clickJson.args.delivery_mode, 'background')
  } finally {
    await handle.close()
  }
  assert.equal(registered.size, 0)
}

function testStepProjections() {
  const codexStep = projectComputer({
    server: DESKTOP.cua.serverName,
    tool: 'click',
    arguments: { app_name: 'Finder', bundle_id: 'com.apple.finder', label: '新建文件夹' },
  }, null, DESKTOP.work)
  assert.deepEqual(codexStep, {
    kind: 'computer',
    title: 'Finder',
    summary: '点击界面元素「新建文件夹」',
    appId: 'com.apple.finder',
  })

  const acpTool = { name: `mcp__${DESKTOP.cua.serverName}__get_window_state`, kind: 'other', mcp: true }
  const acpStep = agyStep(root, acpTool, {
    toolCallId: 'call-1',
    rawInput: { app_name: 'Safari', bundle_id: 'com.apple.Safari' },
  }, 'running')
  assert.equal(acpStep.kind, 'computer')
  assert.equal(acpStep.title, 'Safari')
  assert.equal(acpStep.appId, 'com.apple.Safari')
  assert.equal(acpStep.summary, '读取窗口状态')
}

try {
  await testPluginsAndHttp()
  await testWorkPlanAndBridge()
  await testCompanionTools()
  testStepProjections()
  console.log('ok app/desktop/work/tests/run-cua.mjs passed')
} finally {
  await rm(root, { recursive: true, force: true, maxRetries:8 })
}
