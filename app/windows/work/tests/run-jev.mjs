import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isSafePrompt, matchesDomain, safeActions, validDomain } from '../../../desktop/work/algorithms/jev-policy.js'
import { browserDispatcher } from '../../../desktop/work/browser.js'
import { withWindowsTools, windowsWorkspace } from '../session.js'

const startUrl = 'https://docs.example.org/'
const node = (ref, role, name, extra = {}) => ({ ref, role, name, ...extra })

test('safety policy rejects private, credentialed and mutating intents', () => {
  for (const text of ['', '搜索密码', '打开浏览器，上传文件', '登录后搜索 foo', '检查 token=secret']) {
    assert.equal(isSafePrompt(text), false)
  }
  assert.equal(isSafePrompt('浏览官方文档并整理 API 说明'), true)
  assert.equal(validDomain('github.com'), 'github.com')
  assert.equal(validDomain('www.gitlab.com'), 'gitlab.com')
  assert.equal(validDomain('service.local'), '')
  assert.equal(matchesDomain('https://docs.github.com/en/rest', 'github.com'), true)
  assert.equal(matchesDomain('https://github.com.evil.invalid/en/rest', 'github.com'), false)
})

test('safeActions filters accessibilityTree nodes by safety only, preserving links, buttons, tabs and opaque redirects', () => {
  const frame = {
    url: 'https://directory.example.org/results?q=river+fork',
    title: 'Directory Results',
    nodes: [
      node('n-1', 'link', 'riverfork', { href: 'https://gitlab.com.evil.invalid/org/riverfork' }),
      node('n-2', 'link', 'Settings', { href: 'https://gitlab.com/settings/riverfork' }),
      node('n-3', 'link', 'people/riverfork', { href: 'https://gitlab.com/people/riverfork' }),
      node('n-4', 'link', 'abc/riverfork', { href: 'https://directory.example.org/out?id=1', citation: 'https://gitlab.com › abc' }),
      node('n-5', 'link', 'def/riverfork', { href: 'https://directory.example.org/r?u=opaque', citation: 'gitlab.com › def › riverfork' }),
      node('n-6', 'link', 'bad/riverfork', { href: 'https://directory.example.org/r?u=evil', citation: 'gitlab.com.evil.invalid › bad' }),
    ],
  }
  const choices = safeActions(frame, { domain: 'gitlab.com', linksOnly: true })
  assert.deepEqual(choices.map(x => x.href).sort(), [
    'https://directory.example.org/out?id=1',
    'https://directory.example.org/r?u=opaque',
    'https://gitlab.com/people/riverfork',
  ])

  const appFrame = {
    url: startUrl,
    title: 'Docs',
    nodes: [
      node('b-1', 'tab', 'API Reference'),
      node('b-2', 'button', 'Delete Project'),
      node('b-3', 'link', 'Changelog', { href: startUrl + 'changelog' }),
      node('b-4', 'link', 'External', { href: 'https://other.example.org/' }),
    ],
  }
  const sameSite = safeActions(appFrame, { sameOrigin: true })
  assert.deepEqual(sameSite.map(a => [a.op, a.ref, a.name]), [
    ['click', 'b-1', 'API Reference'],
    ['navigate', 'b-3', 'Changelog'],
  ])

  const externalFrame = {
    url: 'https://directory.example.org/results?q=metal',
    title: 'Results',
    nodes: [
      node('e-1', 'link', 'Guide', { href: 'https://directory.example.org/r?u=1', citation: 'https://source-a.example.org › guide' }),
      node('e-2', 'link', 'Guide', { href: 'https://directory.example.org/r?u=2', citation: 'source-a.example.org › copy' }),
      node('e-3', 'link', 'Guide', { href: 'https://directory.example.org/r?u=3', citation: 'source-b.example.org › guide' }),
      node('e-4', 'link', 'Next Page', { href: 'https://directory.example.org/search?q=metal&p=2', citation: 'source-c.example.org' }),
    ],
  }
  const extAll = safeActions(externalFrame, { allowExternal: true, linksOnly: true })
  assert.deepEqual(extAll.map(a => [a.ref, a.host, a.opaque]), [
    ['e-1', 'source-a.example.org', true],
    ['e-2', 'source-a.example.org', true],
    ['e-3', 'source-b.example.org', true],
  ])
  assert.equal(new Set(extAll.map(a => a.label)).size, 3)
  const extFiltered = safeActions(externalFrame, { allowExternal: true, linksOnly: true, excludeHosts: new Set(['source-a.example.org']) })
  assert.deepEqual(extFiltered.map(a => [a.ref, a.host]), [['e-3', 'source-b.example.org']])

  const dupButtons = safeActions({
    url: startUrl,
    nodes: [node('d-1', 'button', 'Expand'), node('d-2', 'button', 'Expand')],
  }, { sameOrigin: true })
  assert.deepEqual(dupButtons.map(a => [a.ref, a.label]), [
    ['d-1', '[button] Expand'],
    ['d-2', '[button] Expand #2'],
  ])
})

