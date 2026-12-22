import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DESKTOP } from '../../../../../core/contracts/spec.js'
import { stepContent } from '../../algorithms/step.js'
import { PassThrough } from 'node:stream'
import { readAgyAgentHistory } from '../agy-history.js'
import { agyAgents } from '../agy-agents.js'
import { Connection } from '../rpc.js'
import { agy } from '../agy.js'

// Feed ACP updates through the adapter. No subprocess, account or file access.
async function play(...updates) {
  const events = []
  const rpc = {
    options: { cwd: '/project', text: 'synthetic' },
    setup: async method => method === 'initialize'
      ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: 'local' },
    session: sessionId => { rpc.identity = { sessionId } },
    start: () => 1,
    next: async () => updates.length
      ? { method: 'session/update', params: { sessionId: updates[0].sessionId ?? 'local', update: updates.shift() } }
      : { id: 1, result: { stopReason: 'end_turn' } },
    emit: event => events.push(event),
  }
  const result = await agy(rpc)
  return { events, result, final: events.at(-1) }
}
const text = text => ({ type: 'content', content: { type: 'text', text } })
const start = fields => ({ sessionUpdate: 'tool_call', toolCallId: 'call', ...fields })
const update = fields => ({ sessionUpdate: 'tool_call_update', toolCallId: 'call', ...fields })
const end = fields => update({ status: 'completed', ...fields })

test('ACP retains command, output, exit status and elapsed time across partial and cumulative updates', async () => {
  const { events, result, final } = await play(
    start({ kind: 'execute', title: '执行命令', rawInput: { CommandLine: 'npm test', Cwd: '/project', Env: 'private' } }),
    update({ content: [text('first')] }),
    update({ content: [text('first'), text('second')], rawInput: null }),
    update({ rawOutput: { stderr: 'error', exitCode: 2, durationMs: 217, auth: 'private' } }),
    update({ status: 'failed' }),
  )
  assert.deepEqual(result, { status: 'completed' })
  assert.equal(events[0].status, 'running')
  assert.deepEqual(final, {
    type: 'step', id: 'call', kind: 'command', title: '执行命令', summary: 'npm test',
    status: 'failed', detail: 'first\nsecond\nerror', exitCode: 2, durationMs: 217,
  })
  assert(!JSON.stringify(events).includes('private'))
})

test('ACP preserves actual image paths on status-only updates and ignores other tool locations', async () => {
  const path = '/var/folders/test/试验  1 #2.png'
  const { events } = await play(start({ name: 'view_image', rawInput: { AbsolutePath: path } }), end({}))
  assert.deepEqual(events.map(e => [e.kind, e.viewedImagePath]), [['read', path], ['read', path]])
  const location = { locations: [{ path, line: 1 }] }
  assert.equal((await play(start({ ...location, kind: 'read' }), end({}))).final.viewedImagePath, path)
  assert.equal((await play(start({ ...location, kind: 'execute' }), end({}))).final.viewedImagePath, undefined)
})

test('ACP file, search, web, directory and MCP calls have typed targets without opaque payloads', async () => {
  const inputs = [
    [{ kind: 'read', locations: [{ path: '/project/notes.md', line: 4 }] }, 'read', 'notes.md:4'],
    [{ kind: 'search', rawInput: { Query: 'needle', SearchPath: '/project/lib' } }, 'search', 'needle'],
    [{ kind: 'fetch', rawInput: { URL: 'https://example.org' } }, 'web', 'https://example.org'],
    [{ kind: 'read', name: 'list_dir', rawInput: { DirectoryPath: '/project/lib' } }, 'list', 'lib'],
    [{ name: 'mcp__example__find', rawInput: { token: 'private' } }, 'mcp', 'mcp__example__find'],
  ]
  for (const [fields, kind, summary] of inputs) {
    const { final } = await play(start(fields), end({ rawOutput: { text: 'ok', _meta: 'private' } }))
    assert.equal(final.kind, kind)
    assert.equal(final.summary, summary)
    assert.equal(final.detail, kind === 'search' ? 'lib\nok' : 'ok')
    assert(!JSON.stringify(final).includes('private'))
  }
})

