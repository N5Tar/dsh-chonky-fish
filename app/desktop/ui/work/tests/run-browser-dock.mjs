import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { DESKTOP } from '../../../../../core/contracts/spec.js'

const script = buildSync({
  entryPoints: [fileURLToPath(new URL('../browser-automation.js', import.meta.url))],
  platform: 'node', packages: 'external', format: 'cjs', bundle: true, write: false,
  define: { __WORK_BROWSER_TABS__: String(DESKTOP.work.browserMaxTabs) },
}).outputFiles[0].text

function fixture(onPrepare) {
  const owner = { turn: 'one', tabs: [], visible: false, provider: 'Codex' }
  const calls = [], module = {}
  const port = { async postMessage(req) {
    calls.push(req)
    if (req.action === 'restore') return []
    if (req.action === 'prepare') await onPrepare?.(owner)
  } }
  const window = { webkit: { messageHandlers: { workBrowser: port, workAutomation: port } } }
  runInNewContext(script, { module, window, document: { hidden: false }, require: createRequire(import.meta.url) })
  let current = owner
  const automation = module.exports.startBrowserAutomation({
    current: () => current, session: id => id === 'thread' ? owner : null, show() {},
    add(value, reveal, entry) {
      const tab = { key: String(entry.tabs.length), ...value }
      entry.tabs.push(tab)
      return tab
    },
    select(tab) {
      assert.equal(current, owner)
      assert(owner.tabs.includes(tab))
      owner.active = tab
      owner.visible = true
    },
  })
  const run = (command, foreground) => window.workBrowserTarget({
    threadId: 'thread', turnId: 'one', command,
  }, foreground)
  return { owner, automation, calls, run, switchThread() { current = {} } }
}

const open = { operation: 'open', dock: true, url: 'https://example.org/', readiness: 'none' }

test('JEV first open docks the visible tab and retains it on turn release', async () => {
  const { run, owner, automation, calls } = fixture()
  const reply = await run(open)
  assert.equal(reply.tabId, owner.active.key)
  assert.equal(owner.visible, true)
  assert.equal(owner.active.agent, 'JEV')
  const tab = owner.active
  automation.releaseTarget(owner)
  assert.equal(owner.target, null)
  assert.equal(owner.active, tab)
  assert.equal(owner.visible, true)
  assert.equal(tab.agent, null)
  assert.equal(calls.at(-1).release, true)
  assert(!calls.some(item => item.action === 'close'))
})

test('normal open and background work never select the sidebar', async () => {
  const ordinary = fixture()
  await ordinary.run({ ...open, dock: undefined })
  assert.equal(ordinary.owner.active.agent, 'Codex')
  assert.equal(ordinary.owner.visible, false)
  const background = fixture()
  await background.run(open, false)
  assert.equal(background.owner.visible, false)
  const other = fixture()
  other.switchThread()
  await other.run(open)
  assert.equal(other.owner.visible, false)
})

test('a cancellation, selection or conversation change while preparing wins', async () => {
  const stopped = fixture(owner => { owner.turn = null })
  assert.match((await stopped.run(open)).error, /changed/)
  assert.equal(stopped.owner.visible, false)
  const switched = fixture(() => switched.switchThread())
  await switched.run(open)
  assert.equal(switched.owner.visible, false)
  const manual = { key: 'file', path: '/readme' }
  const selected = fixture(owner => {
    owner.tabs.push(manual)
    owner.active = manual
    owner.visible = true
  })
  await selected.run(open)
  assert.equal(selected.owner.active, manual)
  await selected.run({ operation: 'status', poll: true })
  assert.equal(selected.owner.active, manual)
})

test('dismissing the sidebar or taking over keeps subsequent calls from docking again', async () => {
  const { run, owner } = fixture()
  await run(open)
  owner.visible = false
  await run(open)
  assert.equal(owner.visible, false)
  owner.active.human = true
  assert.match((await run(open)).error, /User has control/)
  assert.equal(owner.visible, false)
})
