import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAgentBridge } from '../agent-bridge.js'
import { openWorkspace } from '../store.js'
import { buildWorkAgent } from '../tools/build-work-agent.mjs'
import { defaults } from '../algorithms/provider-settings.js'
import { providerRuntime } from '../provider-runtime.js'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-agent-roles-cli-')))
  const bin = join(root, 'bin')
  const directory = join(root, 'desktop')
  mkdirSync(bin)
  mkdirSync(directory)
  const agent = buildWorkAgent(bin)
  const runtime = providerRuntime(directory, () => false)
  const runner = {
    ...runtime,
    background: () => true,
    agentEnabled: () => true,
    status: () => ({}),
    notices: () => false,
    inspect(id) {
      return { ...runtime.inspect(id), available: true, reason: '', modelsStatus: 'ready', model: 'gpt-5.4',
        models: [{ id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['low', 'high'] }] }
    },
    registerAgentStop: () => () => {},
  }
  const workspace = openWorkspace({ directory, protectedRoots: [], runner })
  const db = { prepare() { throw new Error('roles command must not access the agent database') } }
  const bridge = createAgentBridge({
    agentPath: agent,
    db,
    runner,
    inspect: () => ({ available: true, enabled: true, model: '', models: [] }),
    providerRoster: () => [],
    backgroundGroups: () => [],
    projectId: 'roles-test-project',
    threadId: 'roles-test-thread',
    cwd: root,
    execute: async () => { throw new Error('roles must not launch a child CLI') },
    agentRoles: input => {
      const result = workspace.handle({ requestId: 'roles-test', type: 'agentRoles', input })
      if (!result.ok) throw new Error(result.error)
      return result.data
    },
  })
  bridge.bind({ agentContext: {
    roleSettingsAllowed: true,
    backgroundGroups: () => [],
  } }, { items: new Map() })
  t.after(async () => {
    await bridge.close()
    await workspace.close()
    runtime.close?.()
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  })
  return { agent, bridge, db, workspace }
}

function run(agent, bridge, command, payload) {
  return new Promise((resolve, reject) => {
    const args = payload === undefined ? [agent, command] : [agent, command, JSON.stringify(payload)]
    const child = spawn(process.execPath, args, {
      env: { ...process.env, CHONKYFISH_AGENT_SOCKET: bridge.environment.CHONKYFISH_AGENT_SOCKET },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout = [], stderr = []
    child.stdout.on('data', chunk => stdout.push(chunk))
    child.stderr.on('data', chunk => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', code => resolve({ code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }))
  })
}

test('FishAgent roles save updates the persisted Settings roster without launching a child CLI', async t => {
  const f = fixture(t)
  const providerId = 'codex.routing-test'
  const configured = f.workspace.handle({ requestId: 'provider-add', type: 'providerSettings', input: {
    action: 'add', id: providerId, config: { ...defaults(providerId), name: 'Codex fixture' },
  } })
  assert.equal(configured.ok, true, configured.error)

  const noArgRead = await run(f.agent, f.bridge, 'roles')
  assert.equal(noArgRead.code, 0, noArgRead.stderr)
  assert.equal(JSON.parse(noArgRead.stdout).roles.some(item => item.id === 'coding'), true)

  const role = {
    id: 'coding', title: 'Coding', providerId, model: 'gpt-5.4', effort: 'high',
    whenToUse: 'Coding work routed through the configured Codex fixture.',
  }

  const result = await run(f.agent, f.bridge, 'roles', { action: 'save', role })
  assert.equal(result.code, 0, result.stderr)
  const saved = JSON.parse(result.stdout)
  assert.equal(saved.roles.some(item => item.id === role.id && item.providerId === providerId &&
    item.model === 'gpt-5.4' && item.effort === 'high'), true)

  const settingsRead = f.workspace.handle({ requestId: 'settings-read', type: 'agentRoles', input: { action: 'read' } })
  assert.equal(settingsRead.ok, true, settingsRead.error)
  const settingsRole = settingsRead.data.roles.find(item => item.id === role.id)
  assert.ok(settingsRole)
  for (const [key, value] of Object.entries(role)) assert.equal(settingsRole[key], value, `Settings row ${key}`)

  assert.equal(f.bridge.environment.CHONKYFISH_AGENT_SOCKET.length > 0, true)
  assert.equal(f.workspace.handle({ requestId: 'post-read', type: 'agentRoles', input: { action: 'read' } })
    .data.roles.some(item => item.id === role.id), true)
})

test('FishAgent roles rejects invalid and restricted writes without changing Settings', async t => {
  const f = fixture(t)
  const before = f.workspace.handle({ requestId: 'before', type: 'agentRoles', input: { action: 'read' } })
  const invalid = await run(f.agent, f.bridge, 'roles', { action: 'save', role: {
    id: 'bad role', title: 'Invalid role', providerId: '', model: '', effort: '', whenToUse: '',
  } })
  assert.equal(invalid.code, 1)
  assert.match(JSON.parse(invalid.stderr).error, /分工配置无效/)

  f.bridge.bind({ agentContext: { roleSettingsAllowed: false } }, { items: new Map() })
  const restricted = await run(f.agent, f.bridge, 'roles', { action: 'save', role: {
    id: 'coding', title: 'Restricted update', providerId: '', model: '', effort: '', whenToUse: '',
  } })
  assert.equal(restricted.code, 1)
  assert.match(JSON.parse(restricted.stderr).error, /普通主轮次/)

  const after = f.workspace.handle({ requestId: 'after', type: 'agentRoles', input: { action: 'read' } })
  assert.deepEqual(after.data.roles, before.data.roles)
})
