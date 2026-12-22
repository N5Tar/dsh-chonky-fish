import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserDecisions } from '../index.js'
import { browserTool } from '../../../../windows/work/browser-tool.js'
import { browserDispatcher } from '../../browser.js'

const appUrl = 'http://localhost:15173/login'
const node = (ref, role, name, extra = {}) => ({ ref, role, name, ...extra })

function createAppFixture(t, { deferTarget = '', challengeAfter = false, manualAfter = false, manualAtStatus = false, cli = false } = {}) {
  const acts = [], prompts = [], events = []
  let stage = 'login', username = '', password = '', domainName = '', category = '', checked = false
  let released = 0, acquires = 0
  const stop = new AbortController()
  const options = {
    threadId: 'thread', turnId: 'turn', canApprove: () => true,
    text: '在 http://localhost:15173 登录账号并完成新建私有主题域、勾选并提交审批的 E2E 验收',
    signal: stop.signal, onEvent: e => events.push(e),
  }

  function currentPage() {
    if (stage === 'challenge') {
      return { tabId: 't1', url: 'http://localhost:15173/challenge', title: '安全验证', text: '请完成人机验证', nodes: [], readyState: 'complete' }
    }
    if (stage === 'login') {
      return {
        tabId: 't1', url: appUrl, title: '登录 · 语义工作台', text: '请登录',
        accessibilityTree: 'textbox "用户名" [ref=u-1]\npassword "密码" [ref=p-1]\nbutton "登录" [ref=b-login]',
        nodes: [
          node('u-1', 'textbox', '用户名', { editable: true, value: username }),
          node('p-1', 'password', '密码', { editable: true }),
          node('b-login', 'button', '登录'),
        ],
        readyState: 'complete',
      }
    }
    if (stage === 'workspace') {
      return {
        tabId: 't1', url: 'http://localhost:15173/workspace', title: '语义工作台', text: '私有主题域列表',
        accessibilityTree: 'button "新建私有主题域" [ref=b-new]\ncheckbox "跨页签勾选篮" [ref=c-basket]',
        nodes: [
          node('b-new', 'button', '新建私有主题域'),
          node('c-basket', 'checkbox', '跨页签勾选篮', { checkable: true, checked }),
        ],
        readyState: 'complete',
      }
    }
    if (stage === 'modal') {
      return {
        tabId: 't1', url: 'http://localhost:15173/workspace', title: '语义工作台 · 新建', text: '新建私有主题域表单',
        accessibilityTree: 'textbox "主题域名称" [ref=i-name]\ncombobox "业务域分类" [ref=s-cat]\nbutton "提交审批" [ref=b-submit]',
        nodes: [
          node('i-name', 'textbox', '主题域名称', { editable: true, value: domainName }),
          node('s-cat', 'combobox', '业务域分类', { selectable: true, options: ['金融', '零售'] }),
          node('b-submit', 'button', '提交审批'),
        ],
        readyState: 'complete',
      }
    }
    return {
      tabId: 't1', url: 'http://localhost:15173/workspace/approved', title: '语义工作台 · 已提交',
      text: '审批通过 · ' + domainName + ' · ' + category,
      accessibilityTree: 'heading "审批通过"',
      nodes: [node('b-done', 'button', '返回列表')],
      readyState: 'complete',
    }
  }

  const manager = {
    requested: true,
    async acquire() {
      acquires++
      return {
        signal: stop.signal,
        release() { released++ },
        worker: {
          capacity: 3,
          async decide(stateText, question, labels) {
            prompts.push({ stateText, question, labels })
            if (deferTarget && question.includes(deferTarget)) {
              return { index: labels.length - 1, ms: 3 }
            }
            const target = question.match(/"([^"]+)"/)?.[1] || ''
            const idx = labels.findIndex((l, i) => i < labels.length - 1 && l.includes(target))
            return { index: idx >= 0 ? idx : labels.length - 1, ms: 4 }
          },
        },
      }
    },
  }

  const broker = {
    async request(_, cmd) {
      if (cmd.operation === 'open') {
        stage = 'login'
        return { tabId: 't1', url: cmd.url }
      }
      if (cmd.operation === 'status') {
        const p = currentPage()
        if (manualAtStatus) return { tabId: p.tabId, url: p.url, title: p.title, control: { owner: 'human' } }
        return { tabId: p.tabId, url: p.url, title: p.title }
      }
      if (cmd.operation === 'snapshot') {
        const p = currentPage()
        if (manualAfter && stage === 'workspace') return { ...p, control: { owner: 'human' } }
        return p
      }
      if (cmd.operation === 'wait_for') {
        acts.push(cmd)
        return { tabId: 't1', done: true }
      }
      if (cmd.operation === 'act') {
        acts.push(cmd)
        assert.equal(cmd.localSearch, undefined)
        if (cmd.action === 'type' && cmd.locator === 'aria-ref=u-1') username = cmd.text
        if (cmd.action === 'type' && cmd.locator === 'aria-ref=p-1') password = cmd.text
        if (cmd.action === 'click' && cmd.locator === 'aria-ref=b-login') stage = challengeAfter ? 'challenge' : 'workspace'
        if (cmd.action === 'click' && cmd.locator === 'aria-ref=c-basket') checked = !checked
        if (cmd.action === 'click' && cmd.locator === 'aria-ref=b-new') stage = 'modal'
        if (cmd.action === 'type' && cmd.locator === 'aria-ref=i-name') domainName = cmd.text
        if (cmd.action === 'select' && cmd.locator === 'aria-ref=s-cat') category = cmd.values[0]
        if (cmd.action === 'click' && cmd.locator === 'aria-ref=b-submit') stage = 'approved'
        return { tabId: 't1', done: true }
      }
      return { tabId: 't1', url: currentPage().url }
    },
  }

  const quickBrowser = browserDecisions(options, manager)
  if (cli) {
    const dispatch = browserDispatcher(broker, options, stop.signal, quickBrowser)
    return { call: input => dispatch(input), manager, acts, prompts, events, getState: () => ({ stage, username, password, domainName, category, checked, acquires, released }) }
  }
  const tool = browserTool(broker, { ...options, quickBrowser }, () => true)
  t.after(tool.close)
  return {
    call: async input => JSON.parse((await tool.call(input)).contentItems[0].text),
    manager, acts, prompts, events,
    getState: () => ({ stage, username, password, domainName, category, checked, acquires, released }),
  }
}

