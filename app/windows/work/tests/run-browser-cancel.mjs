// In-memory app-server v2 frames and a browser transport that can finish late.
// No app, browser, model, account, or network connection is needed.
import assert from 'node:assert/strict'
import { EventEmitter, on } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { runTurn } from '../../../desktop/work/protocol/index.js'
import { browserTool } from '../browser-tool.js'

const threadId = 'thread-1', turnId = 'turn-1'
const scope = { threadId, turnId }
const command = { operation: 'snapshot' }
const call = (id, callId, extra) => ({ method: 'item/tool/call', id,
  params: { ...scope, callId, namespace: null, tool: 'FishBrowser', arguments: command, ...extra } })
const resolved = (requestId, extra) => ({ method: 'serverRequest/resolved', params: { threadId, requestId, ...extra } })
const item = (id, extra) => ({ type: 'dynamicToolCall', id, namespace: null, tool: 'FishBrowser',
  arguments: command, status: 'failed', success: false, durationMs: 1, contentItems: null, ...extra })
const complete = (item, extra) => ({ method: 'item/completed', params: { ...scope, item, ...extra } })
const end = (status = 'completed', items = []) => ({ method: 'turn/completed',
  params: { threadId, turn: { id: turnId, status, items } } })

async function fixture(t, options = {}) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  })
  const outgoing = on(child.stdin, 'data')
  const ctrl = new AbortController(), calls = [], sent = []
  child.stdin.on('data', line => sent.push(JSON.parse(line)))
  const broker = { request(scope, command, signal) {
    const wait = Promise.withResolvers()
    calls.push({ signal, command, ...wait })
    return wait.promise
  } }
  const quickBrowser = { run(input, dispatch, signal) {
    const result = dispatch(input)
    calls.at(-1).delegate = signal
    return result
  } }
  const tool = browserTool(broker, { ...scope, signal: ctrl.signal, quickBrowser }, () => true)
  const done = runTurn({ child, cwd: process.cwd(), provider: 'codex', text: 'test', browserTool: tool,
    signal: ctrl.signal, onEvent() {}, ...options })
  t.after(() => {
    child.stdout.end()
    ctrl.abort()
    tool.close()
    for (const c of calls) c.resolve({})
    outgoing.return()
  })
  const send = (...messages) => child.stdout.write(messages.map(msg => JSON.stringify(msg) + '\n').join(''))
  async function take(method) {
    const next = await Promise.race([outgoing.next(), done.then(result => ({ result }))])
    assert(!next.result, 'Unexpected turn end ' + JSON.stringify(next.result))
    const msg = JSON.parse(next.value[0])
    if (method) assert.equal(msg.method, method)
    return msg
  }
  send({ id: (await take('initialize')).id, result: {} })
  await take('initialized')
  send({ id: (await take('thread/start')).id, result: { thread: { id: threadId } } })
  send({ id: (await take('turn/start')).id, result: { turn: { id: turnId } } })
  return { ctrl, calls, sent, send, take, done }
}

test('serverRequest/resolved releases only the matching request and a late result cannot unlock its successor', async t => {
  const f = await fixture(t)
  f.send(call(7, 'first'), resolved('7'), resolved(7, { threadId: 'other' }), resolved('first'))
  await flush()
  const [first] = f.calls
  assert(!first.signal.aborted)
  f.send(resolved(7), call('7', 'second'), resolved(7), complete(item('first')))
  await flush()
  const second = f.calls[1]
  assert(first.signal.aborted && first.delegate.aborted)
  assert(!second.signal.aborted)
  first.resolve({ tabId: 'stale' })
  await flush()
  f.send(call(8, 'third'))
  const denied = await f.take()
  assert.equal(denied.id, 8)
  assert.equal(denied.result.success, false)
  assert.equal(f.calls.length, 2)
  second.resolve({ ok: true })
  const reply = await f.take()
  assert.equal(reply.id, '7')
  assert(reply.result.success)
  f.send(resolved('7'), call('next', 'fourth'))
  await flush()
  assert.equal(f.calls[2].command.tabId, undefined)
  f.calls[2].reject(new Error('Browser error'))
  assert.equal((await f.take()).result.success, false)
  f.send(end())
  assert.equal((await f.done).status, 'completed')
  assert(!f.sent.some(frame => frame.id === 7 && !frame.method))
})

test('item/completed uses the browser call ID in this exact turn and rejects foreign or stale events', async t => {
  const f = await fixture(t)
  f.send(call('request-id', 'item-id'), complete(item('request-id')),
    complete(item('item-id'), { turnId: 'expired' }), complete(item('item-id'), { threadId: 'child' }),
    complete(item('item-id', { tool: 'other' })), complete(item('item-id', { namespace: 'other' })),
    complete(item('item-id', { status: 'inProgress', success: null })))
  await flush()
  assert(!f.calls[0].signal.aborted)
  f.send(complete(item('item-id')), call('another', 'next'), resolved('request-id'))
  await flush()
  assert(f.calls[0].signal.aborted)
  assert(!f.calls[1].signal.aborted)
  f.send(end('completed', [item('next')]))
  assert.equal((await f.done).status, 'completed')
  assert(f.calls[1].signal.aborted)
  assert(!f.sent.some(frame => !frame.method))
})

for (const [status, expected] of [['failed', 'failed'], ['interrupted', 'cancelled'], ['completed', 'unknown']]) {
  test('a missing tool completion preserves the turn outcome for ' + status, async t => {
    const f = await fixture(t)
    f.send(call('req', 'item'))
    await flush()
    f.send(end(status))
    const result = await f.done
    assert.equal(result.status, expected)
    if (expected === 'unknown') assert.match(result.error, /仍有请求未处理/)
    assert(f.calls[0].signal.aborted)
    f.calls[0].resolve({ ok: true })
    await flush()
    assert(!f.sent.some(frame => frame.id === 'req'))
  })
}

test('host Stop replies once, interrupts Codex and cancels the active delegate', async t => {
  const f = await fixture(t)
  f.send(call('req', 'item'))
  await flush()
  f.ctrl.abort()
  assert(f.calls[0].delegate.aborted)
  assert.equal((await f.take()).result.success, false)
  await f.take('turn/interrupt')
  f.calls[0].resolve({ ok: true })
  f.send(call('late', 'new-item'))
  assert.equal((await f.take()).result.success, false)
  f.send(end('interrupted'))
  assert.equal((await f.done).status, 'cancelled')
  assert.equal(f.sent.filter(frame => frame.id === 'req').length, 1)
  assert.equal(f.calls.length, 1)
})

test('browser cancellation never withdraws a pending approval, even with overlapping IDs', async t => {
  const answer = Promise.withResolvers()
  const f = await fixture(t, { approve: () => answer.promise })
  f.send({ method: 'item/commandExecution/requestApproval', id: 'approval',
    params: { ...scope, itemId: 'command', command: 'echo test' } },
    call('tool', 'approval'), resolved('approval'))
  await flush()
  assert(!f.calls[0].signal.aborted)
  f.send(complete(item('approval')))
  await flush()
  assert(f.calls[0].signal.aborted)
  answer.resolve('accept')
  assert.deepEqual(await f.take(), { id: 'approval', result: { decision: 'accept' } })
  f.send(end())
  assert.equal((await f.done).status, 'completed')
})