test('agy projects native tasks separately without treating tool results as child messages', async () => {
  const { events } = await play(
    start({ kind: 'other', title: 'Running invoke_subagent', rawInput: {
      Subagents: [{ Role: 'Design', Prompt: 'private A' }, { Role: 'Review', Prompt: 'private B' }],
    } }),
    end({ rawOutput: { conversation_id: 'unbound', text: 'private' }, content: [text('private')] }),
    { sessionId: 'unbound', sessionUpdate: 'agent_message_chunk', content: text('private').content },
    start({ toolCallId: 'spawn', name: 'spawn_agent', title: 'Review results', status: 'completed' }),
  )
  assert.deepEqual(events.map(e => e.status), ['running', 'running', 'completed', 'completed', 'completed'])
  assert.equal(new Set(events.map(e => e.agentId)).size, 3)
  assert(events.every(e => e.type === 'agent' && !e.message))
  assert.equal(events[0].agentId, events[2].agentId)
  assert.equal(events[1].agentId, events[3].agentId)
  assert.deepEqual(events.slice(0, 2).map(e => e.name), ['Design', 'Review'])
  assert.equal(events[4].name, 'Review results')
  assert(!JSON.stringify(events).includes('private'))
})

test('agy routes only native child text from a bound session and preserves parent output', async () => {
  const chunk = (sessionId, value) => ({ sessionId, sessionUpdate: 'agent_message_chunk', messageId: 'm', content: text(value).content })
  const { events } = await play(
    start({ title: 'Run swarm', rawInput: { action: 'add', name: 'helper', brief: 'check API_KEY=private' } }),
    chunk('child', 'early'), chunk('unrelated', 'private'),
    end({ rawOutput: { conversation_id: 'child', message: 'private' } }),
    chunk('child', ' later'), { ...chunk('child', 'private'), sessionUpdate: 'agent_thought_chunk' },
    { sessionId: 'child', sessionUpdate: 'agent_message', messageId: 'm', content: [text('final').content] },
    chunk('local', 'parent'),
  )
  assert.deepEqual(events.filter(e => e.type === 'delta').at(-1), { type: 'delta', id: 1, text: 'parent' })
  assert.equal(events.at(-1).type, 'agent')
  assert.equal(events.at(-1).status, 'completed')
  const messages = events.flatMap(e => e.message ?? [])
  assert.deepEqual(messages.map(m => m.text), ['check API_KEY=•••', 'early', 'early later', 'final'])
  assert.equal(messages[0].role, 'user')
  assert(messages.slice(1).every(m => m.role === 'assistant' && m.id === messages[1].id))
  assert(!JSON.stringify(events).includes('private'))
})

test('agy does not promote MCP lookalikes, coordination calls, or unrelated sessions', async () => {
  for (const fields of [
    { title: 'Run invoke_subagent', _meta: { is_mcp_tool_call: true } },
    { title: 'Running start_subagent', kind: 'execute' },
    { title: 'Run swarm', rawInput: { action: 'kill' } },
  ]) {
    const { events } = await play(start(fields), end({ rawOutput: { conversation_id: 'child' } }),
      { sessionId: 'child', sessionUpdate: 'agent_message_chunk', content: text('private').content })
    assert(events.every(e => e.type === 'step'))
    assert(!JSON.stringify(events).includes('private'))
  }
})

test('agy does not attach child messages to unverified or conflicting launches', async () => {
  const open = (toolCallId, fields) => start({ toolCallId, ...fields, status: 'completed', rawOutput: { conversation_id: 'child' } })
  const child = { sessionId: 'child', sessionUpdate: 'agent_message_chunk', content: text('private').content }
  const { events } = await play(
    open('legacy', { name: 'spawn_agent' }), child,
    open('a', { title: 'Run invoke_subagent' }),
    open('b', { title: 'Run invoke_subagent' }), child,
  )
  assert(events.every(e => e.type === 'agent' && !e.message))
})

test('ACP emits an edit once and keeps its filename without duplicating the patch in the step', async () => {
  const diff = { type: 'diff', path: '/project/doc.md', oldText: 'old', newText: 'new' }
  const { events } = await play(start({ kind: 'edit', content: [diff] }), end({ content: [diff, text('done')] }))
  assert.deepEqual(events.map(e => e.type), ['step', 'diff', 'step'])
  assert.match(events[1].text, /\+new/)
  assert.equal(events[2].summary, 'doc.md')
  assert.equal(events[2].detail, 'done')
})