for (const cli of [false, true]) {
  test('multi-step semantic act drives a full localhost:15173 login, form, checkbox and submit flow in one call, CLI=' + cli, async t => {
    const f = createAppFixture(t, { cli })
    const res = await f.call({
      operation: 'act',
      tabId: 't1',
      steps: [
        { action: 'type', target: '用户名', text: 'alice', clear: true },
        { action: 'type', target: '密码', text: 's3cr3t-pass', clear: true },
        { action: 'click', target: '登录' },
        { action: 'click', target: '跨页签勾选篮' },
        { action: 'click', target: '新建私有主题域' },
        { action: 'type', target: '主题域名称', text: '净息差主题域', clear: true },
        { action: 'select', target: '业务域分类', values: ['金融'] },
        { action: 'click', target: '提交审批' },
        { action: 'wait_for', text: '审批通过' },
      ],
    })
    assert.equal(res.quickDecision.status, 'completed')
    assert.equal(res.done, true)
    assert.equal(res.url, 'http://localhost:15173/workspace/approved')
    assert.match(res.text, /审批通过 · 净息差主题域 · 金融/)
    assert.equal(res.steps.length, 9)
    assert.equal(res.steps[0].matched.ref, 'u-1')
    assert.equal(res.steps[1].matched.ref, 'p-1')
    assert.equal(res.steps[6].matched.ref, 's-cat')
    const state = f.getState()
    assert.equal(state.username, 'alice')
    assert.equal(state.password, 's3cr3t-pass')
    assert.equal(state.checked, true)
    assert.equal(state.domainName, '净息差主题域')
    assert.equal(state.category, '金融')
    assert.equal(state.acquires, 1)
    assert.equal(state.released, 1)
    // Password value must never be forwarded into JEV prompts or timeline events.
    assert.doesNotMatch(JSON.stringify(f.prompts), /s3cr3t-pass/)
    assert.doesNotMatch(JSON.stringify(f.events), /s3cr3t-pass/)
  })
}

