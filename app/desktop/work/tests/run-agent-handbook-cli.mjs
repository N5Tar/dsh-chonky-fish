import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { openDatabase } from '../database.js'
import { createMemories } from '../memories/index.js'
import { createAgentBridge } from '../agent-bridge.js'
import { backgroundGroup } from '../background.js'
import { recordAgents } from '../agent-threads.js'
import { installHistoryViews } from '../forks.js'
import { buildWorkAgent } from '../tools/build-work-agent.mjs'
import { connectTool } from '../tool-socket.js'

const sourceThreadId = '62bb5983-4aa1-4892-a8ee-788397ea020d'
const turnId = '7e9eaff1-3e8a-4fa3-bcb1-3e22ac320f50'
const projectId = 'handbook-project-a'

async function fixture(t, { memoriesEnabled = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cf-agent-handbook-cli-'))
  const desktop = join(root, 'desktop')
  const bin = join(root, 'bin')
  mkdirSync(desktop, { mode: 0o700 }); mkdirSync(bin)
  const otherRoot = join(root, 'other-project')
  mkdirSync(otherRoot)
  const database = openDatabase(desktop)
  const { db } = database
  const now = new Date().toISOString()
  db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)')
    .run(projectId, 'Handbook project', root, 'handbook-device', 'handbook-inode')
  db.prepare(`INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)`)
    .run('handbook-project-b', 'Other project', otherRoot, 'other-device', 'other-inode')
  db.prepare(`INSERT INTO thread(id,projectId,provider,draft,updatedAt,turnId,memoryMode)
    VALUES(?,?,?,?,?,?,'enabled')`).run(sourceThreadId, projectId, 'codex', '', now, turnId)
  db.prepare(`INSERT INTO turn(id,threadId,inputId,provider,status,error,updatedAt,startedAt,selectedModel,selectedEffort)
    VALUES(?,?,?,'codex','background','',?,?,?,?)`).run(turnId, sourceThreadId, 'handbook-input', now, now, 'gpt-5.4', 'high')
  const saveRole = db.prepare(`INSERT OR REPLACE INTO agentRole(id,title,providerId,model,effort,whenToUse,updatedAt)
    VALUES(?,?,?,?,?,?,?)`)
  saveRole.run('ui', 'UI role', 'agy', 'gemini-2.5-pro', '', 'Own UI changes', now)
  saveRole.run('review', 'Review role', 'codex.lab', 'gpt-5.4', 'high', 'Review changes', now)
  saveRole.run('coding', 'Coding role', 'agy', 'gemini-2.5-pro', '', 'Implement changes', now)
  installHistoryViews(db)

  let available = memoriesEnabled
  const memories = createMemories({ ...database, directory:desktop, textGeneration:{ configured:()=>false },
    enabled:()=>available, agentRoleContext:()=>({ roles:db.prepare('SELECT id,title,whenToUse FROM agentRole').all(), providers:[] }) })
  const agent = buildWorkAgent(bin)
  const children = [], group = backgroundGroup(() => {}), retained = []
  const runner = { background:()=>true, agentEnabled:()=>true, status:()=>undefined,
    registerAgentStop:()=>()=>{} }
  const inspect = id => id === 'agy'
    ? { available:true, enabled:true, overrides:{ [projectId]:true, 'handbook-project-b':true }, model:'gemini-2.5-pro',
      models:[{ id:'gemini-2.5-pro' }] }
    : id === 'codex.lab'
      ? { available:true, enabled:true, overrides:{ [projectId]:true, 'handbook-project-b':true }, model:'gpt-5.4',
        models:[{ id:'gpt-5.4', efforts:['low','medium','high'] }] }
      : { available:false, enabled:false, models:[] }
  const insert = db.prepare('INSERT INTO message(id,threadId,turnId,role,title,text,status) VALUES(?,?,?,?,?,?,?)')
  const record = recordAgents(db, insert, sourceThreadId, turnId)
  const onEvent = event => { record(event, () => {}); group.observe(event, turnId, {}) }
  const bridge = createAgentBridge({ agentPath:agent, db, runner, inspect, providerRoster:()=>[{ id:'agy' },{ id:'codex.lab' }],
    backgroundGroups:()=>[group,...retained], agentRoles:()=>({ roles:[] }), memories, projectId, threadId:sourceThreadId, cwd:root,
    execute(child) {
      children.push(child)
      child.onEvent({ type:'session', sessionId:'native-session-' + children.length })
      child.onEvent({ type:'delta', text:'child output' })
      return new Promise(resolve=>{ child.resolve=resolve })
    },
  })
  const bind = overrides => bridge.bind({ project:{ path:root }, turnId, onEvent, agentContext:{ roleSettingsAllowed:true }, ...overrides }, group)
  bind()
  const call = async (command, payload = {}) => {
    const result = await new Promise((resolve,reject)=>{
      const child = spawn(process.execPath, [agent, command, JSON.stringify(payload)], {
        env:{ ...process.env, CHONKYFISH_AGENT_SOCKET:bridge.environment.CHONKYFISH_AGENT_SOCKET }, stdio:['ignore','pipe','pipe'],
      })
      const stdout=[], stderr=[]
      child.stdout.on('data', chunk=>stdout.push(chunk)); child.stderr.on('data', chunk=>stderr.push(chunk))
      child.once('error', reject)
      child.once('close', code=>resolve({ code, stdout:Buffer.concat(stdout).toString(), stderr:Buffer.concat(stderr).toString() }))
    })
    if (result.code) throw new Error(JSON.parse(result.stderr).error)
    return JSON.parse(result.stdout)
  }
  t.after(async()=>{ await bridge.close(); await memories.close(); database.close(); rmSync(root,{ recursive:true,force:true,maxRetries:4 }) })
  return { db, directory:desktop, database, memories, bridge, children, group, call, bind, setMemoriesEnabled:value=>{ available=value } }
}

