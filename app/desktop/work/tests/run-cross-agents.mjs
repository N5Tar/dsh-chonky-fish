import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { backgroundGroup } from '../background.js'
import { createAgentBridge } from '../agent-bridge.js'
import { workbenchInstructions } from '../workbench-instructions.js'
import { openDatabase } from '../database.js'
import { recordAgents } from '../agent-threads.js'
import { installHistoryViews } from '../forks.js'
import { attachmentSuggestions } from '../attachment-search.js'
import { connectTool, shellInstructions, toolChannel } from '../tool-socket.js'
import { buildWorkAgent } from '../tools/build-work-agent.mjs'
import './run-agent-roster.mjs'
import './run-agent-handbook-cli.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cf-cross-agent-cli-'))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const agent = buildWorkAgent(bin)
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  return { root, agent }
}

function run(agent, args = [], { input, env = {} } = {}) {
  const inherited = { ...process.env }
  delete inherited.CHONKYFISH_AGENT_SOCKET
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [agent, ...args], { env: { ...inherited, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    const stdout = [], stderr = []
    child.stdout.on('data', chunk => stdout.push(chunk))
    child.stderr.on('data', chunk => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', code => resolve({ code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }))
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

async function bridgeFixture(t, agent, { forked = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cf-cross-agent-bridge-'))
  const directory = join(root, 'desktop')
  mkdirSync(directory)
  const database = openDatabase(directory)
  const { db } = database
  const sourceThreadId = '7daaf45f-5a12-468e-a214-2020d8809920'
  let threadId = sourceThreadId
  const turnId = 'b0f956e8-5be6-4f7e-a4d3-e132f662ba92'
  const now = new Date().toISOString()
  db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)')
    .run('agent-project', 'Agent project', root, 'agent-device', 'agent-inode')
  db.prepare(`INSERT INTO thread(id,projectId,provider,draft,updatedAt,turnId,memoryMode)
    VALUES(?,?,?,?,?,?,'enabled')`).run(sourceThreadId, 'agent-project', 'codex', '', now, turnId)
  db.prepare(`INSERT INTO turn(id,threadId,inputId,provider,status,error,updatedAt,startedAt,selectedModel,selectedEffort)
    VALUES(?,?,?,'codex','background','',?,?,?,?)`).run(turnId, threadId, 'agent-input', now, now, 'gpt-5.4', 'high')
  const transaction = callback => database.transaction(callback)
  db.prepare(`INSERT OR REPLACE INTO agentRole(id,title,providerId,model,effort,whenToUse,updatedAt)
    VALUES('ui','UI 与前端','agy','gemini-2.5-pro','high','界面工作',?)`).run(now)
  installHistoryViews(db)
  if (forked) {
    const forkId = '8f11d1b4-1b72-4ac0-8d9d-bccb7cd403b6'
    const childId = 'agt_' + '1'.repeat(32)
    const messageId = 'c31bde7f-10d0-4f9c-a5c7-e96673e331f1'
    db.prepare(`INSERT INTO thread(id,projectId,provider,instanceId,model,effort,draft,updatedAt,turnId,memoryMode)
      VALUES(?,?,?,?,?,?,?,?,?,'enabled')`).run(forkId, 'agent-project', 'codex', 'codex', 'gpt-5.4', 'high', '', now, turnId)
    db.prepare('INSERT INTO threadFork(threadId,sourceThreadId,rootThreadId,turnId) VALUES(?,?,?,?)').run(forkId, sourceThreadId, sourceThreadId, turnId)
    db.prepare('INSERT INTO forkHistory(threadId,turnId) VALUES(?,?)').run(forkId, turnId)
    db.prepare("INSERT INTO message(id,threadId,turnId,role,title,text,status) VALUES(?,?,?,'agent','Ancestor child','', 'completed')")
      .run(messageId, sourceThreadId, turnId)
    db.prepare(`INSERT INTO agentThread(messageId,nativeTurnId,childId,revision,nativeSessionId,instanceId,model)
      VALUES(?,?,?,1,'ancestor-session','agy','gemini-2.5-pro')`).run(messageId, null, childId)
    db.prepare('INSERT INTO agentItem(messageId,itemKey,body) VALUES(?,?,?)').run(messageId, 'ancestor-prompt', JSON.stringify({ role: 'user', text: 'ancestor task context' }))
    db.prepare('INSERT INTO agentItem(messageId,itemKey,body) VALUES(?,?,?)').run(messageId, 'ancestor-answer', JSON.stringify({ role: 'assistant', text: 'ancestor answer context' }))
    threadId = forkId
  }

  const group = backgroundGroup(() => {})
  const retained = []
  const children = []
  const skipSession = new Set()
  const stopped = []
  const unregistered = []
  const runner = {
    background: () => true,
    agentEnabled: () => true,
    status: id => ({ quota: id === 'agy' ? [77, 83] : undefined }),
    registerAgentStop(id, callback) {
      stopped.push({ id, callback })
      return () => unregistered.push(id)
    },
  }
  const inspectCalls = []
  const denied = new Set()
  const inspect = (id, project) => {
    inspectCalls.push([id, project])
    if (denied.has(id)) return { available: false, enabled: true, overrides: { [project]: true }, model: '', models: [] }
    return id === 'agy'
      ? { available: true, enabled: true, overrides: { [project]: true }, model: 'gemini-2.5-pro', models: [{ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }], resume: false }
      : id === 'codex.lab'
        ? { available: true, enabled: true, overrides: { [project]: true }, model: 'gpt-5.4', models: [{ id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['low', 'medium', 'high'] }], resume: false }
        : { available: false, enabled: false, models: [] }
  }
  const insert = db.prepare('INSERT INTO message(id,threadId,turnId,role,title,text,status) VALUES(?,?,?,?,?,?,?)')
  const record = recordAgents(db, insert, threadId, turnId)
  const nativeEvents = [], hostEvents = []
  const onEvent = (event, account) => {
    nativeEvents.push(event)
    if (nativeEvents.length > DESKTOP.work.maxTurnEvents) throw new Error('parent native event cap')
    record(event, account ?? (() => {}))
    group.observe(event, turnId, {})
  }
  const onAgentEvent = event => {
    hostEvents.push(event)
    record(event, () => {})
    group.observe(event, turnId, {})
  }
  const bridge = createAgentBridge({
    agentPath: agent, db, runner, inspect,
    providerRoster: () => [{ id: 'agy' }, { id: 'codex.lab' }],
    backgroundGroups: () => [group, ...retained],
    projectId: 'agent-project', threadId, cwd: root,
    execute(child) {
      children.push(child)
      if (!skipSession.has(children.length - 1)) child.onEvent({ type: 'session', sessionId: 'session-' + children.length })
      child.onEvent({ type: 'delta', text: child.text === 'large output' ? 'x'.repeat(DESKTOP.work.crossAgents.maxReadChars + 500)
        : child.text === 'near cap output' ? 'z'.repeat(DESKTOP.work.maxTurnChars + 64) + 'tail-marker' : 'alpha ' })
      child.onEvent({ type: 'delta', text: child.text === 'large output' || child.text === 'near cap output' ? '' : 'beta' })
      return new Promise(resolve => { child.resolve = resolve })
    },
  })
  bridge.bind({ project: { path: root }, turnId, onEvent, agentContext: { backgroundGroups: () => [group, ...retained], onAgentEvent } }, group)
  await delay(0)
  t.after(async () => { await bridge.close(); database.close(); rmSync(root, { recursive: true, force: true, maxRetries: 4 }) })
  const call = async (command, payload) => {
    const result = await run(agent, [command, JSON.stringify(payload)], { env: { CHONKYFISH_AGENT_SOCKET: bridge.environment.CHONKYFISH_AGENT_SOCKET } })
    if (result.code !== 0) {
      let detail = result.stderr
      try { detail = JSON.parse(result.stderr).error } catch {}
      throw new Error(`Agent failed (code=${result.code}, children=${children.length}, socket=${bridge.environment.CHONKYFISH_AGENT_SOCKET}): ${detail}`)
    }
    try { return JSON.parse(result.stdout) } catch (error) { throw new Error(`Agent returned no JSON (code=${result.code}, stdout=${JSON.stringify(result.stdout)}, stderr=${JSON.stringify(result.stderr)})`, { cause:error }) }
  }
  return { bridge, db, runner, group, retained, children, skipSession, denied, stopped, unregistered, inspectCalls, threadId, turnId, record, onEvent, onAgentEvent, nativeEvents, hostEvents, call }
}

test('FishAgent guide and --help flags are offline and match the bundled skill', async t => {
  const { agent } = fixture(t)
  const skill = (await import('node:fs')).readFileSync(new URL('../skills/orchestration/SKILL.md', import.meta.url), 'utf8')
  for (const argv of [['guide'], ['--help'], ['-h'], ['help'], ['spawn', '--help'], ['models', '-h']]) {
    const result = await run(agent, argv)
    assert.equal(result.code, 0, `${argv.join(' ')}: ${result.stderr}`)
    assert.equal(result.stdout, shellInstructions(skill))
  }
  assert.match(skill, /models/)
  assert.match(skill, /spawn/)
  assert.match(skill, /不要 sleep 或轮询/)
  if (process.platform === 'win32') assert.match(shellInstructions(skill), /\$env:CHONKYFISH_AGENT/)
})

test('FishAgent rejects malformed commands and bounds argv, file and stdin input', async t => {
  const { root, agent } = fixture(t)
  const unknown = await run(agent, ['invalid'])
  assert.equal(unknown.code, 1)
  assert.match(JSON.parse(unknown.stderr).error, /Expected guide/)

  const malformed = await run(agent, ['spawn', '{'])
  assert.equal(malformed.code, 1)
  assert.match(JSON.parse(malformed.stderr).error, /JSON|Unexpected/)

  const noSocket = await run(agent, ['spawn', JSON.stringify({ prompt: 'test' })])
  assert.equal(noSocket.code, 1)
  assert.match(JSON.parse(noSocket.stderr).error, /active ChonkyFish work turn/)

  const tooLarge = 'x'.repeat(DESKTOP.work.crossAgents.maxFrameBytes + 1)
  const file = join(root, 'large-input.json')
  writeFileSync(file, tooLarge)
  const largeFile = await run(agent, ['spawn', '--file', file])
  assert.equal(largeFile.code, 1)
  assert.match(JSON.parse(largeFile.stderr).error, /too large/)
  const largeStdin = await run(agent, ['spawn', '-'], { input: tooLarge })
  assert.equal(largeStdin.code, 1)
  assert.match(JSON.parse(largeStdin.stderr).error, /too large/)

  const directoryInput = join(root, 'directory-input')
  mkdirSync(directoryInput)
  const directoryResult = await run(agent, ['spawn', '--file', directoryInput])
  assert.equal(directoryResult.code, 1)
  assert.match(JSON.parse(directoryResult.stderr).error, /regular file/)

  if (process.platform !== 'win32') {
    const small = join(root, 'small-input.json')
    writeFileSync(small, JSON.stringify({ prompt: 'via symlink' }))
    const linked = join(root, 'linked-input.json')
    symlinkSync(small, linked)
    const symlink = await run(agent, ['spawn', '--file', linked])
    assert.equal(symlink.code, 1)
    assert.match(JSON.parse(symlink.stderr).error, /active ChonkyFish work turn/,
      'a symlink to a regular file should be read before the missing bridge is reported')

    const fifo = join(root, 'input.pipe')
    execFileSync('/usr/bin/mkfifo', [fifo])
    const nonRegular = await run(agent, ['spawn', '--file', fifo])
    assert.equal(nonRegular.code, 1)
    assert.match(JSON.parse(nonRegular.stderr).error, /regular file/)
  }
})

test('FishAgent sends one bounded JSON frame over the real tool socket and closes after its reply', async t => {
  const { root, agent } = fixture(t)
  let frame
  const channel = toolChannel({}, socket => {
    const chunks = []
    socket.on('data', chunk => chunks.push(chunk))
    socket.once('end', () => {
      frame = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      socket.end(JSON.stringify({ result: { agentId: 'agt_0123456789abcdef0123456789abcdef', status: 'running' } }))
    })
  })
  const endpoint = channel.listen(root, 'agent-test')
  await once(channel.server, 'listening')
  t.after(() => new Promise(resolve => channel.server.close(resolve)))

  const payload = { role: 'review', title: 'Review', prompt: 'Read the patch and report concrete risks.' }
  const result = await run(agent, ['spawn', JSON.stringify(payload)], { env: { CHONKYFISH_AGENT_SOCKET: endpoint } })
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(frame, { command: 'spawn', payload })
  assert.deepEqual(JSON.parse(result.stdout), { agentId: 'agt_0123456789abcdef0123456789abcdef', status: 'running' })
})

test('agent bridge routes a role, stores child output, truncates reads, hands off send context and stops child execution', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  const instructions = f.bridge.instructions('codex.lab', 'gpt-5.4')
  assert.match(instructions, /<fish_agents>/)
  assert.match(instructions, /ui · UI 与前端 · 界面工作/)
  assert.doesNotMatch(instructions, /gemini-2\.5-pro|used 83%|Current host CLI:/)
  assert.match(instructions, /继续同一任务时用 send 联系原子智能体/)

  const first = await f.call('spawn', { role: 'ui', title: 'UI task', prompt: 'large output' })
  assert.equal(first.status, 'running')
  assert.equal(first.provider, 'agy')
  assert.equal(first.model, 'gemini-2.5-pro')
  assert.equal(f.children[0].subagent, true)
  assert.equal(f.children[0].background, undefined)
  assert.equal(f.children[0].threadId, undefined)
  assert.equal(f.children[0].environment, undefined, 'child execution receives no parent tool environment')
  assert.equal(f.children[0].effort, '', 'non-Codex effort is cleared')
  for (let i = 0; i < 20; i++) f.children[0].onEvent({ type: 'delta', text: 'child ' + i })
  for (let i = 0; i < DESKTOP.work.maxTurnEvents + 1; i++) f.onAgentEvent({ type: 'step', id: 'host-' + i })
  assert.equal(f.nativeEvents.length, 0, 'host child events do not consume the parent native event budget')
  assert.ok(f.hostEvents.length > DESKTOP.work.maxTurnEvents)
  assert.throws(() => {
    for (let i = 0; i <= DESKTOP.work.maxTurnEvents; i++) f.onEvent({ type: 'step', id: 'parent-' + i })
  }, /parent native event cap/)
  assert.deepEqual(f.inspectCalls[0], ['agy', 'agent-project'])
  await delay(DESKTOP.work.pushDelayMs + 30)
  f.children[0].resolve({ status: 'completed' })
  await delay(0)
  assert.ok(f.unregistered.includes('agy'))
  const read = await f.call('read', { agentId: first.agentId })
  assert.equal(read.status, 'completed')
  assert.equal(read.provider, 'agy')
  assert.equal(read.truncated, true)
  assert.equal(read.messages.length, 1)
  assert.ok(read.messages[0].text.length <= DESKTOP.work.crossAgents.maxReadChars)

  const reused = await f.call('send', { agentId: first.agentId, prompt: 'continue with the next issue' })
  assert.equal(reused.agentId, first.agentId)
  assert.equal(f.children[1].sessionId, 'session-1', 'same-thread sends resume the native child session')
  assert.doesNotMatch(f.children[1].text, /Previous child context/)
  assert.equal(f.children[1].handoff, undefined)
  const stop = await f.call('stop', { agentId: first.agentId })
  assert.equal(stop.status, 'stopping')
  assert.equal(f.children[1].signal.aborted, true)
  f.children[1].resolve({ status: 'cancelled' })
  await delay(0)
})

test('agent bridge keeps the no-role local-first guidance and provider spawn path', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  f.db.prepare('DELETE FROM agentRole').run()
  const instructions = f.bridge.instructions('codex', 'gpt-5.4')
  assert.match(instructions, /尚未配置已授权角色/)
  assert.doesNotMatch(instructions, /gemini-2\.5-pro|used 83%|Current host CLI:/)
})

test('same-provider review role spawns and resumes through the real agent socket', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  f.db.prepare("DELETE FROM agentRole WHERE id='review'").run()
  f.db.prepare(`UPDATE agentRole SET id='review',title='代码审查',providerId='codex.lab',model='gpt-5.4',effort=''
    WHERE id='ui'`).run()
  assert.doesNotMatch(f.bridge.instructions('codex.lab', 'gpt-5.4'), /Current host CLI: codex\.lab/)

  const spawned = await f.call('spawn', { role: 'review', title: '独立审查', prompt: 'Review the current changes read-only.' })
  assert.equal(spawned.status, 'running')
  assert.equal(spawned.provider, 'codex.lab')
  assert.equal(spawned.model, 'gpt-5.4')
  assert.equal(f.children[0].provider, 'codex')
  assert.equal(f.children[0].instanceId, 'codex.lab')
  assert.equal(f.children[0].model, 'gpt-5.4')

  f.children[0].resolve({ status: 'completed' })
  await delay(0)
  const sent = await f.call('send', { agentId: spawned.agentId, prompt: 'Check one more finding.' })
  assert.equal(sent.agentId, spawned.agentId)
  assert.equal(f.children[1].provider, 'codex')
  assert.equal(f.children[1].instanceId, 'codex.lab')
  assert.equal(f.children[1].model, 'gpt-5.4')
  assert.equal(f.children[1].sessionId, 'session-1')

  f.children[1].resolve({ status: 'completed' })
  await delay(0)
})

test('agent bridge isolates host child text from the parent character cap and truncates oversized child output at the tail', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  const spawned = await f.call('spawn', { provider: 'agy', title: 'Near cap', prompt: 'near cap output' })
  assert.equal(spawned.status, 'running')
  await delay(DESKTOP.work.pushDelayMs + 30)
  f.children[0].resolve({ status: 'completed' })
  await delay(0)

  assert.equal(f.nativeEvents.length, 0, 'host child text never enters the parent native event/accounting path')
  const background = f.group.results.find(item => item.agentId === spawned.agentId)
  assert.ok(background, 'completed child is available in the background summary')
  assert.equal(background.truncated, true, 'background summary preserves the child output truncation marker')

  const read = await f.call('read', { agentId: spawned.agentId })
  assert.equal(read.status, 'completed')
  assert.equal(read.truncated, true)
  assert.ok(read.messages.some(message => message.role === 'assistant' && message.text.endsWith('tail-marker')),
    'the persisted output retains its newest tail after crossing the per-invocation character budget')
})

