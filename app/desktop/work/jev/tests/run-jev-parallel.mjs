import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { browserTool } from '../../../../windows/work/browser-tool.js'
import { browserDecisions } from '../index.js'
import { browserPool } from '../../browser-scheduler.js'

const urls = ['http://localhost:15173/a', 'http://localhost:15173/b']

function setup(t, request, local = false, limit = 3) {
  const ctrl = new AbortController()
  const options = { threadId: 'thread', turnId: 'turn', signal: ctrl.signal, text: '并发操作两个页面', canApprove: () => true }
  const calls = []
  const model = {
    requested: true,
    async acquire() {
      return {
        signal: ctrl.signal,
        release() {},
        worker: {
          capacity: 3,
          async decide(state, question, labels) {
            calls.push(state)
            const quoted = question?.match(/"([^"]+)"/)?.[1]?.toLowerCase()
            const hit = quoted && Array.isArray(labels) ? labels.findIndex(l => l.toLowerCase().includes(quoted)) : -1
            return { index: hit >= 0 ? hit : 0, ms: 1, batch: 1, sequence: calls.length - 1, sequences: 2, backend: 'gpu' }
          },
        },
      }
    },
  }
  if (local) options.quickBrowser = browserDecisions(options, model)
  const broker = { pool: browserPool(() => limit), request: (_, cmd, s) => request(cmd, s) }
  const tool = browserTool(broker, options, () => true)
  t.after(() => tool.close())
  const send = async (input, signal) => JSON.parse((await tool.call(input, signal)).contentItems[0].text)
  return { send, calls }
}

const opens = urls.map((url, i) => ({ id: String(i), operation: 'open', url }))

test('parallel starts independent open + steps tasks concurrently across tabs', async t => {
  const barrier = Promise.withResolvers(), opensSeen = [], clicked = new Set()
  const { send } = setup(t, async c => {
    if (c.operation === 'open') {
      opensSeen.push(c.url)
      assert.equal(c.reuseExistingTab, false)
      assert.equal(c.parallelTask, true)
      if (opensSeen.length === 2) barrier.resolve()
      await barrier.promise
      return { tabId: String(urls.indexOf(c.url)), url: c.url }
    }
    if (c.operation === 'act' && c.action === 'click') {
      clicked.add(c.tabId)
      return { tabId: c.tabId, done: true }
    }
    assert.equal(c.operation, 'snapshot')
    const url = urls[c.tabId]
    return {
      tabId: c.tabId, url, pageUrl: url, title: 'Tab ' + c.tabId,
      text: clicked.has(c.tabId) ? 'Updated ' + c.tabId : 'Initial ' + c.tabId,
      accessibilityTree: 'button "Confirm" [ref=b-1]',
      nodes: [{ ref: 'b-1', role: 'button', name: 'Confirm', clickable: true }],
      readyState: 'complete',
    }
  }, true)
  const { results } = await send({
    operation: 'parallel',
    tasks: opens.map(o => ({ ...o, steps: [{ action: 'click', target: 'Confirm' }] })),
  })
  assert.deepEqual(results.map(r => [r.tabId, r.status, r.text]), [
    ['0', 'completed', 'Updated 0'],
    ['1', 'completed', 'Updated 1'],
  ])
  await assert.rejects(send({ operation: 'snapshot' }), /tabId/)
})

test('ordinary Agent has concurrency without a model, same tab operations serialize and another tab can proceed', async t => {
  const latch = Promise.withResolvers(), started = []
  const { send } = setup(t, async c => {
    started.push(c.tabId)
    if (started.length === 1) await latch.promise
    return { tabId: c.tabId }
  })
  const op = tabId => send({ operation: 'snapshot', tabId })
  const a = op('A'), next = op('A'), b = op('B')
  await b
  assert.deepEqual(started, ['A', 'B'])
  latch.resolve()
  await Promise.all([a, next])
  assert.deepEqual(started, ['A', 'B', 'A'])
})

test('validate the graph before work, skip failed dependencies, preserve independent results and limit concurrency', async t => {
  let running = 0, high = 0
  const { send } = setup(t, async c => {
    high = Math.max(high, ++running)
    await flush()
    running--
    if (c.url === urls[0]) throw Error('User has control')
    return { tabId: 'B' }
  }, false, 1)
  const batch = tasks => send({ operation: 'parallel', tasks })
  await assert.rejects(batch([opens[0], opens[0]]))
  await assert.rejects(batch(opens.map((x, i) => ({ ...x, dependsOn: [String(1 - i)] }))))
  await assert.rejects(batch([opens[0], { ...opens[1], threadId: 'other' }]))
  await assert.rejects(batch([opens[0], { ...opens[1], url: 'file:///x' }]))
  assert.equal(high, 0)
  const { results } = await batch([...opens, { ...opens[1], id: 'C', dependsOn: ['0'] }])
  assert.equal(high, 1)
  assert.deepEqual(results.map(r => r.status), ['needs_user', 'completed', 'blocked'])
})

test('an aborted queued tab does not run or cancel another tab', async t => {
  const controller = new AbortController(), release = Promise.withResolvers(), calls = []
  const { send } = setup(t, async c => { calls.push(c.tabId); await release.promise; return { tabId: c.tabId } }, false, 1)
  const a = send({ operation: 'snapshot', tabId: 'A' })
  const b = send({ operation: 'snapshot', tabId: 'B' }, controller.signal)
  controller.abort()
  await assert.rejects(b, { name: 'AbortError' })
  release.resolve()
  await a
  assert.deepEqual(calls, ['A'])
})

test('parallel rejects invalid steps inside any task before opening any tab', async t => {
  let requests = 0
  const { send } = setup(t, async () => { requests++; return { tabId: 't1' } }, true, 2)
  await assert.rejects(
    send({
      operation: 'parallel',
      tasks: [
        { id: 'A', operation: 'open', url: urls[0], steps: [{ action: 'click', target: 'Submit' }] },
        { id: 'B', operation: 'open', url: urls[1], steps: [{ action: 'type', target: 'Username' }] },
      ],
    }),
    /Type step requires text/,
  )
  assert.equal(requests, 0)
})