test('single-step semantic act locates control without locator and ordinary locator act bypasses JEV', async t => {
  const f = createAppFixture(t)
  const typed = await f.call({ operation: 'act', tabId: 't1', action: 'type', target: '用户名', text: 'bob', clear: true })
  assert.equal(typed.quickDecision.status, 'completed')
  assert.equal(f.getState().username, 'bob')
  assert.equal(f.getState().acquires, 1)

  const direct = await f.call({ operation: 'act', tabId: 't1', action: 'click', locator: 'aria-ref=b-login' })
  assert.equal(direct.quickDecision, undefined)
  assert.equal(f.getState().stage, 'workspace')
  assert.equal(f.getState().acquires, 1)
})

test('partial failure hands back cleanly with completed prefix and current snapshot', async t => {
  const f = createAppFixture(t, { deferTarget: '不存在的按钮' })
  const res = await f.call({
    operation: 'act',
    tabId: 't1',
    steps: [
      { action: 'type', target: '用户名', text: 'carol', clear: true },
      { action: 'click', target: '不存在的按钮' },
      { action: 'click', target: '登录' },
    ],
  })
  assert.equal(res.quickDecision.status, 'needs_agent')
  assert.equal(res.done, false)
  assert.equal(res.steps.length, 2)
  assert.equal(res.steps[0].status, 'completed')
  assert.equal(res.steps[1].status, 'needs_agent')
  assert.equal(f.getState().stage, 'login')
  assert.match(res.accessibilityTree, /button "登录"/)
  assert.equal(f.getState().released, 1)
})

test('CAPTCHA challenge and human takeover stop semantic act with needs_user', async t => {
  for (const config of [{ challengeAfter: true }, { manualAfter: true }]) {
    const f = createAppFixture(t, config)
    const res = await f.call({
      operation: 'act',
      tabId: 't1',
      steps: [
        { action: 'click', target: '登录' },
        { action: 'click', target: '新建私有主题域' },
      ],
    })
    assert.equal(res.quickDecision.status, 'needs_user')
    assert.equal(f.getState().released, 1)
    assert.equal(f.acts.length, 1)
  }
})

test('semantic act rejects clearly when JEV quickBrowser is unavailable, disabled mid-turn, or misconfigured', async t => {
  const broker = { async request() { return { tabId: 't1' } } }
  const dispatch = browserDispatcher(broker, { threadId: 't', turnId: 'r' }, new AbortController().signal, undefined)
  await assert.rejects(
    dispatch({ operation: 'act', tabId: 't1', steps: [{ action: 'click', target: '登录' }] }),
    /Local quick decision unavailable/,
  )
  await assert.rejects(
    dispatch({ operation: 'act', tabId: 't1', action: 'click', target: '登录' }),
    /Local quick decision unavailable/,
  )
  await assert.rejects(
    dispatch({ operation: 'open', url: appUrl, steps: [{ action: 'click', target: '登录' }] }),
    /Local quick decision unavailable/,
  )
  await assert.rejects(
    dispatch({ operation: 'open', url: appUrl, research: [{ focus: 'x' }] }),
    /Unsupported browser parameter: research/,
  )
  await assert.rejects(
    dispatch({ operation: 'snapshot', tabId: 't1', steps: [{ action: 'click', target: '登录' }] }),
    /steps is only supported on act or open/,
  )
  await assert.rejects(
    dispatch({ operation: 'act', tabId: 't1', steps: [] }),
    /Expected 1 or more interaction steps/,
  )

  const f = createAppFixture(t, { cli: true })
  f.manager.requested = false
  await assert.rejects(
    f.call({ operation: 'act', tabId: 't1', steps: [{ action: 'click', target: '登录' }] }),
    /Local quick decision unavailable/,
  )
  await assert.rejects(
    f.call({ operation: 'act', tabId: 't1', action: 'click', target: '登录' }),
    /Local quick decision unavailable/,
  )
  assert.equal(f.acts.length, 0)
})