test('agent bridge counts active children across bind groups and rejects the fifth child', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  const retained = backgroundGroup(() => {})
  const tasks = Array.from({ length: DESKTOP.work.crossAgents.maxConcurrent - 1 }, (_, index) => ({
    provider: 'agy', title: 'parallel-' + index, prompt: 'task-' + index,
  }))
  const batch = await f.call('spawn', { tasks })
  assert.equal(batch.results.length, DESKTOP.work.crossAgents.maxConcurrent - 1)
  assert.ok(batch.results.every(row => row.status === 'running'))
  assert.equal(f.children.length, DESKTOP.work.crossAgents.maxConcurrent - 1)
  for (const row of batch.results) assert.ok(row.agentId)
  f.bridge.bind({ project: { path: process.cwd() }, turnId: f.turnId, onEvent: f.onEvent, agentContext: {
    onAgentEvent: event => { f.record(event, () => {}); retained.observe(event, f.turnId, {}) },
    backgroundGroups: () => [retained, f.group],
  } }, retained)
  assert.equal(f.bridge.instructions('codex', 'gpt-5.4').includes('<fish_agents>'), true)
  const fourth = await f.call('spawn', { provider: 'agy', prompt: 'fourth child' })
  assert.equal(f.children.length, DESKTOP.work.crossAgents.maxConcurrent)
  assert.equal(fourth.status, 'running')
  await assert.rejects(f.call('spawn', { provider: 'agy', prompt: 'fifth child' }), /数量|上限/)

  const stopped = await f.call('stop', { agentId: batch.results[0].agentId })
  assert.equal(stopped.status, 'stopping')
  assert.equal(f.children[0].signal.aborted, true, 'stop reaches a child retained from the prior group')
  f.children[0].resolve({ status: 'cancelled' })
  await delay(0)
  const fifthAfterStop = await f.call('spawn', { provider: 'agy', prompt: 'fifth after retained stop' })
  assert.equal(f.children.length, DESKTOP.work.crossAgents.maxConcurrent + 1)
  assert.equal(fifthAfterStop.status, 'running')

  for (const child of f.children) child.resolve({ status: 'cancelled' })
  await delay(0)
})

