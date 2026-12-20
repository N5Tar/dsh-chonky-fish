import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { installComputer } from '../index.js'
import { PRESET } from '../../../../../core/contracts/spec.js'

const fixture = await mkdtemp(join(tmpdir(), 'fish-jev-测试-'))
const workspace = join(fixture, 'workspace')
const resources = { paths: { workspace }, spec: { PRESET } }
const entries = new Map()
const warnings = []
const ctx = {
  logger: { warn(text) { warnings.push(text) } },
  tools: { register(def, options) {
    assert(!entries.has(def.name))
    entries.set(def.name, { def, options })
    return () => entries.delete(def.name)
  } },
}
const makeOwner = (id, header = {}) => ({
  id, session: {
    id, header: { id, agentPreset: PRESET, cwd: workspace, ...header },
    snapshotEvents: () => [{ type: 'turn/start' }, { type: 'user/message', data: { source: { kind: 'user' } } }],
  },
})
const owner = makeOwner('one')
const other = makeOwner('two')
const run = (tool, args = {}, agent = owner, signal) => entries.get(tool).def.execute(args, { agent, signal })
const env = { JEV_COMPUTER_HOME: fixture }
const taskCalls = ['computer_progress', 'computer_result', 'computer_update', 'computer_pause', 'computer_resume', 'computer_step', 'computer_stop']
const dynamic = ['computer_status', 'computer_observe', 'computer_run', ...taskCalls]
let close
try {
  const dir = join(fixture, 'integrations', 'node')
  await mkdir(dir, { recursive: true })
  const trace = []
  globalThis.fishJevTrace = trace
  await writeFile(join(dir, 'client.mjs'), [
    'globalThis.fishJevTrace.push("import")',
    'export function createClient({root}) {',
    '  globalThis.fishJevTrace.push("open")',
    '  let active = false, id = 0, finish',
    '  return {',
    '    async call(name, args, {signal}) {',
    '      globalThis.fishJevTrace.push(name)',
    '      if (name === "computer_status") return { ok: true, busy: active, live_enabled: true, task_id: "private" }',
    '      if (name === "computer_run") {',
    '        if (active) return { ok:false, error:"busy" }',
    '        active = true',
    '        return { ok:true, task_id:"task"+(++id), live:args.live }',
    '      }',
    '      if (name === "computer_result" && args.wait_seconds) await new Promise(r => { finish = r })',
    '      if (name === "computer_stop") { active = false; finish?.() }',
    '      if (args.task_id) return { ok:true, task_id:args.task_id, operation:name }',
    '      if (args.goal === "throw") throw new Error("internal details")',
    '      if (name === "jev_plan") return { ok: true, plan_id: "p1", execution_enabled: args.target === "demo" }',
    '      return { ok: true, name, args, signal }',
    '    },',
    '    async close() { globalThis.fishJevTrace.push("close") }',
    '  }',
    '}',
  ].join('\n'))
  await installComputer(ctx, { resources, env: {} })()
  await installComputer(ctx, { resources, env: { JEV_COMPUTER_HOME: './agent-input' } })()
  assert.equal(warnings.length, 1)
  assert.equal(entries.size, 0)
  let phone = false
  close = installComputer(ctx, { resources, env, isPhoneActive: () => phone })
  assert.deepEqual([...entries.keys()].sort(), [...dynamic, 'jev_decide', 'jev_demo', 'jev_observe', 'jev_plan', 'jev_status'].sort())
  assert.deepEqual(trace, [], 'opt-in registers tools without starting a process')
  const { def, options } = entries.get('jev_plan')
  assert.equal(options.when({ agent: owner }), true)
  assert.deepEqual(def.parameters.required, ['target', 'goal'])
  for (const header of [{ agentPreset: 'other' }, { cwd: fixture }, { origin: 'subagent' }, { source: { kind: 'social' } }]) {
    const agent = makeOwner('invalid', header)
    assert.equal(options.when({ agent }), false)
    assert.equal((await run('jev_status', {}, agent)).ok, false)
  }
  for (const data of [
    { source: { kind: 'chonkyfish-social' } }, { source: { kind: 'chonkyfish-nudge' } },
    { source: { kind: 'user' }, id: 'social-' + 'a'.repeat(64) }, { source: { kind: 'time-context' } },
  ]) {
    const agent = makeOwner('external')
    agent.session.snapshotEvents = () => [{ type: 'turn/start' }, { type: 'user/message', data }]
    if (data.id || data.source.kind === 'chonkyfish-social') assert.equal(options.when({ agent }), false)
    assert.equal((await run('jev_observe', { target: 'demo' }, agent)).ok, false)
    assert.equal((await run('computer_run', {goal: 'look'}, agent)).ok, false)
  }
  phone = true
  assert.equal((await run('jev_demo')).ok, false)
  phone = false
  assert.equal((await run('jev_status', {}, owner, AbortSignal.abort())).ok, false)
  assert.deepEqual(trace, [])
  const signal = new AbortController().signal
  const pending = run('jev_status', {}, owner, signal)
  assert.equal((await run('jev_status')).error.code, 'JEV_BUSY')
  assert.equal((await pending).signal, signal)
  assert.deepEqual(trace, ['import', 'open', 'jev_status'])
  assert.deepEqual(await run('jev_plan', { target: 'demo', goal: 'preview' }), { ok: true, execution_enabled: false })
  assert.equal((await run('computer_status')).live_enabled, false)
  assert.equal((await run('computer_run', {goal: 'look', live: true})).ok, false)
  assert.equal((await run('computer_run', {goal: 'look', live: 'true'})).ok, false)
  assert.equal(trace.includes('computer_run'), false)
  assert.equal((await run('computer_run', {goal: 'look'})).live, false)
  await close()
  assert.equal((await def.execute({}, { agent: owner })).ok, false)
  assert.equal(trace.at(-1), 'close')
  assert.equal(entries.size, 0)
  close = installComputer(ctx, { resources, env: { ...env, JEV_CHONKY_LIVE: '1' } })
  const plan = { target: 'demo', goal: 'search' }
  const token = { plan_id: 'p1' }
  assert.equal((await run('jev_status')).chonkyfish_live, true)
  assert.equal((await run('computer_run', {goal: 'look', live: true})).ok, false, 'legacy flag grants no dynamic writes')
  assert.deepEqual(await run('jev_plan', { target: 'disabled', goal: 'preview' }), { ok: true, execution_enabled: false })
  assert.equal((await run('jev_execute', token)).ok, false)
  assert.equal((await run('jev_plan', plan)).plan_id, token.plan_id)
  assert.equal((await run('jev_execute', token, other)).ok, false)
  assert.equal((await run('jev_execute', token)).ok, true)
  assert.equal((await run('jev_execute', token)).ok, false)
  assert.equal(trace.filter(s => s === 'jev_execute').length, 1)
  assert.equal((await run('jev_plan', { ...plan, goal: 'throw' })).error.code, 'JEV_UNAVAILABLE')
  assert.equal(trace.at(-1), 'close')
  assert.equal((await run('jev_status')).ok, true)
  assert.equal(trace.at(-2), 'open')
  await close()
  assert.equal(entries.size, 0)
  close = installComputer(ctx, { resources, env: { ...env, JEV_DYNAMIC_LIVE: '1' } })
  assert.equal(entries.has('jev_execute'), false)
  assert.equal((await run('computer_status')).live_enabled, true)
  const task = await run('computer_run', {goal: 'try', paused: true, live: true})
  assert.equal(task.live, true)
  const args = { task_id: task.task_id }
  const start = trace.length
  for (const key of taskCalls) {
    assert.equal((await run(key, args, other)).error.code, 'JEV_TASK_REQUIRED')
    assert.equal((await run(key, {task_id: 'forged'})).ok, false)
  }
  assert.equal(trace.length, start, 'disallowed handles never reached the client')
  assert.equal((await run('computer_observe', {}, other)).error.code, 'JEV_BUSY')
  assert.equal((await run('computer_run', {goal:'new'}, other)).error.code, 'JEV_BUSY')
  assert.equal(Object.hasOwn(await run('computer_status', {}, other), 'task_id'), false)
  const social = makeOwner(owner.id)
  social.inbox = { nextTurn: [{ source: { kind: 'chonkyfish-social' } }] }
  assert.equal((await run('computer_stop', args, social)).ok, false)
  for (const key of taskCalls.filter(k => k !== 'computer_stop')) {
    assert.equal((await run(key, key === 'computer_update' ? {...args, goal: 'new'} : args)).operation, key)
  }
  const waiting = run('computer_result', {...args, wait_seconds: 25})
  assert.equal((await run('computer_update', {...args, goal: 'changed'})).ok, true)
  assert.equal((await run('computer_stop', args)).ok, true, 'can stop while a long poll waits')
  assert.equal((await waiting).ok, true)
  const next = await run('computer_run', {goal: 'another'}, other)
  assert.equal(next.live, false)
  assert.equal((await run('computer_result', args)).ok, false)
  assert.equal((await run('computer_update', {task_id: next.task_id, goal:'change'})).ok, false)
  assert.equal((await run('computer_stop', {task_id: next.task_id}, other)).ok, true)
  await close()
  assert.equal(entries.size, 0)
  if (process.argv.includes('--status')) {
    close = installComputer(ctx, { resources, env: { JEV_COMPUTER_HOME: process.env.JEV_COMPUTER_HOME } })
    const status = await run('jev_status')
    assert.equal(status.ok, true)
    assert.equal(status.chonkyfish_live, false)
    const capabilities = await run('computer_status')
    assert.equal(capabilities.ok, true)
    assert.equal(capabilities.live_enabled, false)
    assert.deepEqual(capabilities.scopes, ['window', 'browser'])
    console.log('JEV real MCP status ok')
  }
  console.log('JEV DSH tools: 10 dynamic tools, opt-in, owner isolation, long-poll interruption, one-shot plan and disposal passed')
} finally {
  await close?.()
  delete globalThis.fishJevTrace
  await rm(fixture, { recursive: true, force: true })
}