test('ACP includes visible text and native terminal results, omitting unrelated raw data', async () => {
  const { final } = await play(
    start({ name: 'run_command', rawInput: { CommandLine: 'pwd' } }),
    end({ content: [text('Terminal')], rawOutput: { stdout: '/project', token: 'private', stderr: 'warning' } }),
  )
  assert.equal(final.summary, 'pwd')
  assert.equal(final.detail, 'Terminal\n/project\nwarning')
  const { final: mcp } = await play(start({ name: 'mcp__demo__read', status: 'completed',
    rawOutput: { content: [{ type: 'image', data: 'private' }, { type: 'text', text: 'visible' }] } }))
  assert.equal(mcp.detail, 'visible')
})

test('ACP plan snapshots reuse one step and never expose internal tools or non-text payloads', async () => {
  const entries = [
    { status: 'completed', content: '检查' }, { status: 'in_progress', content: '编码' }, { status: 'pending', content: '测试' },
  ]
  const { events } = await play(
    { sessionUpdate: 'agent_thought_chunk', content: { type: 'image', data: 'private' } },
    start({ kind: 'think', title: 'private', content: [text('private')], status: 'completed' }),
    { sessionUpdate: 'plan', entries }, { sessionUpdate: 'plan', entries: [{ status: 'completed', content: '测试' }] },
  )
  assert.equal(events.length, 2)
  assert.equal(events[0].id, events[1].id)
  assert.equal(events[0].kind, 'plan')
  assert.equal(events[0].summary, '编码')
  assert.equal(events[0].status, 'running')
  assert.equal(events[1].status, 'completed')
  assert.equal(events[0].detail, '- [x] 检查\n- [>] 编码\n- [ ] 测试')
  assert.equal(events[1].detail, '- [x] 测试')
})

test('ACP streams analysis separately, replaces snapshots and closes segments at tools and messages', async () => {
  const part = (value, messageId) => ({ sessionUpdate: 'agent_thought_chunk', messageId,
    content: { type: 'text', text: value, _meta: 'private' }, _meta: { signature: 'private' } })
  const { events } = await play(
    { ...part('private'), sessionId: 'other' },
    part('先查'), part('代码', 'one'), part('第二步', 'two'),
    { sessionUpdate: 'agent_thought', messageId: 'two', content: [text('**复查**').content, text('进度').content] },
    start({ kind: 'read', title: 'Read' }), part('检查结果'), end({}), part('。'),
    { sessionUpdate: 'agent_message_chunk', messageId: 'msg', content: text('已查').content },
    { sessionUpdate: 'agent_message', messageId: 'msg', content: [text('已查完').content] },
    { sessionUpdate: 'agent_message', messageId: 'final', content: [text('结论').content] },
    part('收尾'),
  )
  const steps = events.filter(e => e.kind === 'reasoning')
  assert.equal(steps[0].status, 'running')
  assert.equal(steps[0].detail, '先查')
  const done = steps.filter(e => e.status === 'completed')
  assert.deepEqual(done.map(e => e.detail), ['先查代码', '**复查**\n进度', '检查结果。', '收尾'])
  assert.equal(done[0].id, steps[0].id)
  assert.equal(done[1].summary, '复查')
  assert.equal(new Set(done.map(e => e.id)).size, done.length)
  assert(events.indexOf(done[1]) < events.findIndex(e => e.kind === 'read'))
  const replies = events.filter(e => e.type === 'delta')
  assert.equal(replies[0].id, replies[1].id)
  assert.equal(replies[1].replace, true)
  assert.notEqual(replies[1].id, replies[2].id)
  assert(!JSON.stringify(events).includes('private'))
})

test('ACP bounds large output and preserves the final error and zero-valued metrics', async () => {
  const { final } = await play(
    start({ kind: 'execute', rawInput: { command: 'echo ' + 'a'.repeat(DESKTOP.work.maxStepSummaryChars) } }),
    update({ rawOutput: '💻'.repeat(DESKTOP.work.maxStepChars) }),
    end({ rawOutput: { stdout: 'last', exitCode: 0, durationMs: 0 } }),
  )
  assert(final.detail.length <= DESKTOP.work.maxStepChars * 2)
  const displayed = stepContent(final, DESKTOP.work)
  assert(displayed.summary.length <= DESKTOP.work.maxStepSummaryChars)
  assert(displayed.detail.length <= DESKTOP.work.maxStepChars && displayed.detail.isWellFormed())
  assert(displayed.detail.endsWith('last'))
  assert.equal(final.exitCode, 0)
  assert.equal(final.durationMs, 0)
})