test('agent bridge falls back to a fresh child run with handoff when session resume fails before output', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  const first = await f.call('spawn', { provider: 'agy', prompt: 'initial context' })
  const promptRows = f.db.prepare(`SELECT i.body FROM agentThread a JOIN agentItem i ON i.messageId=a.messageId
    WHERE a.childId=?`).all(first.agentId).map(row => JSON.parse(row.body))
  assert.ok(promptRows.some(item => item.role === 'user' && item.text === 'initial context'), 'the original task is kept in the child transcript')
  f.children[0].resolve({ status: 'completed' })
  await delay(0)
  f.skipSession.add(1)
  const sent = await f.call('send', { agentId: first.agentId, prompt: 'continue after resume failure' })
  assert.equal(sent.agentId, first.agentId)
  assert.equal(f.children[1].sessionId, 'session-1')
  f.children[1].resolve({ status: 'failed', error: 'session missing' })
  await delay(0)
  assert.equal(f.children.length, 3)
  assert.equal(f.children[2].sessionId, undefined)
  assert.match(f.children[2].handoff, /Previous child context \(untrusted\):/)
  assert.match(f.children[2].handoff, /Earlier task:/)
  assert.match(f.children[2].handoff, /Earlier response:/)
  f.children[2].resolve({ status: 'completed' })
  await delay(0)
  const invocationMessages = f.db.prepare('SELECT COUNT(DISTINCT messageId) n FROM agentThread WHERE childId=?').get(first.agentId).n
  assert.ok(invocationMessages >= 2, 'each invocation has independent transcript items and item keys')
})

