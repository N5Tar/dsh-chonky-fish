import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserDecisions } from '../jev/index.js'
import { browserTool } from '../browser-tool.js'

const base = 'https://library.example.org/'
const item = (name, path) => ({ name, role: 'link', ref: 'item-' + path, href: base + path })
const noise = Array.from({ length: 65 }, (_, n) => item('Book ' + n, 'book/' + n))
const catalog = item('Catalog 352', 'catalog')
const home = { url: base, title: 'Library', tabId: 'library', text: 'Browse', nodes: [...noise, catalog] }

function fixture(t, nodes, landing) {
  let url = base
  const actions = [], questions = [], controller = new AbortController()
  const options = { threadId: 'library', turnId: 'work', signal: controller.signal, text: '查看图书馆目录', canApprove: () => true }
  const manager = {
    requested: true,
    async acquire() {
      return {
        signal: controller.signal,
        release() {},
        worker: {
          capacity: 3,
          async decide(state, question, labels) {
            questions.push({ state, labels })
            const idx = labels.findIndex(l => l.includes('Catalog'))
            return { index: idx >= 0 ? idx : labels.length - 1, ms: 4 }
          },
        },
      }
    },
  }
  const broker = {
    async request(_, c) {
      if (c.operation === 'navigate') { actions.push(c.url); url = landing || c.url }
      const page = url === base ? { ...home, nodes } : { ...home, url, title: 'Catalog', text: 'New books on display', nodes: [] }
      if (c.operation === 'snapshot' && !c.localControls) return { tabId: page.tabId, url, title: page.title, text: page.text, accessibilityTree: 'ordinary' }
      return page
    },
  }
  const quickBrowser = browserDecisions(options, manager)
  const tool = browserTool(broker, { ...options, quickBrowser }, () => true)
  t.after(tool.close)
  return {
    actions,
    questions,
    async run() {
      const reply = await tool.call({ operation: 'snapshot', text: 'Catalog', tabId: 'library' })
      return JSON.parse(reply.contentItems[0].text)
    },
  }
}

test('merge-tournament locates a late element across many accessibilityTree nodes and returns ordinary snapshot', async t => {
  const f = fixture(t, [...noise, item('Catalog', 'e002')])
  const result = await f.run()
  assert.deepEqual(f.actions, [base + 'e002'])
  assert.equal(result.quickDecision.status, 'completed')
  assert.equal(result.text, 'New books on display')
  assert.equal(result.accessibilityTree, 'ordinary')
  assert.ok(f.questions.length >= 5) // 66 nodes split across merge chunks
})

test('when JEV defers across all chunks, returns ordinary snapshot without navigation', async t => {
  const f = fixture(t, noise)
  const result = await f.run()
  assert.equal(result.quickDecision.status, 'needs_agent')
  assert.equal(result.accessibilityTree, 'ordinary')
  assert.deepEqual(f.actions, [])
})

test('a redirect back to the start yields to the agent without a second navigation', async t => {
  const f = fixture(t, [catalog], base)
  const result = await f.run()
  assert.equal(result.quickDecision.status, 'needs_agent')
  assert.deepEqual(f.actions, [catalog.href])
})
