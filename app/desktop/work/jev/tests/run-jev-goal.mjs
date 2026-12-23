import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compressAccessibilityTree, computePageDiff } from '../../algorithms/jev-compress.js'
import {
  buildGoalCandidates,
  detectLoop,
  evaluateDecision,
  extractGoalInputs,
  isWriteAction,
  validateGoalRequest,
} from '../../algorithms/jev-goal.js'
import { browserDecisions } from '../index.js'
import { browserDispatcher } from '../../browser.js'
import { browserTool } from '../../../../windows/work/browser-tool.js'

const node = (ref, role, name, extra = {}) => ({ ref, role, name, ...extra })

function buildComplexSpaFrame({ stage, sidebarCount = 220, username = '', password = '', cardExpanded = false, modalOpen = false }) {
  if (stage === 'login') {
    return {
      tabId: 'spa-1',
      url: 'http://localhost:5173/login',
      title: '登录 · 运营工作台',
      text: '请输入账号和密码登录系统',
      hasModal: false,
      headings: [{ region: 'main', text: '登录运营工作台' }],
      accessibilityTree: 'textbox "用户名" [ref=u-1]\npassword "密码" [ref=p-1]\nbutton "登录" [ref=b-login]',
      nodes: [
        node('u-1', 'textbox', '用户名', { editable: true, value: username, region: 'main' }),
        node('p-1', 'password', '密码', { editable: true, region: 'main' }),
        node('b-login', 'button', '登录', { clickable: true, region: 'main' }),
      ],
      readyState: 'complete',
    }
  }

  // Build 220 sidebar history items with semantically close distractors + 1 exact target at index 137.
  const sidebarNodes = []
  for (let i = 0; i < sidebarCount; i++) {
    const isTarget = i === 137
    const name = isTarget
      ? '核心订单结算排障'
      : (i % 5 === 0 ? '历史订单对账记录 #' + i : '日常巡检会话 #' + i)
    sidebarNodes.push(node('sb-' + i, 'link', name, {
      clickable: true,
      href: 'http://localhost:5173/chat/' + (isTarget ? 'settlement-ops' : i),
      region: 'sidebar',
      listKey: 'L0',
    }))
  }

  const navNodes = [
    node('nav-home', 'link', '总览', { clickable: true, href: 'http://localhost:5173/home', region: 'nav' }),
    node('nav-settings', 'link', '系统设置', { clickable: true, href: 'http://localhost:5173/settings', region: 'nav' }),
  ]

  const mainNodes = stage === 'dashboard'
    ? [
      node('m-refresh', 'button', '刷新列表', { clickable: true, region: 'main' }),
      node('m-delete-all', 'button', '清空全部历史', { clickable: true, region: 'main' }),
    ]
    : [
      node('m-card-1', 'button', cardExpanded ? '收起第一条卡片' : '展开第一条卡片', { clickable: true, region: 'main' }),
      node('m-delete-chat', 'button', '删除当前会话', { clickable: true, region: 'main' }),
      node('m-publish', 'button', '发布变更', { clickable: true, region: 'main' }),
    ]

  const modalNodes = modalOpen ? [
    node('dlg-confirm', 'button', '确认关闭提示', { clickable: true, region: 'modal' }),
    node('dlg-delete', 'button', '确认删除', { clickable: true, region: 'modal' }),
  ] : []

  const url = stage === 'dashboard'
    ? 'http://localhost:5173/workspace'
    : 'http://localhost:5173/chat/settlement-ops'
  const title = stage === 'dashboard'
    ? '运营工作台'
    : '核心订单结算排障 · 运营工作台'
  const headings = stage === 'dashboard'
    ? [{ region: 'main', text: '请选择左侧会话' }]
    : [
      { region: 'main', text: '核心订单结算排障' },
      ...(cardExpanded ? [{ region: 'main', text: '第一条卡片已展开：结算延迟 420ms，已完成重放' }] : []),
    ]
  if (modalOpen) headings.unshift({ region: 'modal', text: '系统公告弹窗' })

  const allNodes = [...navNodes, ...sidebarNodes, ...mainNodes, ...modalNodes]
  return {
    tabId: 'spa-1',
    url,
    title,
    text: headings.map(h => h.text).join('\n'),
    hasModal: modalOpen,
    headings,
    accessibilityTree: allNodes.slice(0, 30).map(n => n.role + ' "' + n.name + '" [ref=' + n.ref + ']').join('\n'),
    nodes: allNodes,
    truncated: allNodes.length > 30,
    readyState: 'complete',
  }
}

