import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actionSteps, safeActions, webAddress } from '../../algorithms/jev-policy.js'
import { browserDispatcher } from '../../browser.js'
import { withQuickDecisions } from '../index.js'
import { withWindowsTools, windowsWorkspace } from '../../../../windows/work/session.js'

const startUrl = 'http://localhost:15173/app'
const node = (ref, role, name, extra = {}) => ({ ref, role, name, ...extra })

test('webAddress accepts any http/https URL (including localhost and ports) and rejects non-http or credentialed URLs', () => {
  assert.equal(webAddress('http://localhost:15173/login#top')?.href, 'http://localhost:15173/login')
  assert.equal(webAddress('http://127.0.0.1:8080/settings')?.href, 'http://127.0.0.1:8080/settings')
  assert.equal(webAddress('https://docs.example.org/api')?.href, 'https://docs.example.org/api')
  for (const bad of ['javascript:void(0)', 'file:///etc/passwd', 'https://user:pass@example.org/', 'not-a-url']) {
    assert.equal(webAddress(bad), undefined)
  }
})

test('safeActions projects unified accessibilityTree controls by interaction kind with unique labels', () => {
  const appFrame = {
    url: startUrl,
    title: 'Workbench',
    nodes: [
      node('b-1', 'tab', 'API Reference'),
      node('b-2', 'button', 'Delete Project'),
      node('b-3', 'link', 'Changelog', { href: 'http://localhost:15173/changelog' }),
      node('b-4', 'link', 'External', { href: 'https://other.example.org/docs' }),
      node('b-5', 'textbox', 'Project Name', { editable: true, value: 'demo' }),
      node('b-6', 'combobox', 'Owner', { selectable: true, options: ['Alice', 'Bob'] }),
      node('b-7', 'checkbox', 'Agree', { checkable: true, checked: true }),
      node('b-8', 'button', 'Expand'),
      node('b-9', 'button', 'Expand'),
    ],
  }
  const clickable = safeActions(appFrame, { kind: 'clickable' })
  assert.deepEqual(clickable.map(a => [a.ref, a.label]), [
    ['b-1', '[tab] API Reference'],
    ['b-2', '[button] Delete Project'],
    ['b-3', '[link] Changelog (/changelog)'],
    ['b-4', '[link] External (other.example.org/docs)'],
    ['b-7', '[checkbox] Agree (checked)'],
    ['b-8', '[button] Expand'],
    ['b-9', '[button] Expand #2'],
  ])
  const editable = safeActions(appFrame, { kind: 'editable' })
  assert.deepEqual(editable.map(a => [a.ref, a.label]), [
    ['b-5', '[textbox] Project Name (value="demo")'],
  ])
  const selectable = safeActions(appFrame, { kind: 'selectable' })
  assert.deepEqual(selectable.map(a => [a.ref, a.label]), [
    ['b-6', '[combobox] Owner [Alice | Bob]'],
  ])
  assert.equal(safeActions(appFrame, { kind: 'all' }).length, 9)
})

test('actionSteps validates step structure and rejects invalid shapes', () => {
  const valid = actionSteps([
    { action: 'type', target: 'Username', text: 'alice', clear: true },
    { action: 'click', target: 'Login' },
    { action: 'navigate', url: 'http://localhost:15173/home' },
    { action: 'wait_for', text: 'Welcome' },
  ])
  assert.equal(valid.length, 4)
  for (const bad of [
    [],
    [{ action: 'upload', target: 'File' }],
    [{ action: 'type', target: 'Username' }],
    [{ action: 'select', target: 'Role', values: [] }],
    [{ action: 'press', target: 'Input' }],
    [{ action: 'navigate', url: 'javascript:alert(1)' }],
    [{ action: 'click', target: 'OK', unknownField: 1 }],
  ]) {
    assert.throws(() => actionSteps(bad))
  }
})

test('no user command is reserved, including when the workbench has no browser grant', async () => {
  const r = withWindowsTools({ run: async ({ text }) => text }, () => false, null)
  for (const text of ['/jev test', 'ordinary', '登录并新建主题域']) assert.equal(await r.run({ text }), text)
})

test('only foreground settings can access the local manager with workspace and automation permission', async () => {
  const command = { requestId: 'tab-1', type: 'quickDecision', action: 'status' }
  const workspace = { handle: req => ({ requestId: req.requestId, ok: true }) }
  assert.equal(windowsWorkspace(workspace, () => false).handle(command).ok, false)
  assert.equal(windowsWorkspace(workspace, plugin => plugin.id === 'work.workspace').handle(command).ok, false)
  assert.equal(windowsWorkspace(workspace, () => true).handle(command).ok, true)
})

