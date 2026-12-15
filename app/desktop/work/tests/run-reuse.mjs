// Exercise real pipes, process exits, request ordering and per-turn tools with a local JSONL peer.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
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
  let previous = 0, opened = false, initialized = false, turnId
  const sessionId = 's1'
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line)
    if (method === 'initialized') continue
    if (id != null && id <= previous) process.exit(2)
    if (id != null) previous = id
    const reply = result => send({ id, result })
    if (method === 'initialize') {
      if (initialized) process.exit(3)
      initialized = true
      reply(agy ? { protocolVersion: 1, agentCapabilities: { loadSession: true } } : { userAgent: 'test' })
    } else if (method === 'account/read') reply({ account: { type: 'chatgpt', userId: 'owner' } })
    else if (['thread/start', 'thread/resume', 'session/new', 'session/load'].includes(method)) {
      if (opened || !initialized) process.exit(4)
      opened = true
      reply(agy ? { sessionId, models: { currentModelId: 'm' } } : { thread: { id: sessionId }, model: 'm' })
    } else if (method === 'turn/start' || method === 'session/prompt') {
      if (!opened) process.exit(5)
      turnId = 'turn-' + id
      if (!agy) reply({ turn: { id: turnId } })
      const socket = connect(path)
      socket.end(JSON.stringify({ operation: 'status' }))
      let data = ''
      for await (const part of socket) data += part
      const body = JSON.parse(data).turnId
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

const root = mkdtempSync(join(tmpdir(), 'fish-reuse-'))
try {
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
        model: turnId === 'first' ? '' : 'm', text: 'test', onProcess: id => { pid = id },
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
      assert.notEqual(await turn('other', { threadId: 'b', sessionId: null }), first)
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
      const idle = await turn('idle')
      const child = children.at(-1)
      const exit = once(child, 'exit')
      mock.timers.tick(DESKTOP.work.cliIdleMs - 1)
      assert.equal(child.killed, false)
      mock.timers.tick(1)
      assert.equal(child.killed, true)
      await exit
      assert.notEqual(await turn('after-timeout'), idle)
    } finally {
      mock.timers.reset()
      await executor.close()
    }
    assert.ok(children.every(c => c.signalCode != null || c.exitCode != null))
    console.log(provider + ' CLI reuse, scoped tools, isolation, cancellation, exit and shutdown passed')
  }
} finally { rmSync(root, { recursive: true, force: true }) }