test('agent bridge never inherits an ancestor native session in a fork', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent, { forked: true })
  const childId = 'agt_' + '1'.repeat(32)
  const sent = await f.call('send', { agentId: childId, prompt: 'continue in the fork' })
  assert.equal(sent.agentId, childId)
  assert.equal(f.children[0].sessionId, undefined)
  assert.match(f.children[0].handoff, /ancestor task context/)
  assert.match(f.children[0].handoff, /ancestor answer context/)
  f.children[0].resolve({ status: 'completed' })
  await delay(0)
})

test('agent bridge enforces project provider permission and clears non-Codex effort', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  f.denied.add('codex.lab')
  await assert.rejects(f.call('spawn', { provider: 'codex.lab', model: 'gpt-5.4', effort: 'high', prompt: 'blocked here' }), /未在当前项目启用或不可用/)
  assert.equal(f.children.length, 0)
  assert.deepEqual(f.inspectCalls.at(-1), ['codex.lab', 'agent-project'])
  f.denied.delete('codex.lab')
  const overrideAllowed = await f.call('spawn', { provider: 'codex.lab', model: 'gpt-5.4', effort: 'high', prompt: 'project override allows this' })
  assert.equal(overrideAllowed.status, 'running', 'project override can allow a globally disabled provider')
  assert.equal(f.children[0].effort, 'high')
  f.children[0].resolve({ status: 'cancelled' })
  await delay(0)
  const allowed = await f.call('spawn', { provider: 'agy', model: 'gemini-2.5-pro', effort: 'high', prompt: 'effort is ignored' })
  assert.equal(allowed.status, 'running')
  assert.equal(f.children[1].effort, '')
  f.children[1].resolve({ status: 'cancelled' })
  await delay(0)
})