test('FishAgent roles remember persists role and project preferences through the real socket and enforces payload and turn scope', async t => {
  const f = await fixture(t)
  const remember = (scope, topic, preference, role = 'ui') => f.call('roles', { action:'remember', roleId:role, scope, topic, preference })
  assert.equal((await remember('role', 'x', 'Common preference.')).remembered, true)
  assert.equal((await remember('role', 'a'.repeat(48), 'Forty-eight character topic.')).remembered, true)
  const topic49 = 'a'.repeat(49)
  await assert.rejects(remember('project', topic49, 'Project preference.'), /角色偏好(?:参数|内容)无效/)
  await remember('project', 'validation', 'Project preference.')
  f.memories.rememberRolePreference({ roleId:'review', topic:'review-format', preference:'Keep review findings concise.' })
  f.memories.rememberRolePreference({ roleId:'ui', projectId:'handbook-project-b', topic:'other-project', preference:'Other project preference.' })
  for (const topic of ['', 'a'.repeat(50), 'A', 'has space', '-start', 'a_b', 'é']) {
    await assert.rejects(remember('role', topic, 'Invalid.'), /角色偏好(?:参数|内容)无效/)
  }
  for (const payload of [
    { action:'remember', roleId:'ui', scope:'role', topic:'forged', preference:'x', projectId:'handbook-project-b' },
    { action:'remember', roleId:'review', scope:'role', topic:'forged', preference:'x', sessionId:sourceThreadId },
    { action:'remember', roleId:'review', scope:'role', topic:'forged', preference:'x', turnId:'fake-turn' },
    { action:'remember', roleId:'ui', scope:'role', topic:'forged', preference:'x', wake:true },
    { action:'remember', roleId:'ui', scope:'role', topic:'forged', preference:'x', subagent:true },
  ]) await assert.rejects(f.call('roles', payload), /角色偏好参数无效/)
  for (const field of ['projectId','roleId','sessionId','threadId','turnId','wake','subagent']) {
    await assert.rejects(f.call('spawn', { role:'ui', prompt:'reject internal field', [field]:'forged' }), /子任务参数无效/)
  }
  await assert.rejects(f.call('roles', { action:'remember', roleId:'missing', scope:'role', topic:'unknown-role', preference:'x' }), /角色已不存在/)
  assert.match(f.memories.readRoleHandbook('ui', projectId), /Common preference/)
  assert.match(f.memories.readRoleHandbook('ui', projectId), /Project preference/)
  assert.doesNotMatch(f.memories.readRoleHandbook('review', projectId), /Common preference|Project preference/)
  assert.doesNotMatch(f.memories.readRoleHandbook('ui', 'handbook-project-b'), /Project preference/)
  assert.match(f.memories.readRoleHandbook('review', projectId), /Keep review findings concise/)
  assert.doesNotMatch(f.memories.readRoleHandbook('ui', projectId), /Other project preference/)

  for (const [blocked, expected] of [
    [{ wake:true }, /仅可在未取消的普通主轮次/],
    [{ subagent:true }, /仅可在未取消的普通主轮次/],
    [{ signal:AbortSignal.abort() }, /当前轮次不可用或已结束/],
    [{ agentContext:{ roleSettingsAllowed:false } }, /仅可在未取消的普通主轮次/],
  ]) {
    f.bind({ agentContext:{ roleSettingsAllowed:true }, ...blocked })
    await assert.rejects(remember('role', 'blocked', 'No write.'), expected)
  }
  f.bind({ agentContext:{ roleSettingsAllowed:true } })
  await assert.rejects(f.call('roles', { action:'remember', roleId:'ui', scope:'project', topic:'project-id', preference:'x', projectId:'handbook-project-b' }), /角色偏好参数无效/)
})

