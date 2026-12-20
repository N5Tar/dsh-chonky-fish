import assert from 'node:assert/strict'
import test from 'node:test'
import { browserBroker } from '../../../desktop/work/browser.js'
import { workAutomation } from '../../../desktop/work/manifest.js'
import { threadParams } from '../../../desktop/work/protocol/codex.js'
import { windowsPlugins } from '../../host/plugins.js'
import { browserTool } from '../browser-tool.js'

function fixture() {
  const frames = [], cancelled = []
  let granted = true
  const broker = browserBroker(frame => frames.push(frame), id => cancelled.push(id))
  const controller = new AbortController()
  const scope = { threadId: 'thread', turnId: 'turn', signal: controller.signal }
  const tool = browserTool(broker, scope, () => granted)
  const reply = result => broker.receive({ id: frames.at(-1).id, data: Buffer.from(JSON.stringify(result)).toString('base64') })
  return { tool, frames, cancelled, reply, revoke() { granted = false } }
}

test('browser automation is separate from manual browsing and Codex filesystem access', () => {
  const plugin = windowsPlugins.find(entry => entry.id === workAutomation.id)
  assert.deepEqual(plugin.requires, ['work.browser'])
  assert.equal(plugin.defaultEnabled, true)
  assert.equal(plugin.defaultWith, 'work.workspace')
  for (const [key, value] of Object.entries(workAutomation)) assert.deepEqual(plugin[key], value, key)
  const { tool } = fixture()
  const params = threadParams({ browserTool: tool })
  assert.equal(params.sandbox, 'danger-full-access')
  assert.deepEqual(params.approvalPolicy, threadParams({}).approvalPolicy)
  assert.equal(params.approvalPolicy.granular.mcp_elicitations, true)
  assert.equal(params.dynamicTools[0].name, 'FishBrowser')
  assert(!threadParams({}).dynamicTools)
  assert(!threadParams({ sessionId: 'previous', browserTool: tool }).dynamicTools)
})

test('polling never repeats a navigation and tab selection stays within this turn', async () => {
  const { tool, frames, reply } = fixture()
  const opened = tool.call({ operation: 'open', url: 'example.invalid' })
  assert.equal(frames[0].threadId, 'thread')
  assert.equal(frames[0].turnId, 'turn')
  assert.equal(frames[0].command.url, 'https://example.invalid/')
  reply({ tabId: 'a', pending: true })
  for (let n = 0; n < 100 && frames.length < 2; n++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(frames[1].command, { operation: 'status', tabId: 'a', poll: true })
  reply({ tabId: 'a' })
  assert((await opened).success)
  const next = tool.call({ operation: 'snapshot' })
  assert.equal(frames.at(-1).command.tabId, 'a')
  reply({ accessibilityTree: 'button' })
  assert.match((await next).contentItems[0].text, /button/)
  tool.close()
  await assert.rejects(tool.call({ operation: 'status' }))
})

test('browser refuses forged scope, path uploads, invalid URLs and concurrent requests', async () => {
  const { tool, frames, reply, revoke } = fixture()
  for (const args of [
    { operation: 'act', action: 'upload', paths: ['C:\\example.txt'], locator: 'aria-ref=abc-1' },
    { operation: 'act', action: 'upload', locator: 'input' },
    { operation: 'status', threadId: 'other' }, { operation: 'close', poll: true },
    { operation: 'open', url: 'file:///private' }, { operation: 'navigate', url: 'javascript:void(0)' },
    { operation: 'resize', mode: 'freeform', width: 99999, height: 1 },
  ]) await assert.rejects(tool.call(args))
  assert.equal(frames.length, 0)
  const call = tool.call({ operation: 'act', action: 'upload', locator: 'aria-ref=abc-1' })
  assert.deepEqual(frames[0].command.paths, [])
  await assert.rejects(tool.call({ operation: 'snapshot' }))
  revoke()
  reply({ done: true })
  await assert.rejects(call, /authorized/)
  await assert.rejects(tool.call({ operation: 'status' }))
  assert.equal(frames.length, 1)
})

test('turn completion cancels an outstanding browser call and drops late replies', async () => {
  const { tool, cancelled, frames, reply } = fixture()
  const call = tool.call({ operation: 'snapshot' })
  tool.close()
  await assert.rejects(call)
  assert.deepEqual(cancelled, [frames[0].id])
  reply({ text: 'late' })
})
