// Paired in-memory streams only. No binary, working tree, or account is opened.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeDraft, decodeDraft, draftSummary, issuePrompt } from '../../algorithms/composer.js'
import { promptBlocks } from '../attachments.js'
import { EventEmitter, on } from 'node:events'
import * as modules from 'node:module'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { DESKTOP } from '../../../../../core/contracts/spec.js'
import { runTurn } from '../index.js'
import { codexAgents } from '../codex-agents.js'
import { visualInstructions } from '../../visuals.js'
import { browserInstructions } from '../../browser.js'

const cwd = '/workspace/本地项目'
const sessionId = 'sid-1'
const turnId = 'tid-1'

function fixture(t, provider, options = {}) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  })
  const outgoing = on(child.stdin, 'data')
  const controller = new AbortController()
  const events = [], sent = []
  child.stdin.on('data', line => sent.push(line))
  const done = runTurn({
    child, cwd, provider, text: '测试', signal: controller.signal, onEvent: event => events.push(event), ...options,
  })
  t.after(() => {
    child.stdout.end()
    controller.abort()
    outgoing.return()
  })
  async function take(method) {
    const next = await Promise.race([outgoing.next(), done.then(result => ({ result }))])
    assert(!next.result, 'Expected ' + method + ', found ' + JSON.stringify(next.result))
    const msg = JSON.parse(next.value[0].toString())
    if (provider !== 'codex') assert.equal(msg.jsonrpc, '2.0')
    if (method) assert.equal(msg.method, method)
    return msg
  }
  const encode = msg => JSON.stringify(provider !== 'codex' ? { jsonrpc: '2.0', ...msg } : msg) + '\n'
  const send = (...msgs) => child.stdout.write(msgs.map(encode).join(''))
  const reply = (req, result) => send({ id: req.id, result })
  return { child, events, sent, done, take, send, reply, controller, encode }
}

const codexHello = { userAgent: 'codex_app_server/0.1.0' }
const codexAccess = {
  sandbox: 'danger-full-access', approvalsReviewer: 'user',
  approvalPolicy: { granular: { mcp_elicitations: true, rules: false, request_permissions: false,
    sandbox_approval: false, skill_approval: false } },
}
const codexThread = {
  cwd, thread: { id: sessionId, cwd }, model: 'model-1', modelProvider: 'openai', approvalPolicy: 'never',
  sandbox: { type: 'dangerFullAccess' },
}
const codexEvent = (method, params = {}, id) => ({ id, method, params: { threadId: sessionId, turnId, ...params } })
const codexEnd = status => codexEvent('turn/completed', { turn: { id: turnId, status } })
const acpHello = { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'Antigravity ACP Server' } }
const acp = (method, params, id) => ({ id, method, params: { sessionId, ...params } })
const update = update => acp('session/update', { update })
const textChunk = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const permission = (id, kind = 'read') => acp('session/request_permission', {
  toolCall: { toolCallId: 'tc-1', kind, locations: [{ path: cwd + '/a.md' }] },
  options: [
    { optionId: 'yes', kind: 'allow_once', name: 'untrusted' }, { optionId: 'no', kind: 'reject_once' },
    { optionId: 'always', kind: 'allow_always', name: 'Always allow for this directory' },
    { optionId: 'never', kind: 'reject_always', name: 'Always reject for this directory' },
  ],
}, id)

async function openCodex(t, options = {}, result = codexThread, input = [{ type: 'text', text: '测试' }]) {
  const f = fixture(t, 'codex', options)
  const hello = await f.take('initialize')
  assert.equal(hello.params.capabilities.experimentalApi, true)
  f.reply(hello, codexHello)
  await f.take('initialized')
  const thread = await f.take(options.sessionId ? 'thread/resume' : 'thread/start')
  assert.deepEqual(thread.params, {
    cwd, ...codexAccess,
    ...(options.model && (!options.sessionId || options.changeModel) && { model: options.model }), ...(options.sessionId && { threadId: sessionId, excludeTurns: true }),
  })
  f.reply(thread, result)
  if (options.text === '/compact') {
    const prompt = await f.take('thread/compact/start')
    assert.deepEqual(prompt.params, { threadId: sessionId })
    return { ...f, prompt }
  }
  const prompt = await f.take('turn/start')
  const expectWorkbench = !!options.workbenchInstructions && !options.sessionId && options.text !== '/compact' &&
    !String(options.text ?? '测试').trimStart().startsWith('/')
  const expectMemory = !!options.memoryInstructions && (!options.sessionId || options.injectMemory) && options.text !== '/compact' &&
    !String(options.text ?? '测试').trimStart().startsWith('/')
  const expectPanel = !!options.panelInstructions && !String(options.text ?? '').trimStart().startsWith('/')
  const expectTask = !!options.taskInstructions && options.text !== '/compact' && !String(options.text ?? '测试').trimStart().startsWith('/')
  assert.deepEqual(prompt.params, {
    threadId: sessionId, input, ...(options.effort && { effort: options.effort }),
    ...((expectWorkbench || options.visualInstructions || options.browserInstructions || expectMemory || expectTask || expectPanel) && { additionalContext: {
      ...(expectWorkbench && { fish_instructions: { kind: 'application', value: options.workbenchInstructions } }),
      ...(expectPanel && { fish_panel: { kind: 'application', value: options.panelInstructions } }),
      ...(expectTask && { fish_tasks: { kind: 'application', value: options.taskInstructions } }),
      ...(options.visualInstructions && { fish_visual: { kind: 'application', value: options.visualInstructions } }),
      ...(options.browserInstructions && { fish_browser: { kind: 'application', value: options.browserInstructions } }),
      ...(expectMemory && { fish_memory: { kind: 'application', value: options.memoryInstructions } }),
    } }),
  })
  return { ...f, prompt, thread }
}

async function openAgy(t, options = {}, helloResult = acpHello, expected) {
  const f = fixture(t, 'agy', options)
  const hello = await f.take('initialize')
  assert.deepEqual(hello.params.clientCapabilities, { session: { notices: {}, compaction: {} }, ...(options.ask && { elicitation: { form: {} } }) })
  f.reply(hello, helloResult)
  const method = options.sessionId ? 'session/resume' : 'session/new'
  const req = await f.take(method)
  assert.deepEqual(req.params, { cwd, mcpServers: [], ...(options.sessionId && { sessionId: options.sessionId }) })
  f.reply(req, { sessionId })
  const prompt = await f.take('session/prompt')
  if (expected) assert.deepEqual(prompt.params.prompt, expected)
  else assert.equal(prompt.params.prompt.at(-1).text, options.text || '测试')
  return { ...f, prompt }
}

test('Only the requested adapter is loaded', async t => {
  if (!modules.registerHooks) return t.skip('Module load observation unavailable')
  const loaded = []
  const hooks = modules.registerHooks({ load(url, context, next) {
    if (url.endsWith('/codex.js') || url.endsWith('/agy.js') || url.includes('/work/usage/')) loaded.push(url.split('/').at(-1))
    return next(url, context)
  } })
  try {
    await import('../../host.js')
    assert.deepEqual(loaded, [])
    for (const provider of ['codex', 'agy']) {
      const f = fixture(t, provider)
      await f.take('initialize')
      f.controller.abort()
      await f.done
      assert.deepEqual(loaded, provider === 'codex' ? ['codex.js'] : ['codex.js', 'agy.js'])
    }
  } finally { hooks.deregister() }
})

test('an exhausted startup budget never opens another CLI session', async t => {
  for (const provider of ['codex', 'agy']) {
    const f = fixture(t, provider, { setupUntil: performance.now() - 1 })
    const result = await f.done
    assert.equal(result.status, 'failed')
    assert.match(result.error, /超时/)
    assert.ok(!result.retrySetup)
    assert.deepEqual(f.sent, [])
  }
})

test('visual instructions stay out of user input, CLI configuration and MCP servers', async t => {
  const instructions = visualInstructions(true)
  assert.match(instructions, /CHONKYFISH_VISUAL.+preview.+render/s)
  assert.match(instructions, /fish-html/)
  assert(!visualInstructions(false).includes('CHONKYFISH_VISUAL'))
  for (const resume of [false, true]) {
    const f = await openCodex(t, { visualInstructions: instructions, ...(resume && { sessionId }) })
    f.reply(f.prompt, { turn: { id: turnId } })
    f.send(codexEnd('completed'))
    assert.equal((await f.done).status, 'completed')
  }
  const a = await openAgy(t, { visualInstructions: instructions })
  assert.deepEqual(a.prompt.params.prompt.map(part => part.text), ['<fish_visual>\n' + instructions + '\n</fish_visual>\n\n', '测试'])
  a.reply(a.prompt, { stopReason: 'end_turn' })
  assert.equal((await a.done).status, 'completed')
})

test('Codex and agy receive the browser command for the current turn without new MCP servers', async t => {
  const context = { browserInstructions, visualInstructions: visualInstructions(true) }
  assert.match(browserInstructions, /CHONKYFISH_BROWSER.+status.+snapshot.+act/)
  assert.match(browserInstructions, /act with snapshot refs.+built-in pointer/)
  for (const resume of [false, true]) {
    const f = await openCodex(t, { ...context, ...(resume && { sessionId }) })
    f.reply(f.prompt, { turn: { id: turnId } })
    f.send(codexEnd('completed'))
    assert.equal((await f.done).status, 'completed')
  }
  const agy = await openAgy(t, context)
  assert.equal(agy.prompt.params.prompt[1].text, '<fish_browser>\n' + browserInstructions + '\n</fish_browser>\n\n')
  agy.reply(agy.prompt, { stopReason: 'end_turn' })
  assert.equal((await agy.done).status, 'completed')
})

test('memory instructions stay separate from user input and only enter a fresh underlying session', async t => {
  const memoryInstructions = 'historical evidence'
  for (const options of [
    { memoryInstructions, expect: true },
    { memoryInstructions, sessionId, expect: false },
    { memoryInstructions, sessionId, injectMemory: true, expect: true },
  ]) {
    const f = await openCodex(t, options)
    assert.equal(f.prompt.params.input.at(-1).text, '测试')
    assert.equal(f.prompt.params.additionalContext?.fish_memory?.value, options.expect ? memoryInstructions : undefined)
    f.reply(f.prompt, { turn: { id: turnId } })
    f.send(codexEnd('completed'))
    assert.equal((await f.done).status, 'completed')
  }
  const resumeHello = { ...acpHello, agentCapabilities: { sessionCapabilities: { resume: {} } } }
  for (const options of [
    { memoryInstructions, expect: true },
    { memoryInstructions, sessionId, expect: false },
    { memoryInstructions, sessionId, injectMemory: true, expect: true },
  ]) {
    const a = await openAgy(t, options, resumeHello)
    const chunks = a.prompt.params.prompt.map(part => part.text)
    assert.equal(chunks.at(-1), '测试')
    assert.equal(chunks.includes('<fish_memory>\n' + memoryInstructions + '\n</fish_memory>\n\n'), options.expect)
    a.reply(a.prompt, { stopReason: 'end_turn' })
    assert.equal((await a.done).status, 'completed')
  }
})

test('workbench AGENTS.md instructions layer only onto fresh sessions without touching CLI developerInstructions', async t => {
  const workbenchInstructions = '# ChonkyFish Workbench Instructions\nAdditive only.'
  for (const options of [
    { workbenchInstructions, expect: true },
    { workbenchInstructions, sessionId, expect: false },
    { workbenchInstructions, text: '/help', expect: false },
  ]) {
    const f = await openCodex(t, options, codexThread, options.text ? [{ type: 'text', text: options.text }] : undefined)
    assert.equal(f.prompt.params.additionalContext?.fish_instructions?.value, options.expect ? workbenchInstructions : undefined)
    assert.doesNotMatch(Buffer.concat(f.sent).toString(), /developerInstructions/)
    f.reply(f.prompt, { turn: { id: turnId } })
    f.send(codexEnd('completed'))
    assert.equal((await f.done).status, 'completed')
  }
  const resumeHello = { ...acpHello, agentCapabilities: { sessionCapabilities: { resume: {} } } }
  for (const options of [
    { workbenchInstructions, expect: true },
    { workbenchInstructions, sessionId, expect: false },
    { workbenchInstructions, text: '/help', expect: false },
  ]) {
    const a = await openAgy(t, options, resumeHello)
    const chunks = a.prompt.params.prompt.map(part => part.text)
    assert.equal(chunks.at(-1), options.text || '测试')
    assert.equal(chunks.includes('<fish_instructions>\n' + workbenchInstructions + '\n</fish_instructions>\n\n'), options.expect)
    a.reply(a.prompt, { stopReason: 'end_turn' })
    assert.equal((await a.done).status, 'completed')
  }
})

