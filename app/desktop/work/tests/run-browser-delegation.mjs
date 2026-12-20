import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { browserBroker, browserDispatcher, createBrowserSession } from '../browser.js'
import { buildWorkBrowser } from '../tools/build-work-browser.mjs'

const exec = promisify(execFile)
const scope = { threadId: 'example', turnId: 'round' }
const ordinary = DESKTOP.work.browserControl.timeoutMs + DESKTOP.work.cancelTimeoutMs

// Compress the transport timeout in the test and its child, avoiding long sleeps.
// Per-primitive AbortSignal deadlines in browserDispatcher remain untouched.
async function setup(t, quickBrowser, broker = { async request(_, command) {
  return { tabId: 'a', operation: command.operation }
} }) {
  const shorten = 'import { Socket } from "node:net"; const original = Socket.prototype.setTimeout;' +
    'Socket.prototype.setTimeout = function (ms, cb) { return original.call(this, ms === ' + ordinary +
    ' ? 250 : ms, cb) }'
  const original = Socket.prototype.setTimeout
  t.mock.method(Socket.prototype, 'setTimeout', function(ms, cb) {
    return original.call(this, ms === ordinary ? 250 : ms, cb)
  })
  const dir = mkdtempSync(join(tmpdir(), 'fish-browser-lease-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = buildWorkBrowser(dir)
  const turn = new AbortController()
  const session = await createBrowserSession(file, broker, { ...scope, signal: turn.signal, quickBrowser })
  assert.ok(session)
  t.after(session.close)
  function invoke(op, input, extra = {}) {
    return exec(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(shorten),
      file, op, JSON.stringify(input)], {
      cwd: dir, windowsHide: true, timeout: 5000,
      env: { SystemRoot: process.env.SystemRoot, ...session.environment }, ...extra,
    })
  }
  return { invoke, session, turn }
}

test('delegated open, navigate and text snapshot outlive both transport timers', async t => {
  const { invoke } = await setup(t, {
    async run(input, dispatch, signal, start) {
      start()
      await delay(480, undefined, { signal })
      return dispatch(input)
    },
  })
  for (const op of ['open', 'navigate', 'snapshot']) {
    const { stdout } = await invoke(op, op === 'snapshot' ? { text: 'Locate blue' } : { url: 'https://example.org' })
    assert.deepEqual(JSON.parse(stdout), { operation: op, tabId: 'a' })
  }
})

test('ordinary calls retain their transport timeout and recover afterwards', async t => {
  const { invoke } = await setup(t, { async run(input, dispatch, signal) {
    if (input.operation === 'open') await delay(800, undefined, { signal })
    return dispatch(input)
  } })
  await assert.rejects(invoke('open', { url: 'https://example.org' }))
  const { stdout } = await invoke('status', {})
  assert.equal(JSON.parse(stdout).operation, 'status')
})

for (const cause of ['client exit', 'turn cancelled', 'workbench closed']) {
  test('delegation cancels pending primitive on ' + cause, { timeout: 6000 }, async t => {
    const started = Promise.withResolvers(), cancelled = Promise.withResolvers(), stopped = Promise.withResolvers()
    const broker = browserBroker(msg => started.resolve(msg), id => cancelled.resolve(id))
    const { invoke, turn, session } = await setup(t, {
      async run(input, dispatch, signal, start) {
        start()
        try { return await dispatch(input, new AbortController().signal) }
        finally { stopped.resolve(signal.aborted) }
      },
    }, broker)
    const running = invoke('snapshot', { text: 'Locate blue' })
    const rejected = assert.rejects(running)
    const frame = await started.promise
    assert.equal(frame.threadId, scope.threadId)
    assert.equal(frame.turnId, scope.turnId)
    if (cause === 'client exit') running.child.kill()
    if (cause === 'turn cancelled') turn.abort()
    if (cause === 'workbench closed') session.close()
    assert.equal(await cancelled.promise, frame.id)
    assert.equal(await stopped.promise, true)
    await rejected
  })
}

test('per-primitive deadlines still work after delegation and cannot detach a late command', async () => {
  let actions = 0
  const broker = browserBroker(() => { actions++ })
  const caller = new AbortController()
  const run = browserDispatcher(broker, scope, new AbortController().signal, {
    async run(_, dispatch, active) {
      await assert.rejects(dispatch({ operation: 'status', timeoutMs: 20 }), /interrupted or timed out/)
      assert.equal(active.aborted, false)
      caller.abort()
      return dispatch({ operation: 'status' }, new AbortController().signal)
    },
  })
  const keepAlive = setTimeout(() => {}, 2000)
  try { await assert.rejects(run({ operation: 'status' }, caller.signal), { name: 'AbortError' }) }
  finally { clearTimeout(keepAlive) }
  assert.equal(actions, 1)
})