test('agy extracts camelCase conversationId from invoke_subagent content, emits initial prompt and child steps', async () => {
  const childUuid = '9821bf5d-6a30-47f4-a922-534b7472ab80'
  const { events } = await play(
    start({
      toolCallId: 'sub-1', name: 'invoke_subagent', title: 'Run invoke_subagent', kind: 'other',
      rawInput: { Role: 'Backend Coder', Prompt: 'Implement storage layer' },
    }),
    end({
      toolCallId: 'sub-1',
      content: [text('Created the following subagent:\n{\n  "conversationId": "' + childUuid + '",\n  "logAbsoluteUri": "file:///private"\n}')],
    }),
    {
      sessionId: childUuid, sessionUpdate: 'tool_call', toolCallId: 'c-step-1',
      name: 'read_file', kind: 'read', title: 'Read', status: 'completed',
      rawInput: { AbsolutePath: '/project/src/lib.rs' },
    },
  )
  const bound = events.filter(e => e.type === 'agent' && e.nativeSessionId === childUuid)
  assert.ok(bound.length >= 2)
  assert.equal(bound[0].name, 'Backend Coder')
  const messages = events.flatMap(e => e.message ?? [])
  assert.equal(messages[0].role, 'user')
  assert.equal(messages[0].text, 'Implement storage layer')
  assert.equal(messages[1].role, 'step')
  assert.equal(messages[1].kind, 'read')
  assert.equal(messages[1].summary, 'src/lib.rs')
  assert(!JSON.stringify(events).includes('logAbsoluteUri'))
})

test('readAgyAgentHistory replays child steps and messages via ACP session/load and enforces cwd/session isolation', async () => {
  const childId = '9821bf5d-6a30-47f4-a922-534b7472ab80'
  const runHistory = async (updates, loadResult = { cwd: process.cwd() }, opts = {}) => {
    const child = { stdin: new PassThrough(), stdout: new PassThrough(), on() {}, removeListener() {} }
    const send = obj => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')
    const denied = []
    let buf = ''
    child.stdin.on('data', chunk => {
      buf += chunk
      for (const line of buf.split('\n')) {
        if (!line.trim()) continue
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
        } else if (msg.method === 'session/load') {
          for (const u of updates) send(u)
          send({ id: msg.id, result: loadResult })
        } else if (msg.error) {
          denied.push(msg)
        }
      }
      buf = ''
    })
    const result = await new Connection({
      child, provider: 'agy', cwd: process.cwd(),
      childSessionId: childId, childId: 'opaque', name: 'Backend Coder',
      status: 'completed', turnStatus: 'running', ...opts,
    }).run(readAgyAgentHistory)
    return { result, denied }
  }

  const { result, denied } = await runHistory([
    { method: 'session/request_permission', id: 99, params: {} },
    { method: 'session/update', params: { sessionId: 'other-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'leak' } } } },
    { method: 'session/update', params: { sessionId: childId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private thought' } } } },
    { method: 'session/update', params: { sessionId: childId, update: { sessionUpdate: 'tool_call', toolCallId: 't1', name: 'read_file', kind: 'read', title: 'Read', status: 'in_progress', rawInput: { AbsolutePath: process.cwd() + '/README.md' } } } },
    { method: 'session/update', params: { sessionId: childId, update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: { stdout: 'ok' } } } },
    { method: 'session/update', params: { sessionId: childId, update: { sessionUpdate: 'tool_call', toolCallId: 't2', name: 'run_command', kind: 'execute', title: 'Run', status: 'in_progress', rawInput: { CommandLine: 'cargo test' } } } },
  ])
  assert.equal(denied.length, 1)
  assert.equal(denied[0].id, 99)
  assert.equal(result.agents.length, 1)
  const agent = result.agents[0]
  assert.equal(agent.status, 'running')
  assert.equal(agent.messages.length, 2)
  assert.equal(agent.messages[0].role, 'step')
  assert.equal(agent.messages[0].summary, 'README.md')
  assert.equal(agent.messages[0].status, 'completed')
  assert.equal(agent.messages[1].summary, 'cargo test')
  assert.equal(agent.messages[1].status, 'running')
  assert(!JSON.stringify(result).includes('private thought'))
  assert(!JSON.stringify(result).includes('leak'))

  // Mismatched cwd must discard the session.
  const wrongCwd = await runHistory([
    { method: 'session/update', params: { sessionId: childId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'secret' } } } },
  ], { cwd: '/' })
  assert.deepEqual(wrongCwd.result.agents, [])

  // Completed child whose last item is a step (e.g. send_message) stays completed even while parent turn runs.
  const completedStepTail = await runHistory([
    { method: 'session/update', params: { sessionId: childId, update: { sessionUpdate: 'tool_call', toolCallId: 's1', name: 'send_message', kind: 'other', title: 'Run send_message', status: 'completed' } } },
  ], { cwd: process.cwd() }, { status: 'completed', turnStatus: 'running' })
  assert.equal(completedStepTail.result.agents[0].status, 'completed')

  // Terminated parent turn never reports a leftover in-progress tool as running.
  const abortedTurn = await runHistory([
    { method: 'session/update', params: { sessionId: childId, update: { sessionUpdate: 'tool_call', toolCallId: 's2', name: 'run_command', kind: 'execute', title: 'Run', status: 'in_progress', rawInput: { CommandLine: 'npm test' } } } },
  ], { cwd: process.cwd() }, { status: 'cancelled', turnStatus: 'cancelled' })
  assert.equal(abortedTurn.result.agents[0].status, 'cancelled')
})

