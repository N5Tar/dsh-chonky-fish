import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DESKTOP } from '../../../../../core/contracts/spec.js'
import { stepContent } from '../../algorithms/step.js'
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
  assert.deepEqual(events.at(-1), { type: 'delta', id: 1, text: 'parent' })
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