function flow({ enabled = true, cli = false, challenge = false, manual = false, stop = false, withSteps = true } = {}) {
  const frames = [], events = []
  let count = 0, released = 0, calls = 0, href = '', clicked = false, provider
  const controller = new AbortController()
  const manager = {
    requested: enabled,
    async acquire() {
      calls++
      return {
        signal: controller.signal,
        release() { released++ },
        worker: {
          capacity: 3,
          async decide(state, question, choices) {
            assert.ok(choices.length > 1)
            count++
            if (stop) controller.abort()
            return { index: 0, probabilities: choices.map((_, i) => i === 0 ? 0.99 : 0.01 / (choices.length - 1)), ms: 10 }
          },
        },
      }
    },
  }
  const broker = {
    async request(scope, cmd) {
      frames.push(cmd)
      assert.equal(scope.threadId, 'thread')
      if (cmd.operation === 'open' || cmd.operation === 'navigate') href = cmd.url
      if (cmd.operation === 'act' && cmd.action === 'click') clicked = true
      const result = { tabId: 'abc', url: href }
      if (cmd.operation !== 'snapshot') return result
      assert.equal(cmd.tabId, 'abc')
      if (!cmd.localControls) return { ...result, accessibilityTree: 'standard' }
      if (manual) return { ...result, control: { owner: 'human' }, nodes: [] }
      if (challenge) return { ...result, title: 'test', text: '请完成人机验证', nodes: [] }
      if (clicked) {
        return { ...result, title: 'Reference — App', text: 'API Reference details', accessibilityTree: 'heading "Reference"', nodes: [], readyState: 'complete' }
      }
      return {
        ...result,
        title: 'App Home',
        text: 'Welcome',
        accessibilityTree: 'tab "Reference" [ref=z-1]',
        nodes: [node('z-1', 'tab', 'Reference', { clickable: true })],
        readyState: 'complete',
      }
    },
  }
  const runner = withWindowsTools({
    async run(turn) {
      provider = turn
      const dispatch = cli ? browserDispatcher(broker, turn, turn.signal, turn.quickBrowser)
        : async input => JSON.parse((await turn.browserTool.call(input)).contentItems[0].text)
      await dispatch({ operation: 'status' })
      const first = await dispatch(withSteps
        ? { operation: 'open', url: startUrl, steps: [{ action: 'click', target: 'Reference' }] }
        : { operation: 'open', url: startUrl })
      const next = await dispatch({ operation: 'snapshot' })
      assert.equal(next.accessibilityTree, 'standard')
      return first
    },
  }, () => true, broker, manager)
  return async () => {
    const r = await runner.run({
      text: '打开本地工作台并查看 Reference 章节', provider: cli ? 'other' : 'codex', canApprove: () => true,
      threadId: 'thread', turnId: 'turn', signal: new AbortController().signal, onEvent: event => events.push(event),
    })
    return { r, frames, events, released, calls, count, provider }
  }
}

test('disabled and plain open without steps run directly without JEV interception', async () => {
  const off = await flow({ enabled: false, withSteps: false })()
  assert.equal(off.calls, 0)
  assert.equal(off.r.quickDecision, undefined)
  assert.doesNotMatch(off.provider.browserTool.instructions, /JEV/)
  assert.equal(off.provider.browserTool.spec.inputSchema.properties.research, undefined)

  const plain = await flow({ enabled: true, withSteps: false })()
  assert.equal(plain.calls, 0)
  assert.equal(plain.r.quickDecision, undefined)
  assert.equal(plain.provider.browserTool.spec.inputSchema.properties.research, undefined)
  assert.equal(plain.provider.browserTool.spec.inputSchema.properties.steps.type, 'array')
  assert.deepEqual(plain.frames, [
    { operation: 'status' },
    { operation: 'open', url: startUrl, tabId: 'abc' },
    { operation: 'snapshot', tabId: 'abc' },
  ])
})

for (const cli of [false, true]) {
  test('open with steps delegates accessibilityTree selection and clicks directly, CLI=' + cli, async () => {
    const { frames, calls, released, r, events, count } = await flow({ cli })()
    assert.equal(calls, 1)
    assert.equal(released, 1)
    assert.equal(count, 1)
    assert.equal(r.quickDecision.status, 'completed')
    assert.equal(r.tabId, 'abc')
    assert.deepEqual(frames.filter(f => f.action).map(f => f.action), ['click'])
    assert.ok(frames.find(f => f.operation === 'open').dock)
    assert.ok(events.every(e => e.type === 'step'))
  })
}

test('manual control, challenge and switching off prevent all subsequent actions', async () => {
  for (const config of [{ manual: true }, { challenge: true }, { stop: true }]) {
    const { frames, released, r } = await flow(config)()
    assert.equal(released, 1)
    assert.equal(r.quickDecision.status, config.stop ? 'needs_agent' : 'needs_user')
    assert.ok(!frames.some(f => f.operation === 'act'))
  }
})

test('background wake turns keep quickBrowser enabled on both desktop and Windows runners', async () => {
  let acquired = 0
  const manager = {
    requested: true,
    async acquire() {
      acquired++
      return {
        signal: new AbortController().signal,
        release() {},
        worker: { capacity: 1, async decide() { return { index: 0, ms: 1 } } },
      }
    },
  }
  const broker = {
    async request(_, cmd) {
      if (cmd.operation === 'open') return { tabId: 'w1', url: cmd.url }
      if (cmd.operation === 'act') return { tabId: 'w1', done: true }
      return {
        tabId: 'w1', url: startUrl, title: 'App', text: 'Done', accessibilityTree: 'button "OK" [ref=k-1]',
        nodes: [node('k-1', 'button', 'OK', { clickable: true })], readyState: 'complete',
      }
    },
  }
  for (const wrap of [
    r => withQuickDecisions(r, broker, manager),
    r => withWindowsTools(r, () => true, broker, manager),
  ]) {
    const wrapped = wrap({
      async run(turn) {
        assert.ok(turn.quickBrowser, 'wake turn must still attach quickBrowser')
        const dispatch = browserDispatcher(broker, turn, turn.signal, turn.quickBrowser)
        return dispatch({ operation: 'open', url: startUrl, steps: [{ action: 'click', target: 'OK' }] })
      },
    })
    const res = await wrapped.run({
      wake: true, provider: 'agy', text: '', canApprove: () => true,
      threadId: 'thread', turnId: 'turn', signal: new AbortController().signal,
    })
    assert.equal(res.quickDecision.status, 'completed')
  }
  assert.equal(acquired, 2)
})