test('agy tails parent transcript.jsonl to bind invoke_subagent conversationId, keeps running until reply, and promotes send_message reuse', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-agy-transcript-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const parentUuid = 'ea6671cd-b035-4ae9-b928-2693996708a8'
  const childUuid = 'ad65c230-198d-4b08-88d0-e89f565823d5'
  const logsDir = join(dir, 'brain', parentUuid, '.system_generated', 'logs')
  mkdirSync(logsDir, { recursive: true })
  const transcript = join(logsDir, 'transcript.jsonl')
  writeFileSync(transcript, JSON.stringify({ type: 'GENERIC', content: 'old step before turn' }) + '\n')

  const events = []
  const rpc = {
    identity: { sessionId: parentUuid },
    options: { provider: 'agy', cwd: '/project', runtime: { env: { ANTIGRAVITY_DATA_DIR: dir } } },
    emit: event => events.push(event),
  }
  const agents = agyAgents(rpc)
  const invokeTool = { name: 'invoke_subagent', kind: 'other', title: 'Run invoke_subagent' }
  const invokeEvent = {
    sessionUpdate: 'tool_call', toolCallId: 'sub-launch', name: 'invoke_subagent', kind: 'other',
    title: 'Run invoke_subagent', status: 'completed',
    rawInput: { Role: 'Frontend Header Coder', Prompt: 'Redesign workspace header' },
  }
  assert.equal(agents.observe(invokeTool, invokeEvent, 'completed'), true)
  // Even after invoke_subagent tool finishes, child stays running and flushes its initial prompt.
  assert.equal(events[0].status, 'running')
  assert.equal(events[0].name, 'Frontend Header Coder')
  assert.equal(events[1].message.role, 'user')
  assert.equal(events[1].message.text, 'Redesign workspace header')

  // Simulate agy appending Created the following subagent to parent transcript.jsonl.
  appendFileSync(transcript, JSON.stringify({
    type: 'GENERIC',
    content: 'Created the following subagent:\n{\n  "conversationId": "' + childUuid + '"\n}',
  }) + '\n')
  await new Promise(resolve => setTimeout(resolve, 350))
  const bound = events.find(e => e.nativeSessionId === childUuid)
  assert.ok(bound, 'child conversationId should be bound from parent transcript.jsonl')
  assert.equal(bound.status, 'running')

  // Simulate subagent finishing and sending SYSTEM_MESSAGE back to parent.
  appendFileSync(transcript, JSON.stringify({
    type: 'SYSTEM_MESSAGE', source: 'SYSTEM',
    content: '[Message] timestamp=2026-12-21T09:00:00Z sender=' + childUuid + ' content=Done!',
  }) + '\n')
  await new Promise(resolve => setTimeout(resolve, 1300))
  assert.equal(events.at(-1).nativeSessionId, childUuid)
  assert.equal(events.at(-1).status, 'completed')

  // Now parent reuses the existing subagent via send_message.
  const reuseTool = { name: 'send_message', kind: 'other', title: 'Run send_message' }
  const reuseEvent = {
    sessionUpdate: 'tool_call', toolCallId: 'sub-reuse', name: 'send_message', kind: 'other',
    title: 'Run send_message', status: 'completed',
    rawInput: { Recipient: childUuid, Message: 'Fix inline drawer bug' },
  }
  const beforeReuse = events.length
  assert.equal(agents.observe(reuseTool, reuseEvent, 'completed'), true)
  const reuseEvents = events.slice(beforeReuse)
  assert.equal(reuseEvents[0].nativeSessionId, childUuid)
  assert.equal(reuseEvents[0].name, 'Frontend Header Coder')
  assert.equal(reuseEvents[0].status, 'running')
  assert.equal(reuseEvents[1].message.role, 'user')
  assert.equal(reuseEvents[1].message.text, 'Fix inline drawer bug')

  // Closing the turn marks any still-running subagents completed cleanly.
  agents.close('completed')
  assert.equal(events.at(-1).nativeSessionId, childUuid)
  assert.equal(events.at(-1).status, 'completed')
})