test('no user command is reserved, including when the workbench has no browser grant', async () => {
  const r = withWindowsTools({ run: async ({ text }) => text }, () => false, null)
  for (const text of ['/jev test', 'ordinary', '浏览文档']) assert.equal(await r.run({ text }), text)
})

test('only foreground settings can access the local manager with workspace permission', async () => {
  const command = { requestId: 'tab-1', type: 'quickDecision', action: 'status' }
  const workspace = { handle() { assert.fail('unexpected generic workspace action') } }
  const manager = { handle: () => ({ ok: true }) }
  assert.equal(windowsWorkspace(workspace, () => false, manager).handle(command).ok, false)
  assert.equal(windowsWorkspace(workspace, () => true, manager).handle(command).ok, true)
})

function flow({ enabled = true, cli = false, challenge = false, manual = false, stop = false, explicit = true, buttonMode = false } = {}) {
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
      if (href === startUrl + 'reference' || clicked) {
        return { ...result, title: 'Reference — Docs', text: 'API Reference details', nodes: [], readyState: 'complete' }
      }
      return {
        ...result,
        title: 'Docs Home',
        text: 'Welcome',
        nodes: [buttonMode
          ? node('z-1', 'tab', 'Reference')
          : node('z-1', 'link', 'Reference', { href: startUrl + 'reference' })],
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
      const first = await dispatch(explicit
        ? { operation: 'open', url: startUrl, text: 'Reference' }
        : { operation: 'open', url: startUrl })
      const next = await dispatch({ operation: 'snapshot' })
      assert.equal(next.accessibilityTree, 'standard')
      return first
    },
  }, () => true, broker, manager)
  return async () => {
    const r = await runner.run({
      text: '打开文档并查看 Reference 章节', provider: cli ? 'other' : 'codex', canApprove: () => true,
      threadId: 'thread', turnId: 'turn', signal: new AbortController().signal, onEvent: event => events.push(event),
    })
    return { r, frames, events, released, calls, count, provider }
  }
}

test('disabled and plain open without text/research run directly without JEV interception', async () => {
  const off = await flow({ enabled: false })()
  assert.equal(off.calls, 0)
  assert.equal(off.r.quickDecision, undefined)
  assert.doesNotMatch(off.provider.browserTool.instructions, /JEV/)

  const plain = await flow({ enabled: true, explicit: false })()
  assert.equal(plain.calls, 0)
  assert.equal(plain.r.quickDecision, undefined)
  assert.deepEqual(plain.frames, [
    { operation: 'status' },
    { operation: 'open', url: startUrl, tabId: 'abc' },
    { operation: 'snapshot', tabId: 'abc' },
  ])
})

for (const cli of [false, true]) {
  test('explicit open with text delegates accessibilityTree link selection, CLI=' + cli, async () => {
    const { frames, calls, released, r, events, count } = await flow({ cli })()
    assert.equal(calls, 1)
    assert.equal(released, 1)
    assert.equal(count, 1)
    assert.equal(r.quickDecision.status, 'completed')
    assert.equal(r.tabId, 'abc')
    assert.equal(r.url, startUrl + 'reference')
    assert.deepEqual(frames.filter(f => f.action).map(f => f.action), ['hover'])
    assert.ok(frames.find(f => f.operation === 'open').dock)
    assert.ok(events.every(e => e.type === 'step'))
  })
}

test('explicit open with text clicks non-link button/tab elements directly from accessibilityTree', async () => {
  const { frames, r } = await flow({ buttonMode: true })()
  assert.equal(r.quickDecision.status, 'completed')
  assert.deepEqual(frames.filter(f => f.action).map(f => f.action), ['click'])
})

test('manual control, challenge and switching off prevent all subsequent actions', async () => {
  for (const config of [{ manual: true }, { challenge: true }, { stop: true }]) {
    const { frames, released, r } = await flow(config)()
    assert.equal(released, 1)
    assert.equal(r.quickDecision.status, config.stop ? 'needs_agent' : 'needs_user')
    assert.ok(!frames.some(f => f.operation === 'act'))
  }
})
