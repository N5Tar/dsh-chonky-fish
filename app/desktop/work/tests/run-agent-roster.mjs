import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { backgroundGroup } from '../background.js'
import { openDatabase } from '../database.js'
import { createAgentBridge } from '../agent-bridge.js'
import { buildWorkAgent } from '../tools/build-work-agent.mjs'

function run(agent, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [agent, ...args], {
      env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout = [], stderr = []
    child.stdout.on('data', chunk => stdout.push(chunk))
    child.stderr.on('data', chunk => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', code => resolve({ code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }))
  })
}

test('team roster stays byte-stable across runtime changes and only follows authorization or member edits', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cf-agent-roster-'))
  const desktop = join(root, 'desktop'), bin = join(root, 'bin')
  mkdirSync(desktop); mkdirSync(bin)
  const database = openDatabase(desktop), { db } = database
  const agent = buildWorkAgent(bin)
  const now = new Date().toISOString()
  db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)').run('roster-project', 'Roster', root, 'd', 'i')
  db.prepare(`INSERT INTO thread(id,projectId,provider,draft,updatedAt,turnId) VALUES('thread','roster-project','codex','',?,'turn')`).run(now)
  db.prepare(`INSERT INTO turn(id,threadId,inputId,provider,status,error,updatedAt,startedAt) VALUES('turn','thread','input','codex','background','',?,?)`).run(now, now)
  const roles = [
    ['zeta', '检索员', '批量读文件与整理资料', 'agy', 'gemini-2.5-pro', 'high'],
    ['coding', '实现者', '实现代码并修复测试', 'codex.lab', 'gpt-5.4', 'high'],
    ['review', '审查员', '只读审查变更并报告证据', 'codex.lab', 'gpt-5.4', ''],
  ]
  const saveRole = ([id, title, whenToUse, providerId, model, effort]) => db.prepare(`
    INSERT OR REPLACE INTO agentRole(id,title,providerId,model,effort,whenToUse,updatedAt) VALUES(?,?,?,?,?,?,?)
  `).run(id, title, providerId, model, effort, whenToUse, now)
  roles.forEach(saveRole)

  const state = {
    background: true,
    enabledDrivers: new Set(['agy', 'codex']),
    authorized: new Set(['agy', 'codex.lab']),
    available: new Set(['agy', 'codex.lab']),
    quota: { agy: [74, 83], 'codex.lab': [32, 61] },
  }
  const info = {
    agy: { model: 'gemini-2.5-pro', models: [{ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }] },
    'codex.lab': { model: 'gpt-5.4', models: [{ id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['low', 'medium', 'high'] }] },
  }
  const group = backgroundGroup(() => {})
  const bridge = createAgentBridge({
    agentPath: agent, db,
    runner: {
      background: () => state.background,
      agentEnabled: driver => state.enabledDrivers.has(driver),
      status: id => ({ quota: state.quota[id] }),
      registerAgentStop: () => () => {},
    },
    inspect: id => ({ ...info[id], available: state.available.has(id), enabled: state.authorized.has(id),
      overrides: { 'roster-project': state.authorized.has(id) } }),
    providerRoster: () => [{ id: 'agy' }, { id: 'codex.lab' }],
    backgroundGroups: () => [group], projectId: 'roster-project', threadId: 'thread', cwd: root,
    execute: async () => ({ status: 'completed' }),
  })
  bridge.bind({ project: { path: root }, turnId: 'turn', onEvent() {} }, group)
  t.after(async () => { await bridge.close(); database.close(); rmSync(root, { recursive: true, force: true }) })

  const intro = bridge.instructions('codex', 'gpt-5.4')
  assert.ok(intro.indexOf('coding') < intro.indexOf('review') && intro.indexOf('review') < intro.indexOf('zeta'), 'role IDs use stable lexical order')
  assert.match(intro, /coding · 实现者 · 实现代码并修复测试/)
  assert.match(intro, /review · 审查员 · 只读审查变更并报告证据/)
  assert.match(intro, /zeta · 检索员 · 批量读文件与整理资料/)
  assert.doesNotMatch(intro, /gpt-5\.4|gemini-2\.5-pro|high|used \d+%|Current host CLI/)

  const stable = () => assert.equal(bridge.instructions('agy', 'gemini-2.5-pro'), intro)
  state.quota.agy = [99, 100]
  stable()
  state.available.delete('agy')
  stable()
  state.available.add('agy')
  db.prepare("UPDATE agentRole SET providerId='agy',model='gemini-2.5-pro',effort='low' WHERE id='coding'").run()
  stable()
  db.prepare("UPDATE agentRole SET updatedAt=? WHERE id='review'").run(new Date(Date.now() + 1000).toISOString())
  stable()

  db.prepare("UPDATE agentRole SET providerId='' WHERE id='zeta'").run()
  const unbound = bridge.instructions('codex', 'gpt-5.4')
  assert.notEqual(unbound, intro)
  assert.doesNotMatch(unbound, /zeta ·/)
  db.prepare("UPDATE agentRole SET providerId='agy' WHERE id='zeta'").run()
  assert.equal(bridge.instructions('codex', 'gpt-5.4'), intro, 'restoring the same authorized roster restores identical bytes')

  db.prepare("UPDATE agentRole SET title='审阅者' WHERE id='review'").run()
  const renamed = bridge.instructions('codex', 'gpt-5.4')
  assert.notEqual(renamed, intro)
  assert.match(renamed, /review · 审阅者 · 只读审查变更并报告证据/)
  db.prepare("UPDATE agentRole SET title='审查员' WHERE id='review'").run()
  assert.equal(bridge.instructions('codex', 'gpt-5.4'), intro)

  state.authorized.delete('agy')
  const revoked = bridge.instructions('codex', 'gpt-5.4')
  assert.doesNotMatch(revoked, /zeta ·|coding ·/)
  state.authorized.add('agy')
  assert.equal(bridge.instructions('codex', 'gpt-5.4'), intro, 'restoring project authorization restores the same roster bytes')

  state.background = false
  assert.equal(bridge.instructions('codex', 'gpt-5.4'), '', 'disabled plugin injects no roster block')
  state.background = true
  state.enabledDrivers.delete('agy')
  const driverDenied = bridge.instructions('codex', 'gpt-5.4')
  assert.doesNotMatch(driverDenied, /zeta ·|coding ·/)

  const models = await run(agent, ['models'], { CHONKYFISH_AGENT_SOCKET: bridge.environment.CHONKYFISH_AGENT_SOCKET })
  assert.equal(models.code, 0, models.stderr)
  const payload = JSON.parse(models.stdout)
  assert.deepEqual(payload.providers.map(item => item.id), ['codex.lab'], 'models reports currently available driver plugins')
  assert.deepEqual(payload.providers[0].models, [{ id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['low', 'medium', 'high'] }])
  assert.equal(payload.providers[0].usedPercent, 61, 'models keeps live quota outside the cached roster')

  state.enabledDrivers.add('agy')
  state.available.delete('agy')
  const fallback = await run(agent, ['spawn', JSON.stringify({ role: 'zeta', prompt: 'fallback hint' })], {
    CHONKYFISH_AGENT_SOCKET: bridge.environment.CHONKYFISH_AGENT_SOCKET,
  })
  assert.equal(fallback.code, 1)
  assert.match(JSON.parse(fallback.stderr).error, /可用提供方：agy, codex\.lab/)
})
