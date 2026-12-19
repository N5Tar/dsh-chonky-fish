import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { readCuaConfig, writeCuaConfig } from '../store.js'
import { parseDoctorOutput, resolveCuaBinary, runCuaDoctor, runCuaPermissionsGrant } from '../driver.js'
import { createCuaSession } from '../session.js'

const dir = mkdtempSync(join(tmpdir(), 'cf-cua-shared-'))
const mockBin = join(dir, 'cua-driver')

writeFileSync(mockBin, `#!/usr/bin/env node
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('cua-driver 0.4.2')
  process.exit(0)
}
if (args[0] === 'doctor') {
  console.log('cua-driver version 0.4.2')
  console.log('CuaDriver.app daemon: ready')
  console.log('Accessibility: granted')
  console.log('Screen Recording: denied')
  process.exit(0)
}
if (args[0] === 'permissions' && args[1] === 'grant') {
  console.log('Opened macOS Accessibility settings for CuaDriver.app')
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
            { name: 'list_apps', description: 'List running apps', inputSchema: { type: 'object', properties: {} } },
            { name: 'click', description: 'Click element', inputSchema: { type: 'object', properties: {} } },
          ],
        },
      }) + '\\n')
    } else if (msg.method === 'tools/call') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, tool: msg.params.name, args: msg.params.arguments }) }],
        },
      }) + '\\n')
    }
  })
}
`, 'utf8')
chmodSync(mockBin, 0o755)

try {
  // 1. Store atomic read/write
  const cfgFile = join(dir, 'cua.json')
  const initial = readCuaConfig(cfgFile)
  assert.equal(initial.deliveryMode, 'background')
  const saved = writeCuaConfig(cfgFile, {
    binaryPath: mockBin,
    scopes: { pet: { enabled: true, disabledTools: ['kill_app'] } },
  })
  assert.equal(saved.binaryPath, mockBin)
  assert.equal(saved.scopes.pet.enabled, true)
  assert.equal(saved.scopes.work.enabled, true)
  assert.deepEqual(readCuaConfig(cfgFile), saved)

  // 2. Binary resolution & doctor
  const byConfig = resolveCuaBinary({ binaryPath: mockBin })
  assert.deepEqual(byConfig, { found: true, path: mockBin, source: 'config' })

  const byPath = resolveCuaBinary({ binaryPath: '' }, { env: { PATH: dir }, home: dir })
  assert.deepEqual(byPath, { found: true, path: mockBin, source: 'path' })

  const missing = resolveCuaBinary({ binaryPath: '' }, { env: { PATH: '' }, home: dir })
  assert.equal(missing.found, false)

  const doc = await runCuaDoctor({ binaryPath: mockBin })
  assert.equal(doc.installed, true)
  assert.equal(doc.version, '0.4.2')
  assert.equal(doc.daemon, 'ready')
  assert.equal(doc.accessibility, 'granted')
  assert.equal(doc.screenRecording, 'denied')
  assert.equal(doc.ok, true)

  const parsedJson = parseDoctorOutput(JSON.stringify({ version: '0.5.0', daemon: true, accessibility: false, screen_recording: true }), 1)
  assert.deepEqual(parsedJson, { version: '0.5.0', daemon: 'ready', accessibility: 'denied', screenRecording: 'granted' })

  const grant = await runCuaPermissionsGrant({ binaryPath: mockBin })
  assert.equal(grant.ok, true)
  assert.ok(grant.output.includes('Accessibility'))

  // 3. Session pooling & idle timeout recycling
  const session = createCuaSession({ binaryPath: mockBin, idleMs: 180, requestTimeoutMs: 3000 })
  const tools = await session.listTools()
  assert.deepEqual(tools.map(t => t.name), ['list_apps', 'click'])
  const pid1 = session.pid()
  assert.ok(pid1 > 0)

  const call1 = await session.callTool('click', { x: 1, delivery_mode: 'background' })
  const call2 = await session.callTool('list_apps', {})
  const body1 = JSON.parse(call1.content[0].text)
  const body2 = JSON.parse(call2.content[0].text)
  assert.equal(body1.pid, pid1)
  assert.equal(body2.pid, pid1)
  assert.equal(body1.args.delivery_mode, 'background')

  // Wait for idle timeout recycle
  await delay(300)
  assert.equal(session.isConnected(), false)

  // Re-connects seamlessly on next call with new PID
  const call3 = await session.callTool('list_apps', {})
  const body3 = JSON.parse(call3.content[0].text)
  assert.notEqual(body3.pid, pid1)

  session.close()
  assert.equal(session.isConnected(), false)

  console.log('ok app/shared/cua tests passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