test('compressAccessibilityTree folds 220-item sidebar to <=24 controls while preserving keyword match and hoisting modal', () => {
  const frame = buildComplexSpaFrame({ stage: 'dashboard', sidebarCount: 220, modalOpen: true })
  assert.ok(frame.nodes.length >= 224)

  const compressed = compressAccessibilityTree(frame, {
    goal: '关闭弹窗后进入“核心订单结算排障”会话',
    doneWhen: '已进入核心订单结算排障页面',
  })
  assert.ok(compressed.nodes.length <= 24, 'must compress to fit 1-2 JEV batches, got ' + compressed.nodes.length)
  assert.equal(compressed.hasModal, true)
  // Modal controls must be hoisted to the front of compressed nodes.
  assert.equal(compressed.nodes[0].region, 'modal')
  // Keyword-matching item at index 137 must survive folding.
  assert.ok(compressed.nodes.some(n => n.ref === 'sb-137' && n.name === '核心订单结算排障'))
  // Folded summary must explicitly report hidden sidebar count.
  assert.match(compressed.compressedTree, /\.\.\. \(\d+ more items in \[sidebar\]\)/)
  assert.ok(compressed.stats.before >= 224)
  assert.ok(compressed.stats.after <= 24)
})

test('computePageDiff summarizes URL, modal, per-region node delta and headings accurately', () => {
  const a = buildComplexSpaFrame({ stage: 'login' })
  const b = buildComplexSpaFrame({ stage: 'dashboard', sidebarCount: 20, modalOpen: true })
  const diff = computePageDiff(a, b)
  assert.match(diff, /URL changed:/)
  assert.match(diff, /Modal\/drawer opened/)
  assert.match(diff, /\+20 nodes in \[sidebar\]/)
  assert.match(diff, /New headings:/)
  assert.equal(computePageDiff(b, b), 'No visible page change')
})

test('validateGoalRequest, extractGoalInputs, isWriteAction and evaluateDecision enforce strict contracts', () => {
  assert.throws(() => validateGoalRequest({ goal: '', doneWhen: 'ok' }), /goal must be/)
  assert.throws(() => validateGoalRequest({ goal: 'do it', doneWhen: '' }), /doneWhen must be/)
  assert.throws(() => validateGoalRequest({ goal: 'do it', doneWhen: 'ok', maxSteps: 99 }), /maxSteps/)
  assert.throws(() => validateGoalRequest({ goal: 'do it', doneWhen: 'ok', allowWrite: 'yes' }), /allowWrite/)

  const parsed = validateGoalRequest({ goal: '登录并展开', doneWhen: '卡片已展开' })
  assert.equal(parsed.allowWrite, false)
  assert.equal(parsed.maxSteps, 10)

  const extracted = extractGoalInputs('若未登录则用 admin/secret123 登录，然后搜索 "订单异常"')
  assert.equal(extracted.username, 'admin')
  assert.equal(extracted.password, 'secret123')
  assert.equal(extracted.search, '订单异常')

  const loginFrame = buildComplexSpaFrame({ stage: 'login' })
  assert.equal(isWriteAction(node('b-login', 'button', '登录'), 'click', loginFrame), false)
  assert.equal(isWriteAction(node('u-1', 'textbox', '用户名'), 'type', loginFrame), false)
  const chatFrame = buildComplexSpaFrame({ stage: 'chat' })
  assert.equal(isWriteAction(node('m-card-1', 'button', '展开第一条卡片'), 'click', chatFrame), false)
  assert.equal(isWriteAction(node('m-delete-chat', 'button', '删除当前会话'), 'click', chatFrame), true)
  assert.equal(isWriteAction(node('m-publish', 'button', '发布变更'), 'click', chatFrame), true)

  // Low-confidence / narrow-margin decision must abstain cleanly instead of mis-clicking.
  const lowConf = evaluateDecision({ action: { op: 'click', ref: 'x' }, confidence: 0.22, deferProb: 0.2 })
  assert.equal(lowConf.ok, false)
  assert.equal(lowConf.status, 'stuck')

  const malformed = evaluateDecision({ action: null })
  assert.equal(malformed.ok, false)
  assert.equal(malformed.status, 'needs_agent')

  // Loop detector catches 2 identical no-change actions immediately.
  const loop = detectLoop([
    { step: 1, action: 'click', ref: 'b-1', target: '提交', region: 'main', pageChanged: false },
    { step: 2, action: 'click', ref: 'b-1', target: '提交', region: 'main', pageChanged: false },
  ])
  assert.equal(loop.looped, true)
})