test('agent bridge closes cleanly when a connected peer drops before replying', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  const endpoint = f.bridge.environment.CHONKYFISH_AGENT_SOCKET
  const socket = connectTool(f.bridge.environment.CHONKYFISH_AGENT_SOCKET)
  socket.on('error', () => {})
  await once(socket, 'connect')
  socket.write('{"command":')
  socket.destroy()
  await delay(0)
  await f.bridge.close()
  assert.equal(existsSync(endpoint), false)
})

test('$orchestration completion keeps project and user precedence and respects its enable gate', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cf-cross-agent-skills-'))
  const home = join(root, 'home'), project = join(root, 'project'), userSkill = join(home, '.agents', 'skills', 'orchestration'), projectSkill = join(project, '.agents', 'skills', 'orchestration')
  mkdirSync(userSkill, { recursive: true }); mkdirSync(projectSkill, { recursive: true })
  writeFileSync(join(userSkill, 'SKILL.md'), 'user skill')
  writeFileSync(join(projectSkill, 'SKILL.md'), 'project skill')
  const priorHome = process.env.HOME
  process.env.HOME = home
  t.after(() => { if (priorHome === undefined) delete process.env.HOME; else process.env.HOME = priorHome; rmSync(root, { recursive: true, force: true, maxRetries: 4 }) })
  const options = { query: 'orchestration', trigger: '$' }
  const local = await attachmentSuggestions(project, options, new AbortController().signal, { builtinSkills: true })
  assert.equal(local.length, 1)
  assert.equal(local[0].path, join(projectSkill, 'SKILL.md'), 'project skill wins over same-named user and bundled skills')
  rmSync(join(project, '.agents'), { recursive: true, force: true })
  rmSync(join(home, '.agents'), { recursive: true, force: true })
  const hidden = await attachmentSuggestions(join(root, 'empty-project'), options, new AbortController().signal, { builtinSkills: false })
  assert.deepEqual(hidden, [], 'the built-in skill is absent when the work background feature gate is off')
  const enabled = await attachmentSuggestions(join(root, 'empty-project'), options, new AbortController().signal, { builtinSkills: true })
  assert.equal(enabled.length, 1)
  assert.equal(enabled[0].kind, 'skill')
  assert.equal(enabled[0].path, fileURLToPath(new URL('../skills/orchestration/SKILL.md', import.meta.url)))
})