test('a connected A-turn socket cannot apply a delayed request after the bridge binds turn B', async t => {
  const f = await fixture(t)
  const socket = connectTool(f.bridge.environment.CHONKYFISH_AGENT_SOCKET)
  socket.on('error', () => {})
  await once(socket, 'connect')
  f.bind({ turnId:'turn-b', agentContext:{ roleSettingsAllowed:true } })
  const response = new Promise(resolve=>{
    let data=''
    socket.setEncoding('utf8')
    socket.on('data', chunk=>{ data += chunk })
    socket.once('end', ()=>resolve(JSON.parse(data)))
  })
  socket.end(JSON.stringify({ command:'roles', payload:{ action:'remember', roleId:'ui', scope:'role', topic:'late-write', preference:'Must stay in turn A.' } }))
  const result = await response
  assert.match(result.error, /当前轮次不可用或已结束/)
  assert.doesNotMatch(f.memories.readRoleHandbook('ui', projectId), /Must stay in turn A/)
})
test('role handbook changes reach new spawn and send while role identity and native session remain stable', async t => {
  const f = await fixture(t)
  const remember = (roleId, scope, topic, preference) => f.call('roles', { action:'remember', roleId, scope, topic, preference })
  await remember('ui', 'role', 'alpha', 'Alpha initial.')
  await remember('ui', 'role', 'beta', 'Beta preference.')
  await remember('ui', 'role', 'alpha', 'Alpha revised.')
  const first = await f.call('spawn', { role:'ui', provider:'codex.lab', prompt:'Start UI work.' })
  assert.equal(first.provider, 'codex.lab', 'explicit provider overrides the executor while preserving role attribution')
  assert.equal(f.db.prepare('SELECT roleId FROM agentThread WHERE childId=?').get(first.agentId).roleId, 'ui')
  assert.equal(f.children[0].instanceId, 'codex.lab')
  assert.equal(f.children[0].memoryInstructions.includes('Alpha revised.'), true)
  assert.equal(f.children[0].memoryInstructions.includes('Beta preference.'), true)
  assert.equal(f.children[0].memoryInstructions.includes('Alpha initial.'), false)
  f.children[0].resolve({ status:'completed' })
  await new Promise(resolve=>setImmediate(resolve))
  const sent = await f.call('send', { agentId:first.agentId, prompt:'Continue UI work.' })
  assert.equal(sent.agentId, first.agentId)
  assert.equal(f.db.prepare('SELECT roleId FROM agentThread WHERE childId=? ORDER BY rowid DESC LIMIT 1').get(first.agentId).roleId, 'ui')
  assert.equal(f.children[1].sessionId, 'native-session-1')
  assert.equal(f.children[1].instanceId, 'codex.lab')
  assert.equal(f.children[1].model, 'gpt-5.4')
  assert.equal(f.children[1].injectMemory, true)
  assert.match(f.children[1].memoryInstructions, /Alpha revised/)
  f.children[1].resolve({ status:'completed' })
  await new Promise(resolve=>setImmediate(resolve))

  f.db.prepare("UPDATE agentRole SET providerId='agy',model='gemini-2.5-pro' WHERE id='ui'").run()
  const latest = await f.call('spawn', { role:'ui', prompt:'Use the updated role route.' })
  assert.equal(latest.provider, 'agy')
  assert.equal(f.children[2].instanceId, 'agy')
  assert.equal(f.children[2].model, 'gemini-2.5-pro')
  assert.equal(f.db.prepare('SELECT roleId FROM agentThread WHERE childId=?').get(latest.agentId).roleId, 'ui')
  assert.match(f.children[2].memoryInstructions, /Alpha revised/)
  const review = await f.call('spawn', { role:'review', prompt:'Review role uses its own handbook.' })
  assert.equal(review.status, 'running')
  assert.equal(f.children[3].memoryInstructions, undefined)
})