test('agy transcript polling skips >512KB lines without stalling and evicts failed launches from unbound queue', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-agy-longline-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const parentUuid = '11111111-2222-4333-8444-555555555555'
  const childUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  const logsDir = join(dir, 'brain', parentUuid, '.system_generated', 'logs')
  mkdirSync(logsDir, { recursive: true })
  const transcript = join(logsDir, 'transcript.jsonl')
  writeFileSync(transcript, '')

  const events = []
  const rpc = {
    identity: { sessionId: parentUuid },
    options: { provider: 'agy', cwd: '/project', runtime: { env: { ANTIGRAVITY_DATA_DIR: dir } } },
    emit: event => events.push(event),
  }
  const agents = agyAgents(rpc)

  // First launch starts then fails; it must not steal the next successful launch's conversationId.
  const failedTool = { name: 'invoke_subagent', kind: 'other', title: 'Run invoke_subagent' }
  agents.observe(failedTool, {
    sessionUpdate: 'tool_call', toolCallId: 'sub-fail', name: 'invoke_subagent', kind: 'other',
    title: 'Run invoke_subagent', status: 'in_progress',
    rawInput: { Role: 'Failed Coder', Prompt: 'Will fail' },
  }, 'running')
  agents.observe(failedTool, {
    sessionUpdate: 'tool_call_update', toolCallId: 'sub-fail', status: 'failed',
  }, 'failed')

  const okTool = { name: 'invoke_subagent', kind: 'other', title: 'Run invoke_subagent' }
  agents.observe(okTool, {
    sessionUpdate: 'tool_call', toolCallId: 'sub-ok', name: 'invoke_subagent', kind: 'other',
    title: 'Run invoke_subagent', status: 'completed',
    rawInput: { Role: 'Healthy Coder', Prompt: 'Do work' },
  }, 'completed')

  // Append a >512KB single JSONL line followed by the subagent creation and completion records.
  appendFileSync(transcript, JSON.stringify({ type: 'TOOL', content: 'x'.repeat(600 * 1024) }) + '\n')
  appendFileSync(transcript, JSON.stringify({
    type: 'GENERIC',
    content: 'Created the following subagent:\n{\n  "conversationId": "' + childUuid + '"\n}',
  }) + '\n')
  appendFileSync(transcript, JSON.stringify({
    type: 'SYSTEM_MESSAGE', source: 'SYSTEM',
    content: '[Message] timestamp=2026-12-21T09:00:00Z sender=' + childUuid + ' content=All done',
  }) + '\n')

  await new Promise(resolve => setTimeout(resolve, 350))
  const bound = events.filter(e => e.nativeSessionId === childUuid)
  assert.ok(bound.length >= 2, 'should skip >512KB line and bind + complete the healthy subagent')
  assert.equal(bound[0].name, 'Healthy Coder')
  assert.equal(bound.at(-1).status, 'completed')
  assert.ok(!events.some(e => e.name === 'Failed Coder' && e.nativeSessionId === childUuid))
  agents.close('completed')
})