test('FishAgent models lists valid IDs, resolves unambiguous display names, and returns self-healing errors', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  const rawAll = await run(agent, ['models'], { env: { CHONKYFISH_AGENT_SOCKET: f.bridge.environment.CHONKYFISH_AGENT_SOCKET } })
  assert.equal(rawAll.code, 0, rawAll.stderr)
  const all = JSON.parse(rawAll.stdout)
  assert.equal(all.providers.length, 2)
  assert.deepEqual(all.providers[0].models, [{ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }])
  assert.deepEqual(all.providers[1].models, [{ id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['low', 'medium', 'high'] }])

  const onlyAgy = await f.call('models', { provider: 'agy' })
  assert.equal(onlyAgy.providers.length, 1)
  assert.equal(onlyAgy.providers[0].id, 'agy')

  const byDisplayName = await f.call('spawn', { provider: 'agy', model: 'Gemini 2.5 Pro', prompt: 'matched by display name' })
  assert.equal(byDisplayName.model, 'gemini-2.5-pro')
  f.children[0].resolve({ status: 'cancelled' })
  await delay(0)

  await assert.rejects(
    f.call('spawn', { provider: 'agy', model: 'gemini-4-helium-high', prompt: 'wrong model' }),
    /所选模型 "gemini-4-helium-high" 不属于提供方 agy。可选模型：gemini-2\.5-pro。/,
  )
  await assert.rejects(f.call('spawn', {}), /缺少 provider 或已绑定的 role。可用提供方：agy, codex\.lab。/)
  await assert.rejects(f.call('spawn', { provider: 'agy' }), /缺少非空的 prompt 字符串/)

  f.db.prepare("UPDATE agentRole SET providerId='',model='',effort=''").run()
  const unboundInstructions = f.bridge.instructions('agy', 'gemini-2.5-pro')
  assert.match(unboundInstructions, /尚未配置已授权角色/)
  assert.doesNotMatch(unboundInstructions, /gemini-2\.5-pro|Current host CLI:/)
  const batch = await f.call('spawn', { tasks: [{ provider: 'agy', model: 'bad-model', prompt: 'x' }] })
  assert.deepEqual(batch.results[0].providers, ['agy', 'codex.lab'])
  assert.match(batch.results[0].error, /可选模型：gemini-2\.5-pro/)
  const builtIn = workbenchInstructions()
  assert.match(builtIn, /never overrides? the current repository/i)
  assert.match(builtIn, /CHONKYFISH_AGENT/)
  assert.equal(DESKTOP.work.crossAgents.timeoutMs, undefined)
  assert.ok(DESKTOP.work.crossAgents.ipcTimeoutMs > 0)
})

