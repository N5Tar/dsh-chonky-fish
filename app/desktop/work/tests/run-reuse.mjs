// Exercise real pipes, process exits, request ordering and per-turn tools with a local JSONL peer.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { mock } from 'node:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTurnExecutor } from '../turn-executor.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'

async function peer() {
  const { createInterface } = await import('node:readline')
  const { connect } = await import('node:net')
  const { writeFileSync } = await import('node:fs')
  const { CHONKYFISH_BROWSER_SOCKET: path, CHONKYFISH_VISUAL_DIR: directory, provider } = process.env
  const agy = provider === 'agy'
  const send = message => console.log(JSON.stringify({ ...message, ...(agy && { jsonrpc: '2.0' }) }))
  let previous = 0, opened = false, initialized = false, turnId, override
  const sessionId = 's1'
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialized') continue
    if (id != null && id <= previous) process.exit(2)
    if (id != null) previous = id
    const reply = result => send({ id, result })
    if (method === 'initialize') {
      if (initialized) process.exit(3)
      initialized = true
      reply(agy ? { protocolVersion: 1, agentCapabilities: { loadSession: true } } : { userAgent: 'test' })
    } else if (['thread/start', 'thread/resume', 'session/new', 'session/load'].includes(method)) {
      if (opened || !initialized) process.exit(4)
      opened = true
      override = params.model
      if (method === 'session/load') reply({ sessionId })
      else reply(agy ? { sessionId, models: { currentModelId: 'm' } } : { thread: { id: sessionId }, model: 'm' })
    } else if (method === 'session/set_model') {
      override = params.modelId
      reply({})
    } else if (method === 'turn/start' || method === 'session/prompt') {
      if (!opened) process.exit(5)
      turnId = 'turn-' + id
      if (!agy) reply({ turn: { id: turnId } })
      const socket = connect(path)
      socket.end(JSON.stringify({ operation: 'status' }))
      let data = ''
      for await (const part of socket) data += part
      const body = JSON.parse(data).turnId
      if (body === 'idle' && override !== 'selected') process.exit(7)
      if (body === 'after-timeout' && override) process.exit(8)
      if (body === 'stop') continue
      writeFileSync(directory + '/00000000-0000-4000-8000-000000000000.html', '<!doctype html><title>' + body + '</title>')
      if (agy) reply({ stopReason: 'end_turn' })
      else send({ method: 'turn/completed', params: { threadId: sessionId, turnId, turn: { id: turnId, status: 'completed' } } })
    } else if (method === 'turn/interrupt') {
      send({ method: 'turn/completed', params: { threadId: sessionId, turnId, turn: { id: turnId, status: 'interrupted' } } })
    } else if (method === 'session/cancel') send({ id: previous, result: { stopReason: 'cancelled' } })
    else process.exit(6)
  }
}

// Each retry needs a fresh CLI, but the prompt may only cross the pipe once.
async function exerciseRetry(mode) {
  const signal = new AbortController()
  let launches = 0, prompts = 0, exits = 0
  const retries = []
  const created = mode === 'configure' || mode === 'noResume'
  let newCount = 0
  const executor = createTurnExecutor(() => false, null, () => {
    launches++
    const child = Object.assign(new EventEmitter(), {
      pid: launches, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    })
    child.stdin.on('data', line => {
      const { id, method } = JSON.parse(line)
      const send = body => child.stdout.write(JSON.stringify({ id, jsonrpc: '2.0', ...body }) + '\n')
      if (method === 'initialize') {
        if (mode === 'eof' && launches === 1) return child.stdout.end()
        send({ result: { protocolVersion: 1, agentCapabilities: { loadSession: mode !== 'noResume' } } })
      } else if (method === 'session/new') {
        newCount++
        send({ result: { sessionId: 's1' } })
      } else if (method === 'session/set_model') {
        if (launches === 1) send({ error: { code: -32603, message: 'EOF' } })
        else send({ result: {} })
      } else if (method === 'session/load') {
        if (mode === 'auth') send({ error: { code: -32000, message: 'secret' } })
        else if (mode === 'invalid') send({ error: { code: -32602, message: 'bad input' } })
        else if (mode === 'busy' || mode === 'stop' || (mode === 'recover' && launches < 3)) {
          send({ error: { code: -32603, message: 'private endpoint: ECONNRESET' } })
        } else send({ result: { sessionId: 's1' } })
      } else if (method === 'session/prompt') {
        prompts++
        if (mode === 'lost') child.stdout.end()
        else send({ result: { stopReason: 'end_turn' } })
      } else assert.fail(method)
    })
    return { child, close: async () => { exits++; child.stdout.end() } }
  })
  try {
    const result = await executor.run({
      provider: 'agy', project: { path: root }, threadId: 'a', turnId: 't', sessionId: created ? null : 's1', model: created ? 'm' : '',
      text: 'only once', signal: signal.signal, onEvent() {}, onProcess() {},
      onRetry(attempt) {
        assert.equal(exits, launches)
        retries.push(attempt)
        if (mode === 'stop') signal.abort()
      },
    })
    assert.doesNotMatch(result.error || '', /secret|private endpoint/)
    if (created) assert.equal(newCount, 1)
    return [result.status, launches, prompts, retries]
  } finally {
    await executor.close()
    assert.equal(exits, launches)
  }
}