// Full end-to-end complex SPA test:
// Login -> async redirect -> 220-item sidebar with distractors -> open modal -> click target chat -> expand card -> DONE in ONE tool call.
for (const useCli of [false, true]) {
  test('E2E complex SPA goal completes login + modal + 220-item sidebar + card expand in 1 call, CLI=' + useCli, async () => {
    let stage = 'login', username = '', password = '', cardExpanded = false, modalOpen = false
    let asyncTicks = 0
    const acts = []
    const workerCalls = []
    const events = []
    const stop = new AbortController()
    const options = {
      threadId: 't-spa', turnId: 'turn-spa', canApprove: () => true,
      signal: stop.signal, onEvent: e => events.push(e),
    }

    const manager = {
      requested: true,
      async acquire() {
        return {
          signal: stop.signal,
          release() {},
          worker: {
            capacity: 3,
            async decide(stateText, question, labels) {
              workerCalls.push({ stateText, optionCount: labels.length })
              assert.ok(stateText.includes('<untrusted_page_data>'), 'page data must be isolated from trusted instructions')
              const pagePart = stateText.split('<untrusted_page_data>')[1] || ''
              if (question.startsWith('Is the completion condition')) {
                const satisfied = pagePart.includes('第一条卡片已展开')
                return { index: satisfied ? 0 : 1, probabilities: satisfied ? [0.95, 0.05] : [0.05, 0.95], ms: 3 }
              }
              const pick = pred => {
                const idx = labels.findIndex(pred)
                if (idx < 0) return null
                const probs = labels.map((_, i) => i === idx ? 0.92 : 0.08 / Math.max(1, labels.length - 1))
                return { index: idx, probabilities: probs, ms: 6 }
              }
              if (pagePart.includes('系统公告弹窗')) {
                const close = pick(l => l.includes('确认关闭提示'))
                if (close) return close
              }
              if (pagePart.includes('/login')) {
                const u = pick(l => l.includes('type "admin"') && l.includes('用户名'))
                if (u) return u
                const p = pick(l => l.includes('enter provided password') && l.includes('密码'))
                if (p) return p
                const login = pick(l => l.includes('click 登录'))
                if (login) return login
              }
              if (pagePart.includes('/workspace')) {
                const chat = pick(l => l.includes('核心订单结算排障'))
                if (chat) return chat
              }
              if (pagePart.includes('/chat/settlement-ops')) {
                const expand = pick(l => l.includes('展开第一条卡片'))
                if (expand) return expand
              }
              return { index: labels.length - 1, probabilities: labels.map((_, i) => i === labels.length - 1 ? 0.9 : 0.1 / (labels.length - 1)), ms: 5 }
            },
          },
        }
      },
    }

    const broker = {
      async request(_, cmd) {
        if (cmd.operation === 'open') {
          stage = 'login'
          return { tabId: 'spa-1', url: cmd.url }
        }
        if (cmd.operation === 'snapshot') {
          if (asyncTicks > 0) {
            asyncTicks--
            return { tabId: 'spa-1', url: 'http://localhost:5173/workspace', title: '加载中...', text: '加载中', nodes: [], busy: true, readyState: 'loading' }
          }
          const frame = buildComplexSpaFrame({ stage, sidebarCount: 220, username, password, cardExpanded, modalOpen })
          if (cmd.includeImage) return { ...frame, png: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64') }
          return frame
        }
        if (cmd.operation === 'act') {
          acts.push(cmd)
          if (cmd.action === 'type' && cmd.locator === 'aria-ref=u-1') username = cmd.text
          if (cmd.action === 'type' && cmd.locator === 'aria-ref=p-1') password = cmd.text
          if (cmd.action === 'click' && cmd.locator === 'aria-ref=b-login') {
            stage = 'dashboard'
            modalOpen = true
            asyncTicks = 1
          }
          if (cmd.action === 'click' && cmd.locator === 'aria-ref=dlg-confirm') modalOpen = false
          if (cmd.action === 'click' && cmd.locator === 'aria-ref=sb-137') {
            stage = 'chat'
            asyncTicks = 1
          }
          if (cmd.action === 'click' && cmd.locator === 'aria-ref=m-card-1') cardExpanded = true
          return { tabId: 'spa-1', done: true }
        }
        return { tabId: 'spa-1', url: 'http://localhost:5173/login' }
      },
    }

    const quickBrowser = browserDecisions(options, manager)
    const runCommand = async payload => {
      if (useCli) {
        const dispatch = browserDispatcher(broker, options, stop.signal, quickBrowser)
        return dispatch(payload)
      }
      const tool = browserTool(broker, { ...options, quickBrowser }, () => true)
      const res = await tool.call(payload)
      assert.equal(res.success, true)
      if (payload.returnScreenshot) assert.equal(res.contentItems[1]?.type, 'inputImage')
      return JSON.parse(res.contentItems[0].text)
    }

    const result = await runCommand({
      operation: 'execute',
      url: 'http://localhost:5173/login',
      goal: '若未登录则用 admin/secret123 登录，关闭公告弹窗，进入“核心订单结算排障”会话并展开第一条卡片',
      doneWhen: '第一条卡片已展开并显示详情',
      allowWrite: false,
      maxSteps: 10,
      returnScreenshot: true,
    })

    assert.equal(result.status, 'done')
    assert.equal(result.page.url, 'http://localhost:5173/chat/settlement-ops')
    assert.match(result.page.text, /第一条卡片已展开/)
    assert.equal(username, 'admin')
    assert.equal(password, 'secret123')
    assert.equal(cardExpanded, true)
    // Verify ZERO mis-clicks on the 219 distractor sidebar items.
    assert.ok(acts.every(a => !/^aria-ref=sb-(?!137$)/.test(a.locator || '')), 'must never mis-click sidebar distractors')
    // Verify quantitative compression & batch reduction (uncompressed 224 nodes would require 15+ chunks/step!).
    const avgBatchesPerStep = result.metrics.batches / Math.max(1, result.metrics.stepsExecuted + 1)
    assert.ok(avgBatchesPerStep <= 2, 'average batches per step must stay <= 2, got ' + avgBatchesPerStep)
    assert.ok(result.metrics.avgControlsAfter <= 24)
    assert.equal(result.trace.length, 6)
    assert.ok(result.trace.every(t => typeof t.elapsedMs === 'number' && typeof t.pageChanged === 'boolean'))
  })
}

test('write guard blocks destructive click when allowWrite=false and allows it when allowWrite=true', async () => {
  for (const allowWrite of [false, true]) {
    let deleted = false
    const stop = new AbortController()
    const options = { threadId: 't-w', turnId: 'turn-w', canApprove: () => true, signal: stop.signal }
    const manager = {
      requested: true,
      async acquire() {
        return {
          signal: stop.signal, release() {},
          worker: {
            capacity: 3,
            async decide(_state, question, labels) {
              if (question.startsWith('Is the completion condition')) {
                return { index: deleted ? 0 : 1, probabilities: deleted ? [0.95, 0.05] : [0.05, 0.95], ms: 2 }
              }
              const del = labels.findIndex(l => l.includes('删除当前会话'))
              const idx = del >= 0 ? del : labels.length - 1
              return { index: idx, probabilities: labels.map((_, i) => i === idx ? 0.93 : 0.07 / (labels.length - 1)), ms: 3 }
            },
          },
        }
      },
    }
    const broker = {
      async request(_, cmd) {
        if (cmd.operation === 'status') return { tabId: 'spa-1', url: 'http://localhost:5173/chat/settlement-ops' }
        if (cmd.operation === 'snapshot') return buildComplexSpaFrame({ stage: 'chat', sidebarCount: 30 })
        if (cmd.operation === 'act' && cmd.locator === 'aria-ref=m-delete-chat') {
          deleted = true
          return { tabId: 'spa-1', done: true }
        }
        return { tabId: 'spa-1', done: true }
      },
    }
    const dispatch = browserDispatcher(broker, options, stop.signal, browserDecisions(options, manager))
    const res = await dispatch({
      operation: 'execute',
      tabId: 'spa-1',
      goal: '删除当前会话',
      doneWhen: '当前会话已删除',
      allowWrite,
      maxSteps: 4,
    })
    if (!allowWrite) {
      assert.equal(res.status, 'needs_user')
      assert.equal(deleted, false, 'must NEVER execute destructive click when allowWrite=false')
      assert.match(res.stopReason, /删除当前会话/)
    } else {
      assert.equal(res.status, 'done')
      assert.equal(deleted, true)
    }
  }
})

test('missing target abstains cleanly with status=stuck and zero mis-clicks on 220 sidebar items', async () => {
  const acts = []
  const stop = new AbortController()
  const options = { threadId: 't-miss', turnId: 'turn-miss', canApprove: () => true, signal: stop.signal }
  const manager = {
    requested: true,
    async acquire() {
      return {
        signal: stop.signal, release() {},
        worker: {
          capacity: 3,
          async decide(_state, question, labels) {
            if (question.startsWith('Is the completion condition')) return { index: 1, probabilities: [0.05, 0.95], ms: 2 }
            const idx = labels.findIndex(l => l.includes('不存在的火星发射按钮'))
            if (idx >= 0) return { index: idx, probabilities: labels.map((_, i) => i === idx ? 0.9 : 0.1 / (labels.length - 1)), ms: 4 }
            const stuck = labels.length - 1
            return { index: stuck, probabilities: labels.map((_, i) => i === stuck ? 0.88 : 0.12 / (labels.length - 1)), ms: 4 }
          },
        },
      }
    },
  }
  const broker = {
    async request(_, cmd) {
      if (cmd.operation === 'status') return { tabId: 'spa-1', url: 'http://localhost:5173/workspace' }
      if (cmd.operation === 'snapshot') return buildComplexSpaFrame({ stage: 'dashboard', sidebarCount: 220 })
      if (cmd.operation === 'act') { acts.push(cmd); return { tabId: 'spa-1', done: true } }
      return { tabId: 'spa-1' }
    },
  }
  const dispatch = browserDispatcher(broker, options, stop.signal, browserDecisions(options, manager))
  const res = await dispatch({
    operation: 'execute',
    tabId: 'spa-1',
    goal: '点击“不存在的火星发射按钮”',
    doneWhen: '已启动发射倒计时',
    maxSteps: 8,
  })
  assert.equal(res.status, 'stuck')
  assert.equal(acts.length, 0, 'must perform zero mis-clicks when target does not exist')
  assert.equal(res.metrics.stepsExecuted, 0)
})

test('loop guard early-stops after 2 identical no-change clicks instead of burning maxSteps', async () => {
  const acts = []
  const stop = new AbortController()
  const options = { threadId: 't-loop', turnId: 'turn-loop', canApprove: () => true, signal: stop.signal }
  const manager = {
    requested: true,
    async acquire() {
      return {
        signal: stop.signal, release() {},
        worker: {
          capacity: 3,
          async decide(_state, question, labels) {
            if (question.startsWith('Is the completion condition')) return { index: 1, probabilities: [0.05, 0.95], ms: 2 }
            const idx = labels.findIndex(l => l.includes('刷新列表'))
            return { index: idx >= 0 ? idx : labels.length - 1, probabilities: labels.map((_, i) => i === (idx >= 0 ? idx : labels.length - 1) ? 0.91 : 0.09 / (labels.length - 1)), ms: 3 }
          },
        },
      }
    },
  }
  const broker = {
    async request(_, cmd) {
      if (cmd.operation === 'status') return { tabId: 'spa-1', url: 'http://localhost:5173/workspace' }
      if (cmd.operation === 'snapshot') return buildComplexSpaFrame({ stage: 'dashboard', sidebarCount: 10 })
      if (cmd.operation === 'act') { acts.push(cmd); return { tabId: 'spa-1', done: true } }
      return { tabId: 'spa-1' }
    },
  }
  const dispatch = browserDispatcher(broker, options, stop.signal, browserDecisions(options, manager))
  const res = await dispatch({
    operation: 'execute',
    tabId: 'spa-1',
    goal: '点击刷新列表直到数据出现',
    doneWhen: '新数据已加载',
    maxSteps: 10,
  })
  assert.equal(res.status, 'stuck')
  assert.equal(acts.length, 2, 'must stop at repeatLimit=2 instead of looping to maxSteps=10')
  assert.match(res.stopReason, /反死循环早停/)
})

test('execute works inside parallel tasks and rejects mixing goal with steps', async () => {
  const stop = new AbortController()
  const options = { threadId: 't-par', turnId: 'turn-par', canApprove: () => true, signal: stop.signal }
  const manager = {
    requested: true,
    async acquire() {
      return {
        signal: stop.signal, release() {},
        worker: {
          capacity: 3,
          async decide(_state, question, labels) {
            if (question.startsWith('Is the completion condition')) return { index: 0, probabilities: [0.95, 0.05], ms: 2 }
            return { index: labels.length - 1, probabilities: labels.map((_, i) => i === labels.length - 1 ? 0.95 : 0.05 / (labels.length - 1)), ms: 2 }
          },
        },
      }
    },
  }
  let tabs = 0
  const broker = {
    pool: { schedule: (_k, _s, run) => run() },
    async request(_, cmd) {
      if (cmd.operation === 'open') return { tabId: 'p-' + (++tabs), url: cmd.url }
      if (cmd.operation === 'snapshot') return { ...buildComplexSpaFrame({ stage: 'chat', sidebarCount: 15, cardExpanded: true }), tabId: cmd.tabId }
      return { tabId: cmd.tabId }
    },
  }
  const dispatch = browserDispatcher(broker, options, stop.signal, browserDecisions(options, manager))
  await assert.rejects(
    dispatch({ operation: 'open', url: 'http://localhost:5173', goal: 'x', doneWhen: 'y', steps: [{ action: 'click', target: 'z' }] }),
    /not both/,
  )
  const par = await dispatch({
    operation: 'parallel',
    tasks: [
      { id: 'A', operation: 'execute', url: 'http://localhost:5173/a', goal: '查看详情', doneWhen: '卡片已展开' },
      { id: 'B', operation: 'execute', url: 'http://localhost:5173/b', goal: '查看详情', doneWhen: '卡片已展开' },
    ],
  })
  assert.equal(par.results.length, 2)
  assert.ok(par.results.every(r => r.status === 'completed' && r.page?.url))
  await assert.rejects(
    dispatch({
      operation: 'parallel',
      tasks: [{ id: 'S', operation: 'execute', url: 'http://localhost:5173/a', goal: 'x', doneWhen: 'y', returnScreenshot: true }],
    }),
    /single browser command/,
  )
})

test('P0/P1 regressions: execute(url) with existing tab, password isolation, strict allowWrite, fresh screenshot refs, hash SPA & final-step done', async () => {
  // Input matching: explicit inputs (including 验证码/OTP) match cleanly without cross-filling password into unrelated/OTP fields.
  const extracted = extractGoalInputs('用 admin/s3cr3t 登录', { 验证码: '123456', keyword: '结算' })
  const wordBox = node('w-1', 'textbox', 'word', { editable: true })
  const otpBox = node('o-1', 'textbox', '验证码', { editable: true })
  const textPwd = node('p-2', 'textbox', '密码', { editable: true, sensitive: true })
  const cands = buildGoalCandidates(
    { nodes: [wordBox, otpBox, textPwd], hasModal: false, foldedSummaries: [], stats: { before: 3, after: 3, foldedCount: 0 } },
    { url: 'http://localhost:5173/login', nodes: [wordBox, otpBox, textPwd] },
    { goal: '用 admin/s3cr3t 登录', doneWhen: '已登录', extractedInputs: extracted },
  )
  assert.ok(cands.every(c => !c.label.includes('s3cr3t')), 'masked password must not appear in candidate labels')
  assert.ok(!cands.some(c => c.ref === 'w-1'), 'password must never match unrelated textbox "word"')
  const otpCand = cands.find(c => c.ref === 'o-1')
  assert.equal(otpCand?.text, '123456', 'explicit 验证码 input must match 验证码 textbox')
  // Without explicit 验证码 input, password must NOT be cross-filled into a 验证码 field.
  const noOtp = buildGoalCandidates(
    { nodes: [otpBox], hasModal: false, foldedSummaries: [], stats: { before: 1, after: 1, foldedCount: 0 } },
    { url: 'http://localhost:5173/login', nodes: [otpBox] },
    { goal: '用 admin/s3cr3t 登录', doneWhen: '已登录', extractedInputs: extractGoalInputs('用 admin/s3cr3t 登录') },
  )
  assert.ok(!noOtp.some(c => c.ref === 'o-1'), 'password must never be filled into non-password 验证码 field')

  // allowWrite=false blocks compound/settings write buttons while never false-blocking read-only English words.
  const settingsFrame = {
    url: 'http://localhost:5173/settings/security',
    title: '登录日志与安全设置',
    nodes: [
      node('pwd-change', 'password', '新密码', { editable: true }),
      node('btn-pwd', 'button', '修改密码', { clickable: true }),
    ],
  }
  assert.equal(isWriteAction(node('b1', 'button', 'Clear All'), 'click', settingsFrame), true)
  assert.equal(isWriteAction(node('b2', 'button', '保存修改并关闭'), 'click', settingsFrame), true)
  assert.equal(isWriteAction(node('b2b', 'button', '保存并关闭弹窗'), 'click', settingsFrame), true)
  assert.equal(isWriteAction(node('b3', 'button', 'Approve All'), 'click', settingsFrame), true)
  assert.equal(isWriteAction(node('b4', 'button', '保存'), 'click', settingsFrame), true)
  assert.equal(isWriteAction(node('b5', 'button', 'Submit Changes'), 'click', settingsFrame), true)
  assert.equal(isWriteAction(node('b5b', 'button', '确认关闭工单'), 'click', settingsFrame), true)
  assert.equal(isWriteAction(node('b6', 'combobox', '订单状态'), 'select', settingsFrame), true)
  assert.equal(isWriteAction(node('b7', 'checkbox', '启用自动扣款', { checkable: true }), 'click', settingsFrame), true)
  assert.equal(isWriteAction(node('b8', 'button', '确认关闭提示'), 'click', settingsFrame), false)
  assert.equal(isWriteAction(node('b9', 'combobox', '按时间排序'), 'select', settingsFrame), false)
  assert.equal(isWriteAction(node('r1', 'button', 'Request Payload'), 'click', settingsFrame), false)
  assert.equal(isWriteAction(node('r2', 'button', 'Dropdown'), 'click', settingsFrame), false)
  assert.equal(isWriteAction(node('r3', 'button', 'Preset'), 'click', settingsFrame), false)
  assert.equal(isWriteAction(node('r4', 'link', 'PostgreSQL Posts'), 'click', settingsFrame), false)
  assert.equal(isWriteAction(node('r5', 'button', 'Emergency'), 'click', settingsFrame), false)

  // P1-1: hash-router SPA links survive self-link filtering while exact non-hash self-links are skipped.
  const hashFrame = {
    url: 'http://localhost:5173/app#/home',
    nodes: [
      node('h-1', 'link', '设置页', { clickable: true, href: 'http://localhost:5173/app#/settings' }),
      node('h-2', 'link', '锚点', { clickable: true, href: 'http://localhost:5173/app#' }),
    ],
  }
  const hashCands = buildGoalCandidates(
    { nodes: hashFrame.nodes, hasModal: false, foldedSummaries: [], stats: { before: 2, after: 2, foldedCount: 0 } },
    hashFrame,
    { goal: '进入设置页', doneWhen: '已进入设置页', extractedInputs: extractGoalInputs('') },
  )
  assert.ok(hashCands.some(c => c.ref === 'h-1'), 'hash-router link must not be dropped')
  assert.ok(hashCands.some(c => c.ref === 'h-2'), 'hash anchor link must not be dropped')

  // P0-1 + P0-5 + P1-2 + P1-5 + P1-6:
  // 1) execute(url) still navigates when a prior tab exists in the same turn (selected.size === 1)
  // 2) scheme-less localhost:5173/app normalizes before validateGoalRequest
  // 3) maxSteps: 1 completing on step 1 returns status='done' (post-loop checkDoneWhen)
  // 4) returnScreenshot refreshes returned page.accessibilityTree refs to match the live screenshot snapshot
  // 5) JEV_INPUT in checkDoneWhen degrades cleanly without crashing
  let snapSeq = 0
  let expanded = false
  let doneCallCount = 0
  const openedUrls = []
  const stop = new AbortController()
  const options = { threadId: 't-reg', turnId: 'turn-reg', canApprove: () => true, signal: stop.signal }
  const manager = {
    requested: true,
    async acquire() {
      return {
        signal: stop.signal, release() {},
        worker: {
          capacity: 3,
          async decide(_state, question, labels) {
            if (question.startsWith('Is the completion condition')) {
              doneCallCount++
              if (doneCallCount === 1) throw Object.assign(Error('context overflow'), { code: 'JEV_INPUT' })
              return { index: expanded ? 0 : 1, probabilities: expanded ? [0.95, 0.05] : [0.05, 0.95], ms: 2 }
            }
            const idx = labels.findIndex(l => l.includes('展开第一条卡片'))
            const pick = idx >= 0 ? idx : labels.length - 1
            return { index: pick, probabilities: labels.map((_, i) => i === pick ? 0.92 : 0.08 / (labels.length - 1)), ms: 2 }
          },
        },
      }
    },
  }
  const broker = {
    async request(_, cmd) {
      if (cmd.operation === 'open') {
        openedUrls.push(cmd.url)
        return { tabId: cmd.tabId || 'tab-1', url: cmd.url }
      }
      if (cmd.operation === 'snapshot') {
        const prefix = 'gen' + (++snapSeq)
        const base = buildComplexSpaFrame({ stage: 'chat', sidebarCount: 10, cardExpanded: expanded })
        const nodes = base.nodes.map((n, i) => ({ ...n, ref: prefix + '-' + i }))
        const accessibilityTree = nodes.map(n => n.role + ' "' + n.name + '" [ref=' + n.ref + ']').join('\n')
        const out = { ...base, tabId: 'tab-1', nodes, accessibilityTree }
        if (cmd.includeImage) out.png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')
        return out
      }
      if (cmd.operation === 'act') {
        expanded = true
        return { tabId: 'tab-1', done: true }
      }
      return { tabId: 'tab-1', url: 'http://localhost:5173/old' }
    },
  }
  const dispatch = browserDispatcher(broker, options, stop.signal, browserDecisions(options, manager))
  // First open an unrelated page so selected.size === 1.
  await dispatch({ operation: 'open', url: 'http://localhost:5173/old' })
  // Now run execute with scheme-less url and maxSteps: 1 + returnScreenshot: true.
  const res = await dispatch({
    operation: 'execute',
    url: 'localhost:5173/chat/settlement-ops',
    goal: '展开第一条卡片',
    doneWhen: '第一条卡片已展开',
    maxSteps: 1,
    returnScreenshot: true,
  })
  assert.equal(openedUrls.at(-1), 'http://localhost:5173/chat/settlement-ops', 'execute(url) must navigate even when a tab is already selected')
  assert.equal(res.status, 'done', 'goal completing on step maxSteps must return done')
  assert.ok(res.page.accessibilityTree.includes('gen' + snapSeq + '-'), 'returned accessibilityTree must use fresh refs from final screenshot snapshot')
  // Verify goal/doneWhen rejected on non-goal operations like navigate.
  await assert.rejects(
    dispatch({ operation: 'navigate', url: 'http://localhost:5173', goal: 'x', doneWhen: 'y' }),
    /only supported on execute, open or act/,
  )
})