test('single-step semantic act returns needs_user when human owns tab and never leaks raw act without locator', async t => {
  const f = createAppFixture(t, { manualAtStatus: true })
  const res = await f.call({ operation: 'act', tabId: 't1', action: 'click', target: '登录' })
  assert.equal(res.quickDecision.status, 'needs_user')
  assert.equal(f.acts.length, 0)
})

test('open + steps opens localhost URL and runs login flow in one call', async t => {
  const f = createAppFixture(t, { cli: true })
  const res = await f.call({
    operation: 'open',
    url: appUrl,
    steps: [
      { action: 'type', target: '用户名', text: 'dana', clear: true },
      { action: 'click', target: '登录' },
    ],
  })
  assert.equal(res.quickDecision.status, 'completed')
  assert.equal(res.url, 'http://localhost:15173/workspace')
  assert.equal(f.getState().username, 'dana')
})

test('ephemeral per-snapshot ref prefixes do not stall click settling and equal-length text changes are detected', async t => {
  let seq = 0, statusText = '待审核'
  const stop = new AbortController()
  const options = { threadId: 't', turnId: 'r', canApprove: () => true, text: '审批', signal: stop.signal }
  const manager = {
    requested: true,
    async acquire() {
      return {
        signal: stop.signal, release() {},
        worker: { capacity: 1, async decide() { return { index: 0, ms: 1 } } },
      }
    },
  }
  const broker = {
    async request(_, cmd) {
      if (cmd.operation === 'status') return { tabId: 't1', url: 'http://localhost:15173/review', title: '审批' }
      if (cmd.operation === 'act') { statusText = '已通过'; return { tabId: 't1', done: true } }
      const prefix = 'rnd' + (++seq)
      return {
        tabId: 't1', url: 'http://localhost:15173/review', title: '审批', text: statusText,
        accessibilityTree: 'button "通过" [ref=' + prefix + '-0]',
        nodes: [node(prefix + '-0', 'button', '通过', { clickable: true })],
        readyState: 'complete',
      }
    },
  }
  const dispatch = browserDispatcher(broker, options, stop.signal, browserDecisions(options, manager))
  const t0 = performance.now()
  const res = await dispatch({ operation: 'act', tabId: 't1', action: 'click', target: '通过' })
  const elapsed = performance.now() - t0
  assert.equal(res.quickDecision.status, 'completed')
  assert.equal(res.text, '已通过')
  // 2 confirmation snapshots (~150ms) instead of stalling to the 2500ms budget.
  assert.ok(elapsed < 1000, 'expected fast settle with rotating refs, took ' + Math.round(elapsed) + 'ms')
})

test('scroll with target matches control via JEV while scroll without target scrolls window, and wait_for rejects target', async t => {
  const f = createAppFixture(t, { cli: true })
  const res = await f.call({
    operation: 'act',
    tabId: 't1',
    steps: [
      { action: 'scroll', deltaY: 200 },
      { action: 'scroll', target: '登录', deltaY: 120 },
    ],
  })
  assert.equal(res.quickDecision.status, 'completed')
  assert.equal(f.acts.length, 2)
  assert.equal(f.acts[0].locator, undefined)
  assert.equal(f.acts[0].deltaY, 200)
  assert.equal(f.acts[1].locator, 'aria-ref=b-login')
  assert.equal(f.acts[1].deltaY, 120)

  await assert.rejects(
    f.call({ operation: 'act', tabId: 't1', steps: [{ action: 'wait_for', target: '登录' }] }),
    /does not support target/,
  )
})