const root = mkdtempSync(join(tmpdir(), 'fish-reuse-'))
try {
  assert.deepEqual(await exerciseRetry('configure'), ['completed', 2, 1, [1]])
  assert.deepEqual(await exerciseRetry('noResume'), ['failed', 1, 0, []])
  assert.deepEqual(await exerciseRetry('eof'), ['completed', 2, 1, [1]])
  assert.deepEqual(await exerciseRetry('recover'), ['completed', 3, 1, [1, 2]])
  assert.deepEqual(await exerciseRetry('busy'), ['failed', 5, 0, [1, 2, 3, 4]])
  assert.deepEqual(await exerciseRetry('stop'), ['cancelled', 1, 0, [1]])
  assert.deepEqual(await exerciseRetry('lost'), ['unknown', 1, 1, []])
  for (const mode of ['invalid', 'auth']) assert.deepEqual(await exerciseRetry(mode), ['failed', 1, 0, []])
  console.log('Bounded setup retries, cancellation and single prompt delivery passed')
  for (const tool of ['visual', 'browser']) {
    const path = join(root, DESKTOP.files[tool === 'visual' ? 'workVisual' : 'workBrowser'])
    writeFileSync(path, '')
    process.env['CHONKYFISH_WORK_' + tool.toUpperCase()] = path
  }
  for (const provider of ['codex', 'agy']) {
    const children = [], paths = [], scopes = []
    const cancel = new AbortController()
    const broker = { async request({ turnId }) {
      scopes.push(turnId)
      if (turnId === 'stop') setImmediate(() => cancel.abort())
      return { turnId }
    } }
    const executor = createTurnExecutor(() => true, broker, (provider, cwd, signal, env) => {
      paths.push(env.CHONKYFISH_BROWSER_SOCKET, env.CHONKYFISH_VISUAL_DIR)
      const child = spawn(process.execPath, ['-e', '(' + peer.toString() + ')()'], { cwd, env: { ...env, provider } })
      children.push(child)
      const exit = once(child, 'exit')
      return { child, async close() { child.kill(); await exit } }
    })
    async function turn(turnId, override) {
      let pid
      const events = []
      const result = await executor.run({
        threadId: 'a', turnId, provider, project: { path: root }, sessionId: turnId === 'first' ? null : 's1',
        model: '', text: 'test', onProcess: id => { pid = id },
        signal: turnId === 'stop' ? cancel.signal : new AbortController().signal,
        onEvent: event => events.push(event), ...override,
      })
      assert.equal(result.status, turnId === 'stop' ? 'cancelled' : 'completed', JSON.stringify(result))
      assert.equal(events.filter(e => e.type === 'session').length, 1)
      assert.equal(scopes.at(-1), turnId)
      if (turnId !== 'stop') assert.deepEqual(events.filter(e => e.type === 'visual').map(e => e.text),
        ['<!doctype html><title>' + turnId + '</title>'])
      assert.ok(!paths.some(p => existsSync(p)))
      return pid
    }
    try {
      const first = await turn('first')
      assert.equal(await turn('second'), first)
      assert.equal(children.length, 1)
      assert.notEqual(await turn('other', { threadId: 'b', instanceId: provider + '.second', sessionId: null }), first)
      executor.releaseInstance(provider + '.second')
      assert.equal(children[1].killed, true)
      assert.equal(await turn('third'), first)
      children[0].kill()
      await once(children[0], 'exit')
      const restored = await turn('restored')
      assert.notEqual(restored, first)
      assert.equal(await turn('stop'), restored)
      const resumed = await turn('resumed')
      assert.notEqual(resumed, restored)
      assert.notEqual(await turn('moved', { project: { path: tmpdir() } }), resumed)
      await executor.release('a')
      // Time travel only in this process. The child still speaks over real pipes.
      mock.timers.enable({ apis: ['setTimeout'] })
      const warm = await turn('before-change')
      const idle = await turn('idle', { model: 'selected', changeModel: true })
      assert.notEqual(idle, warm)
      assert.equal(await turn('unchanged', { model: 'selected' }), idle)
      const child = children.at(-1)
      const exit = once(child, 'exit')
      mock.timers.tick(DESKTOP.work.cliIdleMs - 1)
      assert.equal(child.killed, false)
      mock.timers.tick(1)
      assert.equal(child.killed, true)
      await exit
      assert.notEqual(await turn('after-timeout', { model: 'selected' }), idle)
    } finally {
      mock.timers.reset()
      await executor.close()
    }
    assert.ok(children.every(c => c.signalCode != null || c.exitCode != null))
    console.log(provider + ' CLI reuse, scoped tools, isolation, cancellation, exit and shutdown passed')
  }
} finally { rmSync(root, { recursive: true, force: true }) }