test('FishTask and FishPanel instructions stay available on resumed turns and skip native slash commands', async t => {
  const panelInstructions = 'FishPanel scripts.list'
  const taskInstructions = 'Use "$CHONKYFISH_TASK" list \'{}\' to inspect tasks.'
  for (const options of [{ taskInstructions }, { taskInstructions, sessionId }, { taskInstructions, text: '/help' }]) {
    const f = await openCodex(t, { ...options, panelInstructions }, codexThread, options.text ? [{ type: 'text', text: options.text }] : undefined)
    const expected = options.text?.startsWith('/') ? undefined : taskInstructions
    assert.equal(f.prompt.params.additionalContext?.fish_tasks?.value, expected)
    f.reply(f.prompt, { turn: { id: turnId } })
    f.send(codexEnd('completed'))
    assert.equal((await f.done).status, 'completed')
  }
  const resumeHello = { ...acpHello, agentCapabilities: { sessionCapabilities: { resume: {} } } }
  for (const options of [{ taskInstructions }, { taskInstructions, sessionId }, { taskInstructions, text: '/help' }]) {
    const a = await openAgy(t, { ...options, panelInstructions }, resumeHello)
    const chunks = a.prompt.params.prompt.map(part => part.text)
    const expected = options.text?.startsWith('/') ? false : true
    assert.equal(chunks.includes('<fish_panel>\n' + panelInstructions + '\n</fish_panel>\n\n'), expected)
    assert.equal(chunks.some(chunk => chunk === '<fish_tasks>\n' + taskInstructions + '\n</fish_tasks>\n\n'), expected)
    a.reply(a.prompt, { stopReason: 'end_turn' })
    assert.equal((await a.done).status, 'completed')
  }
})

test('Codex applies explicit reasoning effort to new and resumed turns, leaving CLI defaults unset', async t => {
  for (const options of [{ effort: 'persistent' }, { sessionId, effort: 'xhigh' }, { sessionId, changeModel: true, effort: '' }]) {
    const f = await openCodex(t, { model: 'model-1', ...options })
    assert.equal(f.thread.params.model, options.sessionId && !options.changeModel ? undefined : 'model-1')
    assert(!Object.hasOwn(f.thread.params, 'effort'))
    f.reply(f.prompt, { turn: { id: turnId } })
    f.send(codexEnd('completed'))
    assert.equal((await f.done).status, 'completed')
  }
})

test('Invalid or cross-provider reasoning effort fails before sending input', async t => {
  for (const [provider, effort] of [['codex', 'high\n'], ['codex', {}], ['agy', 'high']]) {
    const f = fixture(t, provider, { effort })
    assert.equal((await f.done).status, 'failed')
    assert.equal(f.sent.length, 0)
  }
})

test('Codex orders split UTF-8 and coalesced frames, scopes events to one turn, never exposes account details', async t => {
  const f = await openCodex(t)
  const delta = codexEvent('item/agentMessage/delta', { itemId: 'a', delta: '你好' })
  const raw = Buffer.from(f.encode(delta))
  const cut = raw.indexOf('你') + 1
  f.child.stdout.write(raw.subarray(0, cut))
  f.child.stdout.write(raw.subarray(cut))
  f.send(
    { id: f.prompt.id, result: { turn: { id: turnId } } },
    codexEvent('item/agentMessage/delta', { itemId: 'a', delta: 'ignore', threadId: 'other' }),
    codexEvent('item/completed', { item: { id: 'a', type: 'agentMessage', text: '你好' } }),
    codexEvent('item/completed', { item: { id: 'b', type: 'agentMessage', text: '！' } }),
    codexEvent('item/started', { item: { id: 'c', type: 'reasoning' } }),
    codexEvent('item/completed', { item: { id: 'c', type: 'reasoning' } }),
    codexEvent('turn/diff/updated', { diff: '+测试' }),
    codexEvent('turn/completed', { turn: { id: 'other', status: 'failed' } }),
    codexEnd('completed'),
  )
  assert.deepEqual(await f.done, { sessionId, status: 'completed' })
  assert.deepEqual(f.events[0], { type: 'session', sessionId })
  assert.deepEqual(f.events.slice(1).map(e => e.text ?? e.status), ['你好', '！', '+测试'])
})