test('agy preserves live subagents when handing off active background group at end_turn until group.dispose', async () => {
  const childUuid = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
  const group = { items: new Map([['agent:live', { id: 'live', kind: 'subagent' }]]) }
  const events = []
  let resolvePrompt
  const rpc = {
    identity: { sessionId: 'local' },
    options: { provider: 'agy', text: 'delegate', cwd: '/project', background: group },
    start: () => 1,
    send: () => 2,
    notify() {},
    emit: e => events.push(e),
    setup: async method => method === 'initialize'
      ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: 'local' },
    session: sessionId => { rpc.identity = { sessionId } },
    next: (() => {
      const queue = [
        { method: 'session/update', params: { sessionId: 'local', update: start({
          toolCallId: 'sub-bg', name: 'invoke_subagent', title: 'Run invoke_subagent', kind: 'other',
          rawInput: { Role: 'Background Coder', Prompt: 'Long task' },
        }) } },
        { method: 'session/update', params: { sessionId: 'local', update: end({
          toolCallId: 'sub-bg',
          content: [text('Created the following subagent:\n{"conversationId":"' + childUuid + '"}')],
        }) } },
        { id: 1, result: { stopReason: 'end_turn' } },
      ]
      return async () => queue.shift() ?? await new Promise(r => { resolvePrompt = r })
    })(),
  }
  const result = await agy(rpc)
  assert.equal(result.status, 'completed')
  assert.equal(typeof group.dispose, 'function')
  assert.equal(typeof group.receive, 'function')
  // Subagent must remain running after end_turn handoff, not prematurely closed to completed/failed.
  const latestBeforeDispose = events.filter(e => e.type === 'agent' && e.nativeSessionId === childUuid).at(-1)
  assert.equal(latestBeforeDispose.status, 'running')
  // Background group disposal closes the handed-off subagent cleanly.
  group.dispose()
  const latestAfterDispose = events.filter(e => e.type === 'agent' && e.nativeSessionId === childUuid).at(-1)
  assert.equal(latestAfterDispose.status, 'completed')
  resolvePrompt?.()
})

test('ACP renders trimmed diff for >128KB file edits and degrades oversized diff reports without failing turn or permitting blind approval', async () => {
  const events = []
  const handled = []
  const approved = []
  const pad = 'line of unchanged context\n'.repeat(6000) // ~156 KB > DESKTOP.work.maxFileBytes
  const smallEdit = { type: 'diff', path: '/project/big.js', oldText: pad + 'const v = 1\n' + pad, newText: pad + 'const v = 2\n' + pad }
  const hugeRewrite = { type: 'diff', path: '/project/generated.json', oldText: '', newText: 'x'.repeat(DESKTOP.work.maxFileBytes + 2048) }
  const queue = [
    { method: 'session/update', params: { sessionId: 'local', update: start({
      toolCallId: 'edit-big', name: 'edit_file', title: 'Edit big.js', kind: 'edit', content: [smallEdit],
    }) } },
    { method: 'session/update', params: { sessionId: 'local', update: end({ toolCallId: 'edit-big' }) } },
    { method: 'session/update', params: { sessionId: 'local', update: start({
      toolCallId: 'edit-huge', name: 'write_file', title: 'Write generated.json', kind: 'edit', content: [hugeRewrite],
    }) } },
    { id: 9, method: 'session/request_permission', params: {
      sessionId: 'local',
      toolCall: { toolCallId: 'edit-huge', kind: 'edit', title: 'Write generated.json' },
      options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
    } },
    { method: 'session/update', params: { sessionId: 'local', update: end({ toolCallId: 'edit-huge' }) } },
    { id: 1, result: { stopReason: 'end_turn' } },
  ]
  const rpc = {
    identity: { sessionId: 'local' },
    options: { provider: 'agy', text: 'edit large files', cwd: '/project', approve: p => { approved.push(p); return 'allow' } },
    start: () => 1,
    send: () => 2,
    notify() {},
    emit: e => events.push(e),
    handle: (msg, fallback, fn) => { handled.push(Promise.resolve().then(fn)) },
    setup: async method => method === 'initialize'
      ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: 'local' },
    session: sessionId => { rpc.identity = { sessionId } },
    next: async () => queue.shift(),
  }
  const result = await agy(rpc)
  assert.equal(result.status, 'completed')
  const diffs = events.filter(e => e.type === 'diff')
  assert.equal(diffs.length, 1, 'small edit in >128KB file emits trimmed diff; oversized rewrite omits inline diff without failing')
  assert.match(diffs[0].text, /-const v = 1\n\+const v = 2/)
  assert.ok(diffs[0].text.length < 512)
  const steps = events.filter(e => e.type === 'step')
  assert.ok(steps.some(s => s.summary === 'generated.json' && s.status === 'completed'))
  const outcomes = await Promise.all(handled)
  assert.deepEqual(outcomes[0], { outcome: { outcome: 'cancelled' } })
  assert.equal(approved.length, 0, 'oversized diff must never prompt for incomplete approval')
})