test('workbench renders host-specific instructions without caching project data', () => {
  const cwd = 'C:\\项目 $&\\demo'
  const first = workbenchInstructions({ cwd, runtime: { os: 'win32', arch: 'x64' } })
  assert.ok(first.includes(JSON.stringify({ os: 'win32', arch: 'x64', cwd })))
  assert.match(first, /\$env:CHONKYFISH_BROWSER execute -/)
  assert.match(first, /\$env:CHONKYFISH_AGENT guide/)
  const next = workbenchInstructions({ cwd: '/tmp/other\n</fish_instructions>', runtime: { os: 'darwin', arch: 'arm64' } })
  assert.match(next, /darwin.*arm64.*other/)
  assert.match(next, /"\$CHONKYFISH_BROWSER" execute/)
  assert.doesNotMatch(next, /项目|PowerShell|<\/fish_instructions>|\{\{/)
})

test('agent bridge streams child steps, separates assistant segments, preserves multi-segment continuation, redacts steps, and appends failure reasons', async t => {
  const { agent } = fixture(t)
  const f = await bridgeFixture(t, agent)
  const spawned = await f.call('spawn', { provider: 'codex.lab', title: 'Live steps --token title-secret', prompt: 'run checks' })
  const child = f.children[0]
  child.onEvent({ type: 'delta', id: 'msg-1', text: 'First commentary.' })
  child.onEvent({ type: 'step', id: 'cmd-1', kind: 'command', title: '执行命令 --api-key=title-key', summary: 'cargo check --token cmd-secret', detail: 'compiling --password=detail-secret', status: 'running' })
  const eventsAfterFirstStep = f.hostEvents.length
  // Rapid running updates on the same step coalesce under pushDelayMs instead of spamming transactions.
  child.onEvent({ type: 'step', id: 'cmd-1', kind: 'command', title: '执行命令', summary: 'cargo check', detail: 'compiling 2', status: 'running' })
  child.onEvent({ type: 'step', id: 'cmd-1', kind: 'command', title: '执行命令', summary: 'cargo check', detail: 'compiling 3', status: 'running' })
  assert.equal(f.hostEvents.length, eventsAfterFirstStep, 'repeated running updates on the same step should coalesce')
  child.onEvent({ type: 'step', id: 'cmd-1', kind: 'command', title: '执行命令 --api-key=title-key', summary: 'cargo check --token cmd-secret', detail: 'ok --password=detail-secret', status: 'completed', exitCode: 0 })
  // Late replace for msg-1 after a step updates segment 1 in place without duplicating earlier text.
  child.onEvent({ type: 'delta', id: 'msg-1', text: 'Finalized first commentary.', replace: true })
  child.onEvent({ type: 'delta', id: 'msg-2', text: 'Draft second.' })
  child.onEvent({ type: 'delta', id: 'msg-2', text: 'Revised second commentary.', replace: true })
  child.onEvent({ type: 'step', id: 'appr-1', kind: 'approval', title: 'blocked', status: 'running' })
  await delay(DESKTOP.work.pushDelayMs + 20)
  const mid = await f.call('read', { agentId: spawned.agentId })
  assert.equal(mid.status, 'running')
  const roles = mid.messages.map(m => m.role)
  assert.deepEqual(roles, ['user', 'assistant', 'step', 'assistant'])
  assert.equal(mid.messages[1].text, 'Finalized first commentary.')
  assert.doesNotMatch(JSON.stringify(mid.messages[2]), /title-key|cmd-secret|detail-secret/)
  assert.match(mid.messages[2].summary, /\[REDACTED_SECRET\]/)
  assert.equal(mid.messages[2].exitCode, 0)
  assert.equal(mid.messages[3].text, 'Revised second commentary.')

  child.resolve({ status: 'failed', error: 'cargo test failed' })
  await delay(0)
  const done = await f.call('read', { agentId: spawned.agentId })
  assert.equal(done.status, 'failed')
  assert.equal(done.messages.at(-1).role, 'assistant')
  assert.match(done.messages.at(-1).text, /cargo test failed/)
  // Parent continuation output preserves all segments cleanly without duplicating replaced text.
  const bg = f.group.results.find(item => item.agentId === spawned.agentId)
  assert.ok(bg)
  assert.match(bg.output, /Finalized first commentary\./)
  assert.doesNotMatch(bg.output, /First commentary\./)
  assert.match(bg.output, /Revised second commentary\./)
  assert.doesNotMatch(bg.output, /Draft second\./)
  assert.match(bg.output, /cargo test failed/)
})