test('missing or disabled memory service does not block ordinary role dispatch', async t => {
  const enabled = await fixture(t)
  const withoutHandbook = await enabled.call('spawn', { role:'review', prompt:'Dispatch without a handbook.' })
  assert.equal(withoutHandbook.status, 'running')
  assert.equal(enabled.children[0].memoryInstructions, undefined)
  const providerOnly = await enabled.call('spawn', { provider:'agy', prompt:'No role means no handbook.' })
  assert.equal(providerOnly.status, 'running')
  assert.equal(enabled.children[1].memoryInstructions, undefined)

  const oldAgentId = 'agt_' + '8'.repeat(32)
  enabled.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
    VALUES('legacy-agent-message',?,?,'agent','Legacy child','', 'completed')`).run(sourceThreadId, turnId)
  enabled.db.prepare(`INSERT INTO agentThread(messageId,nativeTurnId,childId,revision,nativeSessionId,instanceId,model)
    VALUES('legacy-agent-message',NULL,?,1,'legacy-session','agy','gemini-2.5-pro')`).run(oldAgentId)
  const legacy = await enabled.call('send', { agentId:oldAgentId, prompt:'Continue a legacy unroled child.' })
  assert.equal(legacy.agentId, oldAgentId)
  assert.equal(enabled.children[2].memoryInstructions, undefined)

  const f = await fixture(t, { memoriesEnabled:false })
  const spawned = await f.call('spawn', { role:'ui', prompt:'Dispatch without memory.' })
  assert.equal(spawned.status, 'running')
  assert.equal(f.children[0].memoryInstructions, undefined)
  f.children[0].resolve({ status:'completed' })
  await new Promise(resolve=>setImmediate(resolve))
})

test('role deletion cleanup stays deleted after memory service rebuild', async t => {
  const f = await fixture(t)
  f.memories.rememberRolePreference({ roleId:'ui', topic:'cleanup-proof', preference:'Remove me with the role.' })
  assert.match(f.memories.readRoleHandbook('ui', projectId), /Remove me with the role/)
  f.setMemoriesEnabled(false)
  assert.equal(f.memories.removeRoleHandbook('ui'), true)
  f.db.prepare("DELETE FROM agentRole WHERE id='ui'").run()
  await f.memories.close()
  f.db.prepare(`INSERT INTO agentRole(id,title,providerId,model,effort,whenToUse,updatedAt)
    VALUES('ui','Recreated UI role','agy','gemini-2.5-pro','','Own UI changes',?)`).run(new Date().toISOString())
  const rebuilt = createMemories({ ...f.database, directory:f.directory,
    textGeneration:{ configured:()=>false }, enabled:()=>true,
    agentRoleContext:()=>({ roles:f.db.prepare('SELECT id,title,whenToUse FROM agentRole').all(), providers:[] }) })
  assert.equal(rebuilt.readRoleHandbook('ui', projectId), '')
  await rebuilt.close()
})