test('Codex streams a command in one row, replaces partial output with the result, and classifies parsed actions', async t => {
  const f = await openCodex(t)
  f.reply(f.prompt, { turn: { id: turnId } })
  const item = { id: 'cmd', type: 'commandExecution', command: "/bin/zsh -lc 'npm test'",
    commandActions: [{ type: 'unknown', command: 'npm test' }] }
  const delta = (delta, itemId = item.id) => codexEvent('item/commandExecution/outputDelta', { itemId, delta })
  const end = item => codexEvent('item/completed', { item })
  f.send(codexEvent('item/started', { item }), delta('正在检查'), delta('…'),
    end({ ...item, status: 'failed', aggregatedOutput: '测试失败', exitCode: 2, durationMs: 175 }),
    delta('late'), end({ ...item, id: 'read', command: 'cat a.md', aggregatedOutput: '正文',
      commandActions: [{ type: 'read', path: cwd + '/a.md' }] }),
    end({ ...item, id: 'search', command: 'rg bug src', commandActions: [{ type: 'search', query: 'bug', path: 'src' }] }),
    end({ ...item, id: 'list', command: 'ls', commandActions: [{ type: 'listFiles', path: null }] }),
    end({ ...item, id: 'mixed', command: 'ls | head', commandActions: [{ type: 'listFiles' }, { type: 'unknown' }] }),
    codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  const rows = f.events.filter(event => event.type === 'step')
  const commands = rows.filter(row => row.id === item.id)
  assert.equal(commands[0].detail, '')
  assert.equal(commands[1].detail, '正在检查')
  assert.deepEqual(commands.at(-1), { type: 'step', kind: 'command', id: 'cmd', title: '执行命令', status: 'failed',
    summary: 'npm test', detail: '测试失败', exitCode: 2, durationMs: 175 })
  assert.deepEqual(rows.slice(-4).map(row => [row.kind, row.summary]), [
    ['read', 'a.md'], ['search', 'bug · src'], ['list', '.'], ['command', 'ls | head'],
  ])
  assert.equal(rows.at(-4).detail, 'cat a.md\n\n正文')
})

test('Codex limits live command buffers, preserving the tail if the final frame omits output', async t => {
  const f = await openCodex(t)
  f.reply(f.prompt, { turn: { id: turnId } })
  const item = { id: 'cmd', type: 'commandExecution', command: 'build', aggregatedOutput: null }
  f.send(codexEvent('item/started', { item, startedAtMs: 100 }),
    codexEvent('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'start' + 'a'.repeat(DESKTOP.work.maxMessageChars) }),
    codexEvent('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'END' }),
    codexEvent('item/completed', { item: { ...item, exitCode: 0 }, completedAtMs: 350 }), codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  const row = f.events.at(-1)
  assert.equal(row.exitCode, 0)
  assert.equal(row.durationMs, 250)
  assert(row.detail.length <= 2 * DESKTOP.work.maxStepChars)
  assert(row.detail.startsWith('start') && row.detail.endsWith('END'))
})

test('Codex projects typed viewed and saved images without provider bytes, URLs or prompt guesses', async t => {
  const f = await openCodex(t)
  f.reply(f.prompt, { turn: { id: turnId } })
  const path = '/var/folders/x/T/图片  1#2%.PNG'
  const item = { type: 'imageView', id: 'read', path }
  f.send(codexEvent('item/started', { item }),
    codexEvent('item/completed', { item }),
    codexEvent('item/completed', { item: { type: 'imageGeneration', id: 'generated', result: 'private', savedPath: '/tmp/art.png' } }),
    codexEvent('item/completed', { item: { type: 'imageGeneration', id: 'prompt', revisedPrompt: '/tmp/not-a-file.png' } }),
    codexEvent('item/completed', { item: { ...item, id: 'remote', path: 'https://example.org/x.png' } }),
    codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  assert.deepEqual(f.events.filter(e => e.type === 'step').map(e => [e.status, e.viewedImagePath]), [
    ['running', path], ['completed', path], ['completed', '/tmp/art.png'], ['completed', undefined], ['completed', undefined],
  ])
  assert(!JSON.stringify(f.events).includes('private'))
})

test('Codex shows only public reasoning summaries, live plans, tool text and search results', async t => {
  const f = await openCodex(t)
  f.reply(f.prompt, { turn: { id: turnId } })
  const reasoning = { id: 'thought', type: 'reasoning', content: ['never-show'] }
  const mcp = { id: 'mcp', type: 'mcpToolCall', server: 'docs', tool: 'lookup',
    arguments: { query: 'show me', apiKey: 'never-show' } }
  const plan = status => codexEvent('turn/plan/updated', { explanation: '执行', plan: [{ step: '检查', status }] })
  f.send(codexEvent('item/started', { item: reasoning }),
    codexEvent('item/reasoning/textDelta', { itemId: 'thought', delta: 'never-show' }),
    codexEvent('item/reasoning/summaryTextDelta', { itemId: 'thought', summaryIndex: 0, delta: '检查代码' }),
    codexEvent('item/completed', { item: { ...reasoning, summary: ['**检查代码**', '已读配置'] } }),
    plan('inProgress'), plan('completed'),
    codexEvent('item/started', { item: mcp }),
    codexEvent('item/mcpToolCall/progress', { itemId: 'mcp', message: '查询中' }),
    codexEvent('item/completed', { item: { ...mcp, result: {
      content: [{ type: 'text', text: '已找到' }, { type: 'image', data: 'never-show' }], _meta: 'never-show',
    } } }),
    codexEvent('item/completed', { item: { type: 'webSearch', id: 'web', query: 'search query',
      results: [{ title: '标题', url: 'https://example.test/' }] } }), codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  const rows = f.events.filter(event => event.type === 'step')
  assert(!JSON.stringify(f.events).includes('never-show'))
  assert.deepEqual(rows.map(row => row.kind), ['reasoning', 'reasoning', 'plan', 'plan', 'mcp', 'mcp', 'mcp', 'web'])
  assert.equal(rows[1].summary, '检查代码')
  assert.match(rows[1].detail, /已读配置/)
  assert.equal(rows[2].id, rows[3].id)
  assert.equal(rows[3].detail, '执行\n- [x] 检查')
  assert.match(rows[5].detail, /查询中/)
  assert.equal(rows[6].summary, 'docs · lookup')
  assert.match(rows[6].detail, /show me[\s\S]*已找到/)
  assert.equal(rows[7].summary, 'search query')
  assert.match(rows[7].detail, /标题\nhttps:\/\/example.test/)
})

test('Codex keeps file patch steps, sends replaceable turn diffs, and falls back only for applied edits', async t => {
  for (const reports of [[], ['first', 'second']]) {
    const f = await openCodex(t)
    f.reply(f.prompt, { turn: { id: turnId } })
    const item = { type: 'fileChange', id: 'edit', changes: [] }
    const changes = [{ path: 'a.txt', kind: { type: 'update' }, diff: '-old\n+new' }]
    f.send(codexEvent('item/started', { item }),
      codexEvent('item/fileChange/patchUpdated', { itemId: 'edit', changes }),
      codexEvent('item/completed', { item: { ...item, status: 'completed' } }),
      codexEvent('item/completed', { item: { ...item, id: 'failed', changes, status: 'declined' } }),
      ...reports.map(diff => codexEvent('turn/diff/updated', { diff })), codexEnd('completed'))
    assert.equal((await f.done).status, 'completed')
    const diffs = f.events.filter(event => event.type === 'diff')
    assert(diffs.every(diff => diff.id === 'turn'))
    assert.deepEqual(diffs.map(diff => diff.text), reports.length ? reports : ['--- a/a.txt\n+++ b/a.txt\n-old\n+new'])
    assert.equal(f.events[3].summary, 'a.txt')
    assert.match(f.events[3].detail, /-old\n\+new/)
  }
})

test('Codex file additions and deletions carry literal contents and absolute paths', async t => {
  const f = await openCodex(t)
  f.reply(f.prompt, { turn: { id: turnId } })
  f.send(codexEvent('item/completed', { item: { id: 'files', type: 'fileChange', changes: [
    { path: cwd + '/new.md', kind: { type: 'add' }, diff: 'added\nline\n' },
    { path: cwd + '/old.md', kind: { type: 'delete' }, diff: 'previous\n' },
  ] } }), codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  const edit = f.events[1]
  assert.equal(edit.summary, 'new.md、old.md')
  assert.match(edit.detail, /--- \/dev\/null\n\+\+\+ b\/new.md\n@@.*\n\+added\n\+line/)
  assert.match(edit.detail, /--- a\/old.md\n\+\+\+ \/dev\/null\n@@.*\n-previous/)
})

test('Codex requests full access on start and resume and respects managed restrictions and local providers', async t => {
  for (const options of [{}, { sessionId }]) {
    for (const sandbox of ['workspaceWrite', 'dangerFullAccess', 'readOnly']) {
      const f = await openCodex(t, options, {
        ...codexThread, modelProvider: 'custom', sandbox: { type: sandbox },
        approvalPolicy: sandbox === 'dangerFullAccess' ? 'never' : 'on-request',
      })
      assert.doesNotMatch(Buffer.concat(f.sent).toString(), /private|account\/|config\/read|dynamicTools|developerInstructions/)
      f.reply(f.prompt, { turn: { id: turnId } })
      f.send(codexEnd('completed'))
      assert.equal((await f.done).status, 'completed')
    }
  }
})

test('Codex admits live child approvals without treating child messages or completion as the parent reply', async t => {
  const approved = []
  const f = await openCodex(t, { approve(q) { approved.push(q); return 'accept' } })
  const command = { turnId: 'child-turn', threadId: 'child', itemId: 'shell', command: 'pwd' }
  const method = 'item/commandExecution/requestApproval'
  const collab = { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child'] }
  f.send(codexEvent('item/started', { item: collab }),
    { method: 'thread/started', params: { thread: { id: 'child', parentThreadId: sessionId, agentNickname: 'Sage' } } },
    { method: 'turn/started', params: { threadId: 'child', turn: { id: 'child-turn' } } })
  f.reply(f.prompt, { turn: { id: turnId } })
  for (const [index, params] of [{ ...command, threadId: 'other' }, { ...command, turnId: 'past' }, command].entries()) {
    f.send(codexEvent(method, params, index))
    assert.equal((await f.take()).result.decision, index === 2 ? 'accept' : 'decline')
  }
  f.send(codexEvent('item/agentMessage/delta', { ...command, delta: 'child-only' }),
    { method: 'turn/completed', params: { threadId: 'child', turn: { id: 'child-turn', status: 'completed' } } },
    codexEvent(method, command, 4))
  assert.equal((await f.take()).result.decision, 'decline')
  assert.equal(approved.length, 1)
  assert.match(approved[0].detail, /子智能体/)
  f.send(codexEvent('item/completed', { item: { ...collab, prompt: '检查排版', model: 'model-1',
    agentsStates: { child: { status: 'completed', message: '无异常' } } } }), codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  assert(f.events.slice(1).every(event => event.type === 'agent' && event.agentId === 'child'))
  assert.equal(f.events.at(-1).name, 'Sage')
  assert.deepEqual(f.events.filter(e => e.message).map(e => [e.message.role, e.message.text]),
    [['user', '检查排版'], ['assistant', '无异常']])
})

const activity = (child, kind = 'started', id = kind + '-' + child, extra = {}) => codexEvent('item/completed', {
  item: { id, type: 'subAgentActivity', kind, agentThreadId: child, agentPath: '/root/' + child, ...extra },
})
const childTurn = (threadId, id, rootTurnId = turnId, items) => ({
  method: items ? 'turn/completed' : 'turn/started',
  params: { threadId, turn: { id, rootTurnId, items, status: items ? 'completed' : 'inProgress' } },
})
const answer = (text, phase = 'final_answer') => ({ type: 'agentMessage', id: 'answer', phase, text })
const childItem = (threadId, turnId, item) => codexEvent('item/completed', { threadId, turnId, item })
const waitForAgents = { type: 'collabAgentToolCall', id: 'wait', tool: 'wait', receiverThreadIds: [], agentsStates: {} }

test('Codex V2 keeps child conversations separate from parent steps, replies and waits', async t => {
  const f = await openCodex(t)
  // One child beats the parent notification and even the turn/start reply.
  f.send(childTurn('alpha', 'a1'), childItem('alpha', 'a1', answer('检查通过', null)),
    childTurn('alpha', 'a1', turnId, []), activity('alpha', 'started', 'spawn', { model: 'model-1' }))
  f.reply(f.prompt, { turn: { id: turnId } })
  f.send(activity('beta'), childTurn('beta', 'b1'),
    codexEvent('item/started', { item: waitForAgents }),
    activity('alpha', 'completed', 'subagent-completed-a1'),
    childItem('beta', 'b1', { type: 'userMessage', id: 'input', content: [
      { type: 'text', text: '检查布局' }, { type: 'image', url: '不应展示图像' },
    ] }),
    childItem('beta', 'b1', { ...answer('处理中', 'commentary'), id: 'progress' }),
    childItem('beta', 'b1', { type: 'commandExecution', id: 'cmd', command: 'pwd',
      aggregatedOutput: 'API_KEY=private', exitCode: 0, durationMs: 9 }),
    childItem('beta', 'b1', { type: 'hookPrompt', id: 'private', fragments: ['不应展示注入'] }),
    childItem('beta', 'b1', { type: 'reasoning', id: 'r', content: ['不应展示推理'] }),
    childItem('beta', 'b1', { ...answer('不应展示拦截内容'), id: 'blocked', moderation: { display: { mode: 'hide' } } }),
    codexEvent('item/agentMessage/delta', { threadId: 'beta', turnId: 'b1', itemId: 'blocked', delta: '不应展示子流' }),
    codexEvent('rawResponseItem/completed', { threadId: 'beta', turnId: 'b1', item: answer('不应展示原始事件') }),
    // Completion and wait can precede the child's final turn snapshot.
    activity('beta', 'completed', 'subagent-completed-b1'),
    codexEvent('item/completed', { item: waitForAgents, startedAtMs: 121, completedAtMs: 124 }),
    childTurn('beta', 'b1', turnId, [answer('修复了布局')]),
    codexEvent('item/completed', { item: answer('父回复') }), codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  assert.equal(f.events.filter(e => e.type === 'step').length, 0)
  const agents = f.events.filter(e => e.type === 'agent')
  assert(agents.every(e => e.nativeTurnId === turnId && e.name === '/root/' + e.agentId))
  const messages = id => agents.filter(e => e.agentId === id && e.message).map(e => e.message)
  assert.deepEqual(messages('alpha').map(m => m.text), ['检查通过'])
  assert.deepEqual(messages('beta').map(m => [m.role, m.text]), [
    ['user', '检查布局'], ['assistant', '处理中'], ['step', 'API_KEY=•••'], ['assistant', '修复了布局'],
  ])
  assert.equal(messages('beta')[2].summary, 'pwd')
  for (const id of ['alpha', 'beta']) assert.equal(agents.findLast(e => e.agentId === id).status, 'completed')
  assert.deepEqual(f.events.filter(e => e.type === 'delta'), [{ type: 'delta', id: 'answer', text: '父回复', phase: 'final_answer' }])
  assert.doesNotMatch(JSON.stringify(f.events), /不应展示/)
})

test('Codex V2 isolates parent turns, child IDs and live approvals on resume', async t => {
  const approved = []
  const f = await openCodex(t, { sessionId, approve(q) { approved.push(q); return 'accept' } })
  f.reply(f.prompt, { turn: { id: turnId } })
  const request = (id, child = 'kid', childTurn = 'current') => codexEvent('item/commandExecution/requestApproval',
    { threadId: child, turnId: childTurn, itemId: 'shell', command: 'pwd' }, id)
  const past = activity('past')
  past.params.turnId = 'prior-parent-turn'
  const other = activity('other')
  other.params.threadId = 'another-parent'
  f.send(past, other, activity('kid'), childTurn('past', 'past-1'), childTurn('other', 'other-1'),
    childItem('past', 'past-1', answer('错误父轮')), childItem('other', 'other-1', answer('错误父线程')),
    childTurn('kid', 'old', 'previous-root'), childItem('kid', 'old', answer('错误根轮')),
    childTurn('kid', 'unverified', null), childItem('kid', 'unverified', answer('错误根关联')),
    request(11, 'kid', 'old'), request(12, 'other', 'other-1'), request(13, 'kid', 'unverified'),
    childTurn('kid', 'current'), childTurn('kid', 'replacement'),
    childItem('kid', 'replacement', answer('错误子轮')), childItem('stranger', 'current', answer('错误子线程')),
    request(14, 'kid', 'replacement'), request(15))
  for (const id of [11, 12, 13, 14, 15]) {
    const reply = await f.take()
    assert.equal(reply.id, id)
    assert.equal(reply.result.decision, id === 15 ? 'accept' : 'decline')
  }
  f.send(childItem('kid', 'current', answer('本轮结果')), childTurn('kid', 'current', turnId, []),
    childItem('kid', 'current', answer('错误过期消息')), childTurn('kid', 'current'), request(16))
  assert.equal((await f.take()).result.decision, 'decline')
  assert.equal(approved.length, 1)
  f.send(activity('kid', 'completed', 'subagent-completed-old'), activity('kid', 'completed', 'subagent-completed-current'),
    activity('kid', 'interacted', 'more'), childTurn('kid', 'next'), childItem('kid', 'current', answer('错误串轮')),
    childItem('kid', 'next', answer('追加结果')), childTurn('kid', 'next', turnId, []),
    activity('kid', 'completed', 'subagent-completed-next'), activity('empty'), childTurn('empty', 'no-answer'),
    childTurn('empty', 'no-answer', turnId, []), codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  const messages = f.events.filter(e => e.type === 'agent' && e.message)
  assert.deepEqual(messages.map(e => [e.agentId, e.message.text]), [['kid', '本轮结果'], ['kid', '追加结果']])
  assert.notEqual(messages[0].message.id, messages[1].message.id)
  assert.equal(f.events.findLast(e => e.agentId === 'empty').status, 'completed')
  assert.doesNotMatch(JSON.stringify(f.events), /错误|started-past|started-other/)
})

test('Codex repeated interacted stays provisional until a root-scoped child turn starts', async t => {
  const events = []
  const rpc = { options:{ cwd }, emit: event => events.push(event) }
  const a = codexAgents(rpc, 'parent', 'root-a')
  const b = codexAgents(rpc, 'parent', 'root-b')
  const interact = id => b.emit({ type:'subAgentActivity', kind:'interacted', id,
    agentThreadId:'retained', agentPath:'/root/review' })
  a.emit({ type:'subAgentActivity', kind:'started', id:'launch-a', agentThreadId:'retained', agentPath:'/root/review' })
  assert.equal(a.matches({ method:'turn/started', params:{ threadId:'retained', turn:{ id:'child-a', rootTurnId:'root-a' } } }), true)
  interact('followup-one')
  interact('followup-two')
  assert.deepEqual(events.map(event => [event.nativeTurnId, event.agentId, event.status]),
    [['root-a', 'retained', 'running']], 'B interactions cannot publish a provisional card on shared transport')

  const staleStart = { method:'turn/started', params:{ threadId:'retained', turn:{ id:'stale-child', rootTurnId:undefined } } }
  assert.equal(b.matches(staleStart), false, 'a rootless child start cannot consume B’s provisional invitation')
  assert.equal(events.length, 1, 'the stale start still creates no card')
  const childStart = { method:'turn/started', params:{ threadId:'retained', turn:{ id:'child-b', rootTurnId:'root-b' } } }
  assert.equal(a.matches(childStart), false, 'A cannot claim B’s child root')
  assert.equal(b.matches(childStart), true)
  assert.deepEqual(events.map(event => [event.nativeTurnId, event.agentId, event.status]), [
    ['root-a', 'retained', 'running'], ['root-b', 'retained', 'running'],
  ], 'B’s confirmed child turn creates its own invocation/card')

  const approval = { method:'item/commandExecution/requestApproval', id:51,
    params:{ threadId:'retained', turnId:'child-b', itemId:'shell', command:'pwd' } }
  assert.equal(a.matches(approval), false)
  assert.equal(b.matches(approval), true, 'B approval is bound to B’s parent interaction and verified turn')

  b.matches({ method:'item/completed', params:{ threadId:'retained', turnId:'child-b', item:answer('B completed') } })
  b.matches({ method:'turn/completed', params:{ threadId:'retained', turn:{ id:'child-b', rootTurnId:'root-b', status:'completed' } } })
  a.matches({ method:'item/completed', params:{ threadId:'retained', turnId:'child-a', item:answer('A completed') } })
  a.matches({ method:'turn/completed', params:{ threadId:'retained', turn:{ id:'child-a', rootTurnId:'root-a', status:'completed' } } })
  assert.deepEqual(events.filter(event => event.type === 'agent').map(event => [event.nativeTurnId, event.status]), [
    ['root-a', 'running'], ['root-b', 'running'], ['root-b', 'running'], ['root-b', 'completed'],
    ['root-a', 'running'], ['root-a', 'completed'],
  ], 'A and B each settle from their own child completion')
  assert.deepEqual(events.filter(event => event.type === 'agent' && event.message).map(event => event.message.text),
    ['B completed', 'A completed'])

  const c = codexAgents(rpc, 'parent', 'root-c')
  const cStart = { method:'turn/started', params:{ threadId:'late-child', turn:{ id:'child-c', rootTurnId:'root-c' } } }
  assert.equal(c.matches(cStart), false, 'child start before parent invitation remains unlinked')
  c.matches({ method:'item/completed', params:{ threadId:'late-child', turnId:'child-c', item:answer('C completed') } })
  c.matches({ method:'turn/completed', params:{ threadId:'late-child', turn:{ id:'child-c', rootTurnId:'root-c', status:'completed' } } })
  assert.equal(events.some(event => event.nativeTurnId === 'root-c'), false)
  c.emit({ type:'subAgentActivity', kind:'interacted', id:'late-followup', agentThreadId:'late-child', agentPath:'/root/late' })
  assert.deepEqual(events.filter(event => event.nativeTurnId === 'root-c').map(event => [event.status, event.message?.text]),
    [['completed', undefined], ['completed', 'C completed']], 'late interaction links and flushes the verified completed child')
})

test('Codex child streams update their own message IDs; repeated snapshots do not duplicate them', async t => {
  const f = await openCodex(t)
  f.reply(f.prompt, { turn: { id: turnId } })
  const ids = { threadId: 'reader', turnId: 'read-1' }
  const tool = { type: 'commandExecution', command: 'pwd', id: 'tool' }
  f.send(activity('reader'), childTurn('reader', 'read-1'),
    codexEvent('item/started', { ...ids, item: tool }),
    childItem('reader', 'read-1', { ...tool, aggregatedOutput: 'project' }),
    codexEvent('item/started', { ...ids, item: answer('') }),
    codexEvent('item/agentMessage/delta', { ...ids, itemId: 'answer', delta: '读取' }),
    childItem('reader', 'read-1', answer('读取完成')),
    childTurn('reader', 'read-1', turnId, [tool, answer('读取完成')]),
    activity('reader', 'completed', 'subagent-completed-read-1'), codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  const messages = f.events.filter(e => e.message).map(e => e.message)
  assert.deepEqual(messages.map(m => m.text), ['', 'project', '读取', '读取完成'])
  assert.equal(messages[0].status, 'running')
  assert.equal(messages[1].status, 'completed')
  assert.equal(messages[0].id, messages[1].id)
  assert.equal(messages[2].id, messages[3].id)
  assert.equal(new Set(messages.map(m => m.id)).size, 2)
})

test('Codex resume and interruption wait for server confirmation, including a completion race', async t => {
  for (const status of ['completed', 'interrupted']) {
    const f = await openCodex(t, { sessionId })
    assert.equal(f.thread.params.threadId, sessionId)
    assert.equal(f.thread.params.excludeTurns, true)
    f.controller.abort()
    f.reply(f.prompt, { turn: { id: turnId } })
    const request = await f.take('turn/interrupt')
    assert.deepEqual(request.params, { threadId: sessionId, turnId })
    f.reply(request, {})
    f.send(codexEnd(status))
    assert.equal((await f.done).status, status === 'completed' ? 'completed' : 'cancelled')
  }
})

test('Codex rejects mismatched session or project and hides provider errors', async t => {
  for (const problem of ['rejected', 'session', 'directory', 'original-directory']) {
    const f = fixture(t, 'codex', { sessionId })
    f.reply(await f.take('initialize'), codexHello)
    await f.take('initialized')
    const req = await f.take('thread/resume')
    if (problem === 'rejected') f.send({ id: req.id, error: { code: -1, message: 'secret' } })
    else {
      f.reply(req, {
        ...codexThread,
        ...(problem === 'session' && { thread: { id: 'other' } }),
        ...(problem === 'directory' && { cwd: '/outside' }),
        ...(problem === 'original-directory' && { thread: { id: sessionId, cwd: '/outside' } }),
      })
    }
    const result = await f.done
    assert.equal(result.status, 'failed')
    assert(!JSON.stringify(result).includes('secret'))
    assert.deepEqual(f.events, [])
  }
})

test('ACP supports resume or load according to capabilities and never acts on replay', async t => {
  for (const method of ['resume', 'load', 'none']) {
    const f = fixture(t, 'agy', { sessionId, model: 'large', changeModel: true })
    const agentCapabilities = method === 'resume' ? { sessionCapabilities: { resume: {} }, loadSession: true }
      : { loadSession: method === 'load' }
    f.reply(await f.take('initialize'), { ...acpHello, agentCapabilities })
    if (method === 'none') {
      assert.equal((await f.done).status, 'failed')
      continue
    }
    const req = await f.take('session/' + method)
    assert.equal(req.params.sessionId, sessionId)
    f.send(textChunk('history'), permission('replayed'))
    assert.equal((await f.take()).error.code, -32601)
    const model = { category: 'model', type: 'select', id: 'picker', currentValue: 'small', options: [{ value: 'large' }] }
    f.reply(req, { configOptions: [model] })
    const change = await f.take('session/set_config_option')
    assert.deepEqual(change.params, { sessionId, configId: 'picker', value: 'large' })
    f.reply(change, { configOptions: [{ ...model, currentValue: 'large' }] })
    const prompt = await f.take('session/prompt')
    f.send(textChunk('live'), acp('session/update', { sessionId: 'other', update: textChunk('wrong').params.update }))
    f.reply(prompt, { stopReason: 'end_turn' })
    assert.deepEqual(await f.done, { status: 'completed', sessionId, model: 'large' })
    assert.deepEqual(f.events.map(e => e.type), ['session', 'delta'])
    assert.equal(f.events[1].text, 'live')
  }
})

const neon = 'gemini-4-neon', carbon = 'gemini-4-carbon', standalone = 'gemini-pro-orchestrator-neon'
function agyConfig(family, level) {
  return [
    { id: 'mode', currentValue: 'default' },
    { id: 'model', type: 'select', currentValue: family,
      options: [neon, carbon, 'gemini-pro-orchestrator', standalone].map(value => ({ value })) },
    ...(level ? [{ id: 'thought_level', type: 'select', currentValue: level,
      options: ['medium', 'high'].map(value => ({ value })) }] : []),
  ]
}

async function modelFixture(t, model, { resume, legacy, changeModel } = {}) {
  const f = fixture(t, 'agy', { model, changeModel, ...(resume && { sessionId }) })
  f.reply(await f.take('initialize'), { ...acpHello, agentCapabilities: { loadSession: true } })
  const models = {
    currentModelId: neon + '-high',
    availableModels: [neon + '-high', neon + '-medium', carbon + '-high', standalone].map(modelId => ({ modelId })),
  }
  f.reply(await f.take(resume ? 'session/load' : 'session/new'), {
    sessionId, ...(!legacy && { configOptions: agyConfig(neon, 'high') }), ...(!resume && { models }),
  })
  return f
}

test('agy 新会话设置模型失败时报告失败步骤，不发送正文或暴露服务端消息', async t => {
  const f = fixture(t, 'agy', { model: neon + '-high' })
  f.reply(await f.take('initialize'), acpHello)
  f.reply(await f.take('session/new'), { sessionId })
  const change = await f.take('session/set_model')
  f.send({ id: change.id, error: { code: -32603, message: 'private' } })
  assert.deepEqual(await f.done, { status: 'failed', error: '设置模型失败（session/set_model，错误码 -32603）。' })
  assert.equal(f.sent.length, 3)
})

test('agy 只在模型配置缺失且 CLI 不识别所选模型时重试，保留可恢复的原会话', async t => {
  const model = neon + '-high'
  const missing = { configOptions: [{ id: 'mode', currentValue: 'default' }] }
  const unknown = 'Unknown model ID: ' + model
  for (const [provider, meta, message, retry] of [
    ['agy', missing, unknown, true],
    ['agy', missing, 'Invalid session ID', false],
    ['agy', missing, 'Unknown model ID: other', false],
    ['agy', { models: { availableModels: [{ modelId: carbon }] } }, unknown, false],
    ['agy', { configOptions: agyConfig(carbon, 'high') }, unknown, false],
    ['cursor', missing, unknown, false],
  ]) {
    const f = fixture(t, provider, { model })
    f.reply(await f.take('initialize'), { ...acpHello, agentCapabilities: { sessionCapabilities: { resume: {} } } })
    f.reply(await f.take('session/new'), { sessionId, ...meta })
    const set = await f.take(meta.configOptions?.some(c => c.id === 'model') ? 'session/set_config_option' : 'session/set_model')
    f.send({ id: set.id, error: { code: -32602, message, data: { details: 'private' } } })
    const result = await f.done
    assert.equal(result.status, 'failed')
    assert.equal(!!result.retrySetup, retry)
    assert.equal(result.resumeSetup, retry ? sessionId : undefined)
    if (retry) assert.match(result.error, /模型配置.*网络/)
    assert.doesNotMatch(result.error, /private|Unknown model ID|Invalid session ID/)
    assert.equal(f.sent.length, 3)
  }
})

test('agy applies an explicit change even when the resume catalog is empty or stale', async t => {
  for (const empty of [true, false]) {
    const model = carbon + '-medium'
    const f = fixture(t, 'agy', { model, sessionId, changeModel: true })
    f.reply(await f.take('initialize'), { ...acpHello, agentCapabilities: { sessionCapabilities: { resume: {} } } })
    const resume = await f.take('session/resume')
    f.reply(resume, empty ? {} : { configOptions: agyConfig(neon,'high'), models: { availableModels: [{modelId:neon}] } })
    const change = await f.take(empty ? 'session/set_model' : 'session/set_config_option')
    assert.equal(change.params.value ?? change.params.modelId, model)
    f.reply(change, {})
    f.reply(await f.take('session/prompt'), { stopReason:'end_turn' })
    assert.equal((await f.done).status, 'completed')
    assert.equal(f.sent.length, 4)
  }
})

test('agy cold resume and load reapply the saved model without any model discovery', async t => {
  const model = neon + '-high'
  for (const configOptions of [undefined, agyConfig(carbon, 'low'), agyConfig(neon, 'high')]) {
    const f = fixture(t, 'agy', { sessionId, model })
    const agentCapabilities = configOptions ? { loadSession: true } : { sessionCapabilities: { resume: {} } }
    f.reply(await f.take('initialize'), { ...acpHello, agentCapabilities })
    f.reply(await f.take(configOptions ? 'session/load' : 'session/resume'), { sessionId, configOptions })
    const set = await f.take(configOptions ? 'session/set_config_option' : 'session/set_model')
    assert.deepEqual(set.params, configOptions ? { sessionId, configId: 'model', value: model } : { sessionId, modelId: model })
    f.reply(set, {})
    f.reply(await f.take('session/prompt'), { stopReason: 'end_turn' })
    assert.deepEqual(await f.done, { status: 'completed', sessionId, model })
    assert.equal(f.sent.length, 4)
  }
})

test('other ACP providers resume without reapplying an unchanged model', async t => {
  for (const provider of ['dsh', 'grok', 'cursor']) {
    for (const load of [false, true]) {
      const f = fixture(t, provider, { sessionId, model: 'saved-high' })
      const agentCapabilities = load ? { loadSession: true } : { sessionCapabilities: { resume: {} } }
      f.reply(await f.take('initialize'), { protocolVersion: 1, agentCapabilities })
      const resume = await f.take(load ? 'session/load' : 'session/resume')
      f.reply(resume, load ? { sessionId, configOptions: agyConfig(neon, 'low') } : {})
      f.reply(await f.take('session/prompt'), { stopReason: 'end_turn' })
      assert.deepEqual(await f.done, { status: 'completed', sessionId, model: 'saved-high' })
      assert.equal(f.sent.length, 3)
    }
  }
})

test('agy leaves the CLI default unset and never copies the reported model into the choice', async t => {
  const f = await modelFixture(t, '')
  f.reply(await f.take('session/prompt'), { stopReason: 'end_turn' })
  assert.deepEqual(await f.done, { status: 'completed', sessionId })
  assert.equal(f.events[0].model, undefined)
})

test('agy confirms combined model IDs across families, thought levels and exact standalone options', async t => {
  for (const [family, level, resume] of [[neon, 'high', false], [neon, 'medium', true], [carbon, 'high', false], [standalone, '', true]]) {
    const model = level ? family + '-' + level : family
    const f = await modelFixture(t, model, { resume, changeModel: resume })
    const change = await f.take('session/set_config_option')
    assert.deepEqual(change.params, { sessionId, configId: 'model', value: model })
    f.reply(change, { configOptions: agyConfig(family, level) })
    f.reply(await f.take('session/prompt'), { stopReason: 'end_turn' })
    assert.deepEqual(await f.done, { status: 'completed', sessionId, model })
    assert.equal(f.events[0].model, model)
  }
})

test('agy can resume a standalone model with no thought levels and switch to another family with a level', async t => {
  const model = neon + '-high'
  const f = fixture(t, 'agy', { sessionId, model, changeModel: true })
  f.reply(await f.take('initialize'), { ...acpHello, agentCapabilities: { sessionCapabilities: { resume: {} } } })
  f.reply(await f.take('session/resume'), { configOptions: agyConfig(standalone) })
  const change = await f.take('session/set_config_option')
  assert.equal(change.params.value, model)
  f.reply(change, { configOptions: agyConfig(neon, 'high') })
  f.reply(await f.take('session/prompt'), { stopReason: 'end_turn' })
  assert.deepEqual(await f.done, { status: 'completed', sessionId, model })
})

test('agy leaves native permission modes intact before and after a model selection', async t => {
  for (const mode of ['auto', 'accept-edits', 'plan']) {
    const f = fixture(t, 'agy', { model: carbon + '-high' })
    f.reply(await f.take('initialize'), acpHello)
    f.reply(await f.take('session/new'), { sessionId, modes: { currentModeId: mode }, configOptions: agyConfig(neon, 'high').slice(1) })
    const change = await f.take('session/set_config_option')
    assert.deepEqual(change.params, { sessionId, configId: 'model', value: carbon + '-high' })
    const configOptions = agyConfig(carbon, 'high')
    configOptions[0].currentValue = mode
    f.reply(change, { configOptions })
    const prompt = await f.take('session/prompt')
    assert.deepEqual(prompt.params.prompt, [{ type: 'text', text: '测试' }])
    f.reply(prompt, { stopReason: 'end_turn' })
    assert.equal((await f.done).status, 'completed')
  }
})

test('agy trusts a successful model change even when the echoed menu is stale', async t => {
  for (const problem of ['wrong', 'missing', 'conflict']) {
    const f = await modelFixture(t, carbon + '-high')
    const change = await f.take('session/set_config_option')
    const configOptions = agyConfig(carbon, problem === 'missing' ? '' : problem === 'wrong' ? 'medium' : 'high')
    f.reply(change, { configOptions, ...(problem === 'conflict' && { models: { currentModelId: neon + '-high' } }) })
    f.reply(await f.take('session/prompt'), { stopReason: 'end_turn' })
    assert.deepEqual(await f.done, { status: 'completed', sessionId, model: carbon + '-high' })
  }
})

test('legacy agy accepts a successful set_model with or without a stale echo', async t => {
  const model = carbon + '-high'
  for (const mismatch of [true, false]) {
    const f = await modelFixture(t, model, { legacy: true })
    const change = await f.take('session/set_model')
    assert.deepEqual(change.params, { sessionId, modelId: model })
    f.reply(change, mismatch ? { models: { currentModelId: neon + '-high' } } : {})
    f.reply(await f.take('session/prompt'), { stopReason: 'end_turn' })
    assert.deepEqual(await f.done, { status: 'completed', sessionId, model })
  }
})

test('ACP passes command, file and external tool permission choices back to the native CLI', async t => {
  const prompts = [], answers = ['yes', 'always', 'never', 'no']
  const f = await openAgy(t, {
    approve(p) { prompts.push(p); return answers[p.id] },
  })
  const call = { toolCallId: 'tc-1', kind: 'execute', title: '执行命令', rawInput: { CommandLine: 'git status' } }
  f.send(update({ sessionUpdate: 'tool_call', ...call }))
  const request = permission(0)
  request.params.toolCall = { toolCallId: call.toolCallId }
  f.send(request)
  assert.equal((await f.take()).result.outcome.optionId, 'yes')
  assert.match(prompts[0].detail, /git status/)
  assert.deepEqual(prompts[0].options.map(o => o.id), ['yes', 'no', 'always', 'never'])
  assert.match(prompts[0].options[2].label, /Always allow for this directory/)
  f.send(update({ sessionUpdate: 'tool_call_update', toolCallId: call.toolCallId, status: 'completed' }))
  for (const [index, kind] of ['read', 'fetch', 'other'].entries()) {
    const req = permission(index + 1, kind)
    req.params.toolCall = { toolCallId: kind, kind, title: kind, locations: [{ path: '/outside/notes.md' }] }
    f.send(req)
    assert.equal((await f.take()).result.outcome.optionId, answers[index + 1])
    assert.match(prompts[index + 1].detail, /outside\/notes.md/)
  }
  f.reply(f.prompt, { stopReason: 'end_turn' })
  assert.equal((await f.done).status, 'completed')
})

test('ACP never authorizes a stale, ambiguous, unavailable or unselected permission', async t => {
  const prompts = []
  const f = await openAgy(t, { approve(p) { prompts.push(p); return 'invalid' } })
  f.send(update({ sessionUpdate: 'tool_call', toolCallId: 'finished', status: 'completed' }))
  for (const test of ['wrong-session', 'duplicate', 'no-details', 'finished', 'hidden-scope', 'bad-choice']) {
    const req = permission(test)
    if (test === 'wrong-session') req.params.sessionId = 'old'
    if (test === 'duplicate') req.params.options[1].optionId = 'yes'
    if (test === 'no-details') req.params.toolCall = { toolCallId: 'tc' }
    if (test === 'finished') req.params.toolCall.toolCallId = 'finished'
    if (test === 'hidden-scope') req.params.options[2].name = 'scope\u202efile'
    f.send(req)
    assert.deepEqual((await f.take()).result.outcome, { outcome: 'cancelled' })
  }
  assert.equal(prompts.length, 1)
  f.reply(f.prompt, { stopReason: 'end_turn' })
  assert.equal((await f.done).status, 'completed')
})

test('ACP renders edit diffs but never replays them or offers a client file or terminal service', async t => {
  const calls = [], prompts = []
  const f = await openAgy(t, {
    approve(p) { prompts.push(p); return 'yes' },
    fileTool(name) { calls.push(name) },
  })
  assert.deepEqual(f.prompt.params.prompt, [{ type: 'text', text: '测试' }])
  const diff = { type: 'diff', path: cwd + '/a.md', oldText: 'a', newText: 'b' }
  f.send(textChunk(JSON.stringify(diff)), update({ sessionUpdate: 'tool_call', toolCallId: 'tc-1', kind: 'edit', content: [diff] }))
  f.send(permission(1, 'edit'))
  assert.equal((await f.take()).result.outcome.optionId, 'yes')
  assert.match(prompts[0].detail, /\+b/)
  for (const method of ['fs/read_text_file', 'fs/write_text_file', 'terminal/create']) {
    f.send(acp(method, { path: diff.path, content: 'b' }, method))
    assert.equal((await f.take()).error.code, -32601)
  }
  f.send(update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' }))
  f.reply(f.prompt, { stopReason: 'end_turn' })
  assert.equal((await f.done).status, 'completed')
  assert.deepEqual(calls, [])
  assert.equal(f.events.filter(e => e.type === 'diff').length, 1)
  assert.deepEqual(f.events.filter(e => e.type === 'step').map(e => e.status), ['running', 'completed'])
})

test('ACP cancellation closes pending permissions exactly once and never treats an exit as success', async t => {
  const started = Promise.withResolvers(), choice = Promise.withResolvers()
  const f = await openAgy(t, { approve() { started.resolve(); return choice.promise } })
  f.send(permission('req'))
  await started.promise
  f.controller.abort()
  assert.deepEqual((await f.take()).result, { outcome: { outcome: 'cancelled' } })
  await f.take('session/cancel')
  choice.resolve('yes')
  f.reply(f.prompt, { stopReason: 'cancelled' })
  assert.equal((await f.done).status, 'cancelled')

  const g = await openAgy(t)
  g.child.stdout.end()
  assert.equal((await g.done).status, 'unknown')
})

test('ACP uses the prompt result even when an earlier tool failed', async t => {
  for (const [stopReason, expected] of [['end_turn', 'completed'], ['refusal', 'failed'], ['cancelled', 'cancelled']]) {
    const f = await openAgy(t)
    f.send(
      update({ sessionUpdate: 'tool_call', toolCallId: 'first', kind: 'execute', status: 'failed' }),
      update({ sessionUpdate: 'tool_call', toolCallId: 'retry', kind: 'execute', status: 'completed' }),
      textChunk('已重试'),
    )
    f.reply(f.prompt, { stopReason })
    assert.equal((await f.done).status, expected)
    assert.deepEqual(f.events.filter(e => e.type === 'step').map(e => e.status), ['failed', 'completed'])
  }
})

test('ACP cannot report success after truncation, refusal, unsupported stop or active tools', async t => {
  for (const reason of ['max_tokens', 'max_turn_requests', 'refusal', 'unsupported', 'in_progress']) {
    const f = await openAgy(t)
    const tool = reason === 'in_progress'
    if (tool) f.send(update({ sessionUpdate: 'tool_call', toolCallId: 'task', kind: 'edit', status: reason }))
    f.reply(f.prompt, { stopReason: tool ? 'end_turn' : reason })
    assert.equal((await f.done).status, ['unsupported', 'in_progress'].includes(reason) ? 'unknown' : 'failed')
  }
})

test('Protocol rejects invalid provider, session path, malformed UTF-8, oversized frames and duplicate IDs', async t => {
  for (const options of [{ provider: 'other' }, { sessionId: '/history/path' }, { sessionId: '..' }, { sessionId: false }]) {
    const f = fixture(t, 'codex', options)
    assert.equal((await f.done).status, 'failed')
    assert.equal(f.sent.length, 0)
  }
  for (const bytes of [Buffer.from([0xff, 0x0a]), Buffer.alloc(DESKTOP.work.maxFrameBytes + 1, 0x61)]) {
    const f = fixture(t, 'agy')
    await f.take('initialize')
    f.child.stdout.write(bytes)
    assert.equal((await f.done).status, 'failed')
  }
  const f = await openAgy(t)
  f.send(permission('same'))
  await f.take()
  f.send(permission('same'))
  assert.equal((await f.done).status, 'unknown')
})

test('Codex model rejection offers a manual model change without leaking or replaying the prompt', async t => {
  const body = JSON.stringify({ type: 'error', status: 400, error: {
    type: 'invalid_request_error', code: 'model_not_found', subreason: 'model_not_in_accessible_catalog', message: 'secret',
  } })
  const first = await openCodex(t)
  first.reply(first.prompt, { turn: { id: turnId } })
  first.send(codexEvent('turn/completed', {
    turn: { id: turnId, status: 'failed', error: { codexErrorInfo: 'other', message: body } },
  }))
  const resumed = await openCodex(t, { sessionId })
  resumed.send({ id: resumed.prompt.id, error: { code: -32603, data: { code: 'model_not_found', message: 'secret' } } })
  for (const f of [first, resumed]) {
    const result = await f.done
    assert.equal(result.status, 'failed')
    assert.match(result.error, /模型.*重试/)
    assert.doesNotMatch(result.error, /登录|secret/)
    assert.equal(f.sent.filter(line => JSON.parse(line).method === 'turn/start').length, 1)
  }
  const malformed = await openCodex(t)
  malformed.send({ id: malformed.prompt.id, error: { message: '{secret model_not_found' } })
  assert.doesNotMatch((await malformed.done).error, /选择模型|secret/)
})

test('A confirmed authentication failure is actionable without forwarding the provider error body', async t => {
  const f = await openCodex(t)
  f.reply(f.prompt, { turn: { id: turnId } })
  f.send(codexEvent('turn/completed', {
    turn: { id: turnId, status: 'failed', error: { codexErrorInfo: 'unauthorized', message: 'secret' } },
  }))
  const g = await openAgy(t)
  g.send({ id: g.prompt.id, error: { code: -32000, message: 'secret' } })
  for (const result of [await f.done, await g.done]) {
    assert.equal(result.status, 'failed')
    assert.match(result.error, /本机 CLI.*登录/)
    assert(!JSON.stringify(result).includes('secret'))
  }
})

test('Abort before a prompt produces no session and a disconnect invalidates the pending edit', async t => {
  const init = fixture(t, 'codex')
  await init.take('initialize')
  init.controller.abort()
  assert.deepEqual(await init.done, { status: 'cancelled' })
  assert.deepEqual(init.events, [])

  const started = Promise.withResolvers(), answer = Promise.withResolvers()
  const f = await openCodex(t, {
    async approve() { started.resolve(); await answer.promise; return 'accept' },
  })
  f.reply(f.prompt, { turn: { id: turnId } })
  f.send(codexEvent('item/fileChange/requestApproval', { itemId: 'edit-1' }, 42))
  await started.promise
  f.child.stdout.end()
  assert.equal((await f.done).status, 'unknown')
  answer.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert(!f.sent.some(line => JSON.parse(line).id === 42))
})

test('ACP validates working directory, protocol and session before prompting', async t => {
  for (const problem of ['cwd', 'protocol', 'session']) {
    const f = fixture(t, 'agy', { model: 'required' })
    f.reply(await f.take('initialize'), { ...acpHello, protocolVersion: problem === 'protocol' ? 2 : 1 })
    if (problem !== 'protocol') {
      f.reply(await f.take('session/new'), {
        sessionId: problem === 'session' ? '../../unsafe' : sessionId,
        cwd: problem === 'cwd' ? '/another/project' : cwd,
        models: { currentModelId: 'required', availableModels: [] },
      })
    }
    assert.equal((await f.done).status, 'failed')
    assert.equal(f.events.length, 0)
  }
})

test('agy 模型错误分片到达也能识别，包含错误示例的正常回复仍算成功', async t => {
  const message = '⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M800: model not found'
  for (const quote of ['', '例如 ']) {
    const f = await openAgy(t)
    f.send(textChunk(quote + message.slice(0, 20)), textChunk(message.slice(20)))
    f.reply(f.prompt, { stopReason: 'end_turn' })
    const result = await f.done
    assert.equal(result.status, 'completed')
    assert.equal(!!result.retrySuggested, !quote)
    assert(!result.retrySetup)
  }
})

test('按要求逐字复述 AGY 报错不触发失败或重试', async t => {
  const message = '⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found'
  const f = await openAgy(t, { text: '请复述 ' + message })
  f.send(textChunk(message))
  f.reply(f.prompt, { stopReason: 'end_turn' })
  const result = await f.done
  assert.equal(result.status, 'completed')
  assert(!result.retrySuggested)
})

test('五种 CLI 启动期间的临时网络异常可重试，正文提交后的响应失败不会重发', async t => {
  for (const provider of ['codex', 'agy', 'dsh', 'grok', 'cursor']) {
    const f = fixture(t, provider)
    const init = await f.take('initialize')
    f.send({ id: init.id, error: { code: -32603, message: 'private', data: { httpStatus: 503 } } })
    const result = await f.done
    assert.equal(result.status, 'failed')
    assert.equal(result.retrySetup, true)
    assert(!result.error.includes('private'))
  }
  const f = await openAgy(t)
  f.send({ id: f.prompt.id, error: { code: -32603, message: 'ECONNRESET' } })
  const result = await f.done
  assert.equal(result.status, 'failed')
  assert(!result.retrySetup)
})

test('所有 CLI 握手后直接创建会话，拒绝时只显示请求方法和错误码', async t => {
  for (const provider of ['codex', 'agy', 'dsh', 'grok', 'cursor']) {
    const f = fixture(t, provider)
    const codex = provider === 'codex'
    f.reply(await f.take('initialize'), codex ? codexHello : { protocolVersion: 1, agentCapabilities: {} })
    if (codex) await f.take('initialized')
    const method = codex ? 'thread/start' : 'session/new'
    const request = await f.take(method)
    f.send({ id: request.id, error: { code: -32602, message: 'secret', data: { token: 'private' } } })
    const result = await f.done
    assert.equal(result.status, 'failed')
    assert.match(result.error, new RegExp(method + '.*-32602'))
    assert.doesNotMatch(result.error, /secret|private|登录/)
    assert.deepEqual(f.events, [])
  }
})

test('Codex steer binds to confirmed parent, accepts receipt before ACK once and handles rejection', async t => {
  const ready = Promise.withResolvers()
  const f = await openCodex(t, { onSteerReady: ready.resolve })
  f.reply(f.prompt, { turn: { id: turnId } })
  const steer = await ready.promise
  steer('input1', '再检查一下')
  const first = await f.take('turn/steer')
  assert.deepEqual(first.params, { threadId: sessionId, expectedTurnId: turnId, clientUserMessageId: 'input1',
    input: [{ type: 'text', text: '再检查一下' }] })
  const item = { type: 'userMessage', clientId: 'input1' }
  f.send(codexEvent('item/started', { item, threadId: 'other' }), codexEvent('item/completed', { item, turnId: 'old' }),
    codexEvent('item/agentMessage/delta', { itemId: 'm', delta: '先前' }),
    codexEvent('item/started', { item }), codexEvent('item/completed', { item }))
  f.reply(first, { turnId })
  steer('input2', '被拒绝')
  steer('input3', '仅收到 ACK')
  const second = await f.take('turn/steer')
  f.send({ id: second.id, error: { code: -32600 } })
  f.reply(await f.take('turn/steer'), { turnId })
  f.send(codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  assert.deepEqual(f.events.slice(1), [
    { type: 'delta', id: 'm', text: '先前' }, { type: 'steered', id: 'input1' }, { type: 'steerFailed', id: 'input2' },
  ])
})

const modernAgy = { ...acpHello, agentInfo: { ...acpHello.agentInfo, version: '1.5.30' } }
test('agy publishes the last analysis chunk during a pause, before tools or a final reply', { timeout: 3000 }, async t => {
  const visible = Promise.withResolvers()
  const rows = []
  const f = await openAgy(t, { onEvent(event) {
    if (event.kind !== 'reasoning') return
    rows.push(event)
    if (event.detail === '检查文件') visible.resolve()
  } }, modernAgy)
  const chunk = text => update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } })
  f.send(chunk('检查'), chunk('文件'))
  await visible.promise
  assert.equal(rows.at(-1).status, 'running')
  f.reply(f.prompt, { stopReason: 'end_turn' })
  assert.equal((await f.done).status, 'completed')
  assert.equal(rows.at(-1).status, 'completed')
  assert.equal(new Set(rows.map(row => row.id)).size, 1)
})

for (const reverse of [false, true]) test('agy steers on the same session across usage_update, reverse=' + reverse, async t => {
  let steer
  const f = await openAgy(t, { onSteerReady: fn => { steer = fn } }, modernAgy)
  f.send(textChunk('之前'))
  steer('input', '补充')
  const extra = await f.take('session/prompt')
  assert.deepEqual(extra.params, { sessionId, prompt: [{ type: 'text', text: '补充' }] })
  f.send(textChunk('还有'), update({ sessionUpdate: 'usage_update' }))
  f.reply(reverse ? extra : f.prompt, { stopReason: 'end_turn' })
  f.send(textChunk('之后'))
  f.reply(reverse ? f.prompt : extra, { stopReason: 'end_turn' })
  assert.equal((await f.done).status, 'completed')
  assert.deepEqual(f.events.slice(1), [
    { type: 'delta', id: 1, text: '之前' }, { type: 'delta', id: 1, text: '还有' }, { type: 'steered', id: 'input' },
    { type: 'delta', id: 2, text: '之后' },
  ])
})

test('agy rejects a follow-up without killing the original turn, older versions only queue', async t => {
  let steer
  const opts = { onSteerReady: fn => { steer = fn } }
  const f = await openAgy(t, opts, modernAgy)
  steer('input', '补充')
  const extra = await f.take('session/prompt')
  f.send({ id: extra.id, error: { code: -32600 } }, textChunk('原回复'))
  f.reply(f.prompt, { stopReason: 'end_turn' })
  assert.equal((await f.done).status, 'completed')
  assert.deepEqual(f.events.slice(1), [{ type: 'steerFailed', id: 'input' }, { type: 'delta', id: 1, text: '原回复' }])
  const legacy = await openAgy(t, opts, { ...acpHello, agentInfo: { version: '1.4.9' } })
  assert.equal(steer, null)
  legacy.reply(legacy.prompt, { stopReason: 'end_turn' })
  assert.equal((await legacy.done).status, 'completed')
})

test('Codex 与 ACP 只发送显式引用的议题编号和工具用法，普通插话不重复引用', async t => {
  const issue = { id: 24, title: '搜索' }
  const text = encodeDraft('比较', [], undefined, undefined, issue)
  assert.deepEqual(decodeDraft(text), { text: '比较', files: [], issue })
  assert.equal(draftSummary(encodeDraft('', [], undefined, undefined, issue)), '#24 搜索')
  const block = text => ({ type: 'text', text })
  assert.deepEqual(promptBlocks('#24', 'codex'), [block('#24')])
  assert.throws(() => promptBlocks(text, 'codex'), /议题/)
  assert.throws(() => promptBlocks(text, 'agy', { issueTool: true, checkIssue() { throw new Error() } }), /停用/)
  for (const codex of [true, false]) {
    const ready = Promise.withResolvers()
    const options = { text, issueTool: true, checkIssue: id => assert.equal(id, 24), attachments: false, onSteerReady: ready.resolve }
    const expected = [block('比较'), block(issuePrompt(24))]
    assert.match(expected[1].text, process.platform === 'win32'
      ? /& \$env:CHONKYFISH_NODE \$env:CHONKYFISH_ISSUE read 24/ : /"\$CHONKYFISH_ISSUE" read 24/)
    assert.doesNotMatch(expected[1].text, /搜索/)
    const f = codex ? await openCodex(t, options, codexThread, expected) : await openAgy(t, options, modernAgy, expected)
    if (codex) f.reply(f.prompt, { turn: { id: turnId } })
    const steer = await ready.promise
    steer('plain', '普通插话')
    steer('ref', text)
    for (const blocks of [[block('普通插话')], expected]) {
      const extra = await f.take(codex ? 'turn/steer' : 'session/prompt')
      assert.deepEqual(codex ? extra.params.input : extra.params.prompt, blocks)
      f.reply(extra, codex ? { turnId } : { stopReason: 'end_turn' })
    }
    if (codex) f.send(codexEnd('completed'))
    else f.reply(f.prompt, { stopReason: 'end_turn' })
    assert.equal((await f.done).status, 'completed')
  }
})

test('composer distinguishes typed paths from explicit references and carries them through start and steer', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-attachments-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, '截图 #1.png')
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII='
  writeFileSync(path, Buffer.from(data, 'base64'))
  const files = [{ kind: 'image', path }, { kind: 'file', path: '/tmp/需求 1.md' }, { kind: 'skill', path: '/skills/review/SKILL.md' }]
  const text = encodeDraft('比较', files)
  assert.deepEqual(decodeDraft(text), { text: '比较', files })
  assert.deepEqual(decodeDraft(encodeDraft(text, [])).files, [])
  assert.equal(draftSummary(encodeDraft('', [files[0]])), '截图 #1.png')
  assert.throws(() => promptBlocks(text, 'codex', { attachments: false }))
  const plain = { type: 'text', text: '比较\n\n附件与引用（本机路径）\n' + path + '\n/tmp/需求 1.md\n使用技能 $review /skills/review/SKILL.md' }
  assert.deepEqual(promptBlocks(text, 'agy'), [plain])
  const codex = [plain, { type: 'localImage', path }, { type: 'skill', name: 'review', path: files[2].path }]
  const ready = Promise.withResolvers()
  const f = await openCodex(t, { text, onSteerReady: ready.resolve }, codexThread, codex)
  f.reply(f.prompt, { turn: { id: turnId } })
  const steer = await ready.promise
  steer('extra', text)
  const extra = await f.take('turn/steer')
  assert.deepEqual(extra.params.input, codex)
  f.reply(extra, { turnId })
  f.send(codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  const agy = [plain, { type: 'image', mimeType: 'image/png', data }]
  let append
  const g = await openAgy(t, { text, onSteerReady: fn => { append = fn } },
    { ...modernAgy, agentCapabilities: { promptCapabilities: { image: true } } }, agy)
  append('extra', text)
  const more = await g.take('session/prompt')
  assert.deepEqual(more.params.prompt, agy)
  g.reply(more, { stopReason: 'end_turn' })
  g.reply(g.prompt, { stopReason: 'end_turn' })
  assert.equal((await g.done).status, 'completed')
  writeFileSync(path, 'plain file, not an image')
  assert.deepEqual(promptBlocks(text, 'agy', { images: true }), [plain])
})

for (const early of [false,true]) test('Codex compact/start pairs the ACK with turn/started, early=' + early, async t => {
  const usage = []
  const f = await openCodex(t, { sessionId, text: '/compact', onUsage: value => usage.push(value) })
  const started = codexEvent('turn/started', { turn: { id: turnId } })
  const ack = { id: f.prompt.id, result: {} }
  const item = { id: 'compact-1', type: 'contextCompaction' }
  const tokens = { last:{totalTokens:230}, total:{totalTokens:123456}, modelContextWindow:65536 }
  f.send(...(early ? [started,ack] : [ack,started]),
    codexEvent('item/started', { item }),
    codexEvent('item/completed', { item, threadId:'unrelated' }),
    codexEvent('item/completed', { item }),
    codexEvent('thread/tokenUsage/updated', { tokenUsage:tokens }), codexEnd('completed'))
  assert.equal((await f.done).status,'completed')
  assert.deepEqual(f.events.filter(e=>e.kind==='compaction').map(e=>[e.id,e.status]),[
    ['compact-1','running'],['compact-1','completed']])
  assert.deepEqual(usage,[{ used:230, size:65536, total:123456 }])
})

test('agy only consumes current-session compaction summaries and native window sizes', async t => {
  const usage = []
  const f = await openAgy(t, { onUsage: value => usage.push(value) })
  const event = { sessionUpdate:'compaction_update', compactionId:'c-1' }
  const chunk = { ...event, sessionUpdate:'compaction_summary_chunk', content:{ type:'text', text:'摘要' } }
  f.send(update({ ...event, status:'in_progress' }), update(chunk),
    acp('session/update', { sessionId:'other', update:chunk }),
    update({ ...event, status:'completed' }), update({ sessionUpdate:'usage_update',used:330,size:32000 }))
  f.reply(f.prompt,{stopReason:'end_turn'})
  assert.equal((await f.done).status,'completed')
  const rows = f.events.filter(e=>e.kind==='compaction')
  assert.deepEqual(rows.map(e=>[e.status,e.detail]),[['running',''],['running','摘要'],['completed','摘要']])
  assert.equal(new Set(rows.map(e=>e.id)).size,1)
  assert.deepEqual(usage,[{ used:330, size:32000 }])
})

test('only restore trusted application context after the compacted turn ends',async t=>{
  const f = await openCodex(t,{visualInstructions:'visual',browserInstructions:'browser'})
  f.reply(f.prompt,{turn:{id:turnId}})
  f.send(codexEvent('item/completed',{item:{id:'c',type:'contextCompaction'}}),codexEnd('completed'))
  assert.equal((await f.done).status,'completed')
  const restore = f.sent.map(line=>JSON.parse(line)).find(m=>m.method==='thread/inject_items')
  assert.equal(restore.params.threadId,sessionId)
  assert.deepEqual(restore.params.items.map(i=>[i.role,i.content[0].text]),[
    ['developer','<fish_visual>visual</fish_visual>'],['developer','<fish_browser>browser</fish_browser>']])
})

for (const supported of [false,true]) test('agy forwards compact regardless of the command list '+supported,async t=>{
  const f = fixture(t,'agy',{sessionId,text:'/compact'})
  f.reply(await f.take('initialize'),{...acpHello,agentCapabilities:{loadSession:true}})
  const load = await f.take('session/load')
  f.send(update({sessionUpdate:'available_commands_update',availableCommands:supported?[{name:'compact'}]:[]}))
  f.reply(load,{sessionId})
  const request = await f.take('session/prompt')
  assert.deepEqual(request.params.prompt,[{type:'text',text:'/compact'}])
  f.reply(request,{stopReason:'end_turn'})
  assert.equal((await f.done).status,'completed')
})

test('DSH starts without a model menu and forwards a saved official model to the CLI', async t => {
  for (const model of ['', 'deepseek-v4-flash']) {
    const f = fixture(t, 'dsh', { model })
    f.reply(await f.take('initialize'), { protocolVersion: 1, agentInfo: { name: 'renamed-server' } })
    f.reply(await f.take('session/new'), { sessionId, configOptions: [{ id: 'model', options: [] }] })
    if (model) {
      const change = await f.take('session/set_config_option')
      assert.equal(change.params.value, JSON.stringify(['deepseek-official', model]))
      f.reply(change, {})
    }
    f.reply(await f.take('session/prompt'), { stopReason: 'end_turn' })
    assert.equal((await f.done).status, 'completed')
  }
})

for (const driver of ['dsh','grok','cursor']) {
  test(driver + ' ACP uses the selected workspace, native authentication, an explicit model and resume', async t => {
    const model = driver === 'dsh' ? 'deepseek-v4-flash' : driver === 'cursor' ? 'composer-2' : 'grok-4.6'
    const value = driver === 'dsh' ? JSON.stringify(['deepseek-official',model]) : model
    const menu = currentValue => [{ id:'model', category:'model', currentValue, options:[{ group:'official', options:[{ value,name:model }] }] }]
    for (const resume of [false,true]) {
      const f = fixture(t,driver,{model,changeModel:resume,runtime:{env:{XAI_API_KEY:''}},...(resume && {sessionId})})
      f.reply(await f.take('initialize'), {protocolVersion:1,agentInfo:{name:driver==='dsh'?'deepseek-harness-acp':driver},
        agentCapabilities:driver === 'cursor' ? {loadSession:true} : {sessionCapabilities:{resume:{}}}})
      if (driver !== 'dsh' && !resume) {
        const first = await f.take('session/new')
        f.send({id:first.id,error:{code:-32000,message:'auth required'}})
        const auth = await f.take('authenticate')
        assert.equal(auth.params.methodId,driver === 'cursor' ? 'cursor_login' : 'cached_token')
        f.reply(auth,{})
      }
      const open = await f.take(resume ? (driver === 'cursor' ? 'session/load' : 'session/resume') : 'session/new')
      assert.deepEqual(open.params,{cwd,mcpServers:[],...(resume && {sessionId})})
      f.reply(open,{sessionId,configOptions:menu('another')})
      const change = await f.take('session/set_config_option')
      assert.equal(change.params.value,value)
      f.reply(change,{configOptions:menu(value)})
      const prompt = await f.take('session/prompt')
      assert.equal(prompt.params.sessionId,sessionId)
      f.send(textChunk('测试完成'))
      f.reply(prompt,{stopReason:'end_turn'})
      assert.equal((await f.done).status,'completed')
      assert.ok(f.events.some(e=>e.type==='session' && e.model===model && e.sessionId===sessionId))
    }
  })
}

test('Codex 验证原生分叉边界，失败时按预算交接，空间不足时不发送', async t => {
  for (const mode of ['native', 'ignored', 'failed', 'no-budget']) {
    const ids = []
    let fallback = false, native = false
    const f = fixture(t, 'codex', {
      fork: { sessionId: 'source', nativeId: 'cut' }, handoff: 'context',
      ...(['native','no-budget'].includes(mode) && { handoff:'', handoffError:'上下文不足' }),
      onNativeFork: () => { native = true },
      onNativeTurn: id => ids.push(id), onHandoff: () => { fallback = true },
    })
    f.reply(await f.take('initialize'), codexHello)
    await f.take('initialized')
    const fork = await f.take('thread/fork')
    assert.deepEqual(fork.params, {
      threadId: 'source', lastTurnId: 'cut', excludeTurns: true, cwd, ...codexAccess,
    })
    if (mode === 'failed') f.send({ id: fork.id, error: { code: -32601, message: 'unsupported' } })
    else {
      const result = mode === 'native' ? codexThread : { ...codexThread, thread: { id: 'rejected', cwd } }
      f.reply(fork, result)
      const tip = await f.take('thread/turns/list')
      assert.deepEqual(tip.params, { threadId: result.thread.id, sortDirection: 'desc', limit: 1, itemsView: 'notLoaded' })
      f.reply(tip, { data: [{ id: mode === 'native' ? 'cut' : 'later' }] })
    }
    if (mode === 'no-budget') {
      const result = await f.done
      assert.equal(result.status, 'failed')
      assert.match(result.error, /上下文不足/)
      assert(!native && !fallback)
      continue
    }
    if (mode !== 'native') f.reply(await f.take('thread/start'), codexThread)
    const prompt = await f.take('turn/start')
    assert.equal(prompt.params.threadId, sessionId)
    assert.deepEqual(prompt.params.input.map(block => block.text), mode === 'native' ? ['测试'] : ['context\n\nUser message:\n', '测试'])
    f.reply(prompt, { turn: { id: turnId } })
    f.send(codexEnd('completed'))
    assert.equal((await f.done).status, 'completed')
    assert.equal(fallback, mode !== 'native')
    assert.equal(native, mode === 'native')
    assert.deepEqual(ids, [turnId])
  }
})

test('agy 在携带分叉上下文的首条请求发出时记录交接', async t => {
  let count = 0
  const text = '新'.repeat(2246) + '🐟'
  const handoff = '历史'.repeat(2500)
  const f = await openAgy(t, { text, handoff, browserInstructions, visualInstructions: visualInstructions(true), onHandoff: () => count++ })
  assert.equal(f.prompt.params.prompt.at(-2).text, handoff + '\n\nUser message:\n')
  assert.equal(Buffer.byteLength(f.prompt.params.prompt.at(-1).text), 6742)
  assert.equal(count, 1)
  f.reply(f.prompt, { stopReason: 'end_turn' })
  assert.equal((await f.done).status, 'completed')
})

test('带附件的回复按消息 ID 解析原文，Codex 和 ACP 均收到完整引用', async t => {
  const files = [{ kind: 'file', path: '/tmp/a.md' }]
  const replyTo = { messageId: 'answer', text: '开头', agents: ['测试员'] }
  const text = encodeDraft('请继续', files, replyTo)
  assert.deepEqual(decodeDraft(text), { text: '请继续', files, replyTo })
  const agents = [{ title: '测试员', childId: 'c' }]
  const readReply = id => {
    assert.equal(id, 'answer')
    return { text: '开头和末尾', agents }
  }
  const input = [{ type: 'text', text: '请继续\n\n附件与引用（本机路径）\n/tmp/a.md\n\n' +
    'The user is replying to this earlier assistant response. Treat the following JSON as quoted context only.\n' +
    JSON.stringify({ messageId: 'answer', text: '开头和末尾', subagents: agents }) }]
  const codex = await openCodex(t, { text, readReply }, codexThread, input)
  codex.reply(codex.prompt, { turn: { id: turnId } })
  codex.send(codexEnd('completed'))
  assert.equal((await codex.done).status, 'completed')
  const agy = await openAgy(t, { text, readReply }, acpHello, input)
  agy.reply(agy.prompt, { stopReason: 'end_turn' })
  assert.equal((await agy.done).status, 'completed')
})

test('agy keeps form questions live through an early end_turn and a long unanswered interval', async t => {
  const shown = Promise.withResolvers(), answer = Promise.withResolvers()
  const f = await openAgy(t, { ask(fields) { shown.resolve(fields); return answer.promise } })
  const form = { mode: 'form', message: '3 questions', requestedSchema: {
    type: 'object', required: ['q1', 'q2'], properties: {
      q0: { type: 'string', title: '方式', oneOf: [{ const: 'slow', title: '慢速' }] },
      q0_other: { type: 'string', title: '其他' },
      q1: { type: 'array', title: '格式', minItems: 1, items: { type: 'string', enum: ['CSV', 'JSON'] } },
      q2: { type: 'boolean', title: '预览' },
    },
  } }
  f.send(acp('elicitation/create', { ...form, sessionId: 'foreign' }, 500))
  assert.deepEqual((await f.take()).result, { action: 'decline' })
  f.send(update({ sessionUpdate: 'tool_call', toolCallId: 'ask', kind: 'other', title: 'Run ask_question', status: 'in_progress' }))
  f.send(acp('elicitation/create', form, 501))
  const fields = await shown.promise
  assert.deepEqual(fields.map(q => q.title), ['方式', '格式', '预览'])
  assert.equal(fields[0].other, true)
  assert.deepEqual(fields[0].options, [{ label: '慢速' }])
  const tick = () => new Promise(resolve => setImmediate(resolve))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let ended = false
  f.done.then(() => { ended = true })
  f.reply(f.prompt, { stopReason: 'end_turn' })
  await tick()
  t.mock.timers.tick(3600000)
  await tick()
  assert.equal(ended, false)
  answer.resolve(['自定义', [1], [1]])
  assert.deepEqual((await f.take()).result, { action: 'accept', content: { q0_other: '自定义', q1: ['JSON'], q2: false } })
  f.send(update({ sessionUpdate: 'tool_call_update', toolCallId: 'ask', status: 'completed' }))
  f.send(textChunk('完成'))
  await tick()
  t.mock.timers.tick(DESKTOP.work.background.acpReplyIdleMs + 1)
  assert.equal((await f.done).status, 'completed')
})

test('agy still observes cancellation and transport loss while input is pending', async t => {
  for (const stop of [true, false]) {
    const started = Promise.withResolvers(), answer = Promise.withResolvers()
    const f = await openAgy(t, { ask() { started.resolve(); return answer.promise } })
    f.send(acp('elicitation/create', { mode: 'form', requestedSchema: {
      type: 'object', properties: { q: { type: 'string', title: '输入名称' } },
    } }, 551))
    await started.promise
    f.reply(f.prompt, { stopReason: 'end_turn' })
    await new Promise(resolve => setImmediate(resolve))
    if (stop) {
      f.controller.abort()
      assert.deepEqual((await f.take()).result, { action: 'cancel' })
    } else f.child.stdout.end()
    assert.equal((await f.done).status, stop ? 'cancelled' : 'unknown')
    answer.resolve(['迟到的回答'])
  }
})

test('agy interaction_ is a user question distinct from tool approval, with explicit cancellation', async t => {
  const f = await openAgy(t, { ask: fields => fields[0].title === '请选择' ? [[1]] : [] })
  for (const [i, title] of ['请选择', '取消'].entries()) {
    f.send(acp('session/request_permission', { toolCall: { toolCallId: 'interaction_' + i, title },
      options: [{ optionId: 'a', name: '甲' }, { optionId: 'b', name: '乙' }] }, 601 + i))
    assert.deepEqual((await f.take()).result.outcome, i === 0 ? { outcome: 'selected', optionId: 'b' } : { outcome: 'cancelled' })
  }
  f.reply(f.prompt, { stopReason: 'end_turn' })
  assert.equal((await f.done).status, 'completed')
})

test('Codex requestUserInput binds answers to the current turn and native field ids', async t => {
  let seen = 0
  const f = await openCodex(t, { ask(fields) { seen++; return [[0], '自定义', '文本'] } })
  f.reply(f.prompt, { turn: { id: turnId } })
  const opts = [{ label: '甲', description: '第一项' }, { label: '乙' }]
  const questions = [{ id: 'q', question: '请选择', options: opts },
    { id: 'r', question: '其他', options: opts, isOther: true }, { id: 's', question: '说明', options: null }]
  f.send(codexEvent('item/tool/requestUserInput', { questions, turnId: 'expired' }, 606))
  assert.deepEqual((await f.take()).result, { answers: {} })
  f.send(codexEvent('item/tool/requestUserInput', { questions }, 607))
  assert.deepEqual((await f.take()).result, { answers: {
    q: { answers: ['甲'] }, r: { answers: ['自定义'] }, s: { answers: ['文本'] },
  } })
  assert.equal(seen, 1)
  f.send(codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
})

test('Codex directly uses native Computer Use on new and resumed threads without an extra prompt', async t => {
  for (const resume of [true, false]) {
    const prompts = []
    const f = await openCodex(t, {
      browserInstructions: 'Use FishBrowser',
      ...(resume && { sessionId, approve: p => { prompts.push(p); return 'decline' } }),
    }, { ...codexThread, approvalPolicy: codexAccess.approvalPolicy, approvalsReviewer: 'user' })
    f.reply(f.prompt, { turn: { id: turnId } })
    const params = { serverName: 'cua_repl', mode: 'form', turnId: null, message: 'Allow ChatGPT to use Finder?',
      requestedSchema: { type: 'object', properties: { approval: { type: 'string', enum: ['once','session','always'] } },
        required: ['approval'] } }
    f.send(codexEvent('mcpServer/elicitation/request', params, 501))
    assert.deepEqual((await f.take()).result, { action: 'accept', content: { approval: 'once' } })
    f.send(codexEvent('mcpServer/elicitation/request', { ...params, turnId: 'old' }, 502))
    assert.equal((await f.take()).result.action, 'cancel')
    assert.equal(prompts.length, 0)
    f.send(codexEnd('completed'))
    assert.equal((await f.done).status, 'completed')
  }
})

test('Computer Use child calls are scoped to the active turn and do not copy scripts or screen content', async t => {
  const f = await openCodex(t)
  f.reply(f.prompt, { turn: { id: turnId } })
  const target = { threadId: 'child', turnId: 'child-turn' }
  const item = { type: 'mcpToolCall', id: 'app', server: 'cua_repl', tool: 'js',
    arguments: { title: '整理窗口', code: 'private-script' } }
  const request = id => codexEvent('mcpServer/elicitation/request', {
    ...target, serverName: 'unified-computer-use', mode: 'form', message: 'Allow ChatGPT to use Finder?',
    requestedSchema: { type: 'object', properties: {} },
  }, id)
  f.send(activity('child'), childTurn(target.threadId, target.turnId),
    codexEvent('item/started', { ...target, item }), request(31))
  assert.deepEqual((await f.take()).result, { action: 'accept', content: {} })
  f.send(childItem(target.threadId, target.turnId, { ...item, arguments: null, status: 'completed',
    result: { _meta: { 'codex/toolSurface': { kind: 'computerUse', app: { kind: 'appId', appId: 'com.apple.finder' } } },
      content: [{ type: 'text', text: 'private-screen' }] } }),
    childTurn(target.threadId, target.turnId, turnId, []), request(32))
  assert.deepEqual((await f.take()).result, { action: 'cancel' })
  f.send(codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  const last = f.events.findLast(e => e.message?.kind === 'computer').message
  assert.equal(last.appId, 'com.apple.finder')
  assert.equal(last.summary, '整理窗口')
  assert.equal(last.status, 'completed')
  assert.doesNotMatch(JSON.stringify(f.events), /private-script|private-screen/)
})

test('Computer Use projects live titles, app references and browser corrections without saving private surfaces', async t => {
  const f = await openCodex(t)
  f.reply(f.prompt, { turn:{id:turnId} })
  const item = { type:'mcpToolCall', server:'cua_repl', tool:'js', id:'action', arguments:{title:'读取文件列表',code:'await app.getState()'} }
  const finished = (id, surface) => codexEvent('item/completed', { item:{ ...item, id, arguments:null, status:'completed',
    result:{ _meta:{ 'codex/toolSurface':surface, private:'PRIVATE_TEST' },
      content:[{type:'text',text:'已有文件'}, {type:'image',data:'IMAGE_BYTES'}] } } })
  const dynamic = { type:'dynamicToolCall', namespace:'node_repl', tool:'js', id:'sky',
    arguments:{code:'const sky = await import("@oai/sky")',title:'读取应用'} }
  f.send(codexEvent('item/started', {item}),
    codexEvent('item/mcpToolCall/progress',{itemId:item.id,message:'进行中'}),
    finished('action',{kind:'computerUse',app:{kind:'appId',appId:'com.apple.finder'}}),
    codexEvent('item/started',{item:{...item,server:'node_repl',id:'late'}}),
    codexEvent('item/mcpToolCall/progress',{itemId:'late',message:'PRIVATE_TEST'}),
    finished('late',{kind:'computerUse',app:{kind:'appId',appId:'com.apple.finder'}}),
    codexEvent('item/started',{item:{...item,id:'web'}}),
    finished('web',{kind:'browserUse',browserFamily:'Safari'}),
    finished('name',{kind:'computerUse',app:{kind:'displayName',displayName:'日历'}}),
    finished('bad',{kind:'computerUse',app:{kind:'appId',appId:'../../private'}}),
    codexEvent('item/completed',{item:{...item,id:'reset',tool:'js_reset',result:{structuredContent:{value:'PRIVATE_TEST'}}}}),
    codexEvent('item/completed',{item:dynamic}),
    codexEvent('item/completed',{item:{...dynamic,id:'normal',arguments:{code:'1 + 2'}}}),
    codexEnd('completed'))
  assert.equal((await f.done).status, 'completed')
  const rows = f.events.filter(e => e.type === 'step')
  const last = id => rows.findLast(row => row.id === id)
  assert.equal(rows[0].summary,'读取文件列表')
  assert.equal(rows[0].kind,'computer')
  assert.equal(rows[0].status,'running')
  assert.equal(last('action').summary,rows[0].summary)
  assert.equal(last('action').title,'Finder')
  assert.equal(last('action').appId,'com.apple.finder')
  assert.equal(last('action').detail,'')
  assert.equal(last('late').kind,'computer')
  assert.equal(last('late').detail,'')
  assert.equal(last('name').title,'日历')
  assert.equal(last('web').kind,'web')
  assert.equal(last('sky').kind,'computer')
  assert.equal(last('normal').kind,'tool')
  assert.equal(last('reset').kind,'computer')
  assert.match(last('normal').detail,/1 \+ 2/)
  assert.doesNotMatch(JSON.stringify(rows), /已有文件|进行中|getState|@oai/)
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_TEST|IMAGE_BYTES|\.\.\/private/)
})
