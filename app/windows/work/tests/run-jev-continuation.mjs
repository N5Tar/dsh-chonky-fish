import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserDecisions } from '../jev/index.js'
import { browserTool } from '../browser-tool.js'
import { isSafePrompt } from '../../../desktop/work/algorithms/jev-policy.js'

const home = 'https://docs.example.org/'
const goal = '查看文档的 Overview 与 Reference。\n' + '请在核对资料后给出结论。\n'.repeat(100)
const state = { threadId: 'thread', turnId: 'turn', canApprove: () => true, text: goal }

test('unsafe prompts are rejected before activating JEV', () => {
  assert.equal(isSafePrompt('登录后搜索我的密码'), false)
  assert.equal(isSafePrompt('查看文档的 Overview'), true)
})

test('open, follow-up snapshot delegations and manual reads share one turn', async t => {
  let released = 0, runs = 0, current = home, snapshots = 0
  const events = [], moves = []
  const stop = new AbortController()
  const options = { ...state, signal: stop.signal, onEvent: e => events.push(e) }
  const manager = {
    requested: true,
    async acquire() {
      runs++
      return {
        signal: stop.signal,
        release() { released++ },
        worker: {
          capacity: 3,
          async decide(stateText, question, labels) {
            assert.ok(labels.length >= 2)
            return { index: 0, probabilities: labels.map(() => 1 / labels.length), ms: 1 }
          },
        },
      }
    },
  }
  const broker = {
    async request(_, cmd) {
      if (cmd.operation === 'open') { assert.equal(cmd.url, home); current = home }
      if (cmd.operation === 'navigate') { current = cmd.url; moves.push(current) }
      const reply = { url: current, tabId: 't' }
      if (cmd.operation !== 'snapshot') return reply
      if (!cmd.localControls) { snapshots++; return { ...reply, accessibilityTree: 'read only' } }
      const nodes = current === home
        ? [{ ref: 'k-0', role: 'link', name: 'Overview', href: home + 'overview' }]
        : [{ ref: 'k-1', role: 'link', name: 'Reference', href: home + 'reference' }]
      return { ...reply, title: current === home ? 'Docs' : current.endsWith('overview') ? 'Overview' : 'Reference', text: 'Body', nodes, readyState: 'complete' }
    },
  }
  const tool = browserTool(broker, { ...options, quickBrowser: browserDecisions(options, manager) }, () => true)
  t.after(tool.close)
  async function call(input) { return JSON.parse((await tool.call(input)).contentItems[0].text) }
  const first = await call({ operation: 'open', url: home, text: 'Overview' })
  assert.equal(first.quickDecision.status, 'completed')
  assert.equal(first.url, home + 'overview')
  assert.equal((await call({ operation: 'snapshot', tabId: 't' })).accessibilityTree, 'read only')
  assert.equal(snapshots, 1)
  const second = await call({ operation: 'snapshot', tabId: 't', text: 'Reference' })
  assert.equal(second.quickDecision.status, 'completed')
  assert.equal(second.tabId, 't')
  assert.equal(second.url, home + 'reference')
  assert.equal(runs, 2)
  assert.equal(released, 2)
  assert.deepEqual(moves, [home + 'overview', home + 'reference'])
  assert.equal(new Set(events.map(e => e.id)).size, events.length)
  await call({ operation: 'open', url: home })
  assert.equal(runs, 2)
  manager.requested = false
  await call({ operation: 'open', url: home, text: 'Overview' })
  assert.equal(runs, 2)
})
