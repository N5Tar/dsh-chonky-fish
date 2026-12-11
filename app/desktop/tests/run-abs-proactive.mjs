/**
 * 桌面版 ABS 行动与主动搭话端到端测试（不触碰真实 ~/.dsh / ~/.chonkyfish，模型用本地假 OpenAI SSE 服务）。
 *
 *   node app/desktop/tests/run-abs-proactive.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { ROUTES } from '../../../core/contracts/spec.js'
import { sanitizeAbsConfig } from '../../../core/modules/abs/config.js'
import { createAbsService } from '../../../core/modules/abs/service.js'
import { createAbsStore } from '../../../core/modules/abs/store.js'
import { createResources } from '../../shared/resources/index.js'
import { platform } from '../../shared/platform/index.js'
import { createAbsActivityRepository } from '../../shared/storage/abs/sqlite.js'
import { createDesktopAbsHost } from '../abs-host.js'
import { createFishRuntime } from '../fish-runtime.js'
import { install as installProactive } from '../modules/proactive.js'
import { startPageServer } from '../page-server.js'

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error })
  }
}

/** 本地假 OpenAI SSE：支持文本回复、tool_calls、以及可选的延迟门控。 */
async function fakeModel(script) {
  const requests = []
  let index = 0
  let gate = null
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      requests.push(body)
      if (gate) await gate()
      const step = script[Math.min(index, script.length - 1)]
      index += 1
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      if (step.tool) {
        const args = JSON.stringify(step.tool.arguments || {})
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: step.tool.id || 'call_1', type: 'function', function: { name: step.tool.name, arguments: args } }] }, finish_reason: 'tool_calls' }] })}\n\n`)
      } else {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: step.text } }] })}\n\n`)
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    requests,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    setGate(fn) { gate = fn },
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

async function waitUntil(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitUntil timeout')
    await new Promise(resolve => setTimeout(resolve, 15))
  }
}

await test('ABS host: environment() 仅在有 web_search 时报告 search.available=true', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-abs-env-'))
  try {
    const runtime = createFishRuntime({
      sessionFile: join(dir, 'chat-session.json'),
      getProvider: () => null,
    })
    const host = createDesktopAbsHost({ chat: runtime })
    const before = await host.environment()
    assert.equal(before.ownerSession.available, true)
    assert.equal(before.ownerSession.sessionId, runtime.sessionId)
    assert.equal(before.ownerSession.busy, false)
    assert.equal(before.search.available, false)
    assert.equal(before.search.reason, 'search-capability-unavailable')

    const unregister = runtime.tools.register({
      name: 'web_search',
      description: 'search',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      execute: async () => ({ sources: [], truncated: false }),
    })
    const after = await host.environment()
    assert.equal(after.search.available, true)
    unregister()
    assert.equal((await host.environment()).search.available, false)

    host.close()
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('ABS surfaceAction: 作为隐藏旁白投递、回复进入 getMessages()、busy 时拒绝', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-abs-surface-'))
  const model = await fakeModel([{ text: '鱼鱼去逛完回来啦' }])
  let releaseTurn = null
  const turnHold = new Promise(resolve => { releaseTurn = resolve })
  try {
    const runtime = createFishRuntime({
      sessionFile: join(dir, 'chat-session.json'),
      getProvider: () => ({ baseUrl: model.baseUrl, model: 'm', apiKey: 'k' }),
    })
    const host = createDesktopAbsHost({ chat: runtime })
    const activities = []
    host.subscribeActivity(item => activities.push(item))

    // 1. 正常 surfaceAction 投递为隐藏旁白，且鱼鱼回复出现在 getMessages()
    const accepted = await host.surfaceAction({
      text: '我想去网上逛逛，看看有没有新鲜的东西。',
      intent: 'browse',
      selectionId: 'sel-1',
      reviewId: 'rev-1',
      messageId: 'msg-1',
      expectedSessionId: runtime.sessionId,
    })
    assert.equal(accepted.accepted, true)
    assert.equal(accepted.status, 'accepted')
    assert.equal(accepted.messageId, 'msg-1')

    await waitUntil(() => !runtime.isRunning() && runtime.getMessages().length === 1)
    const messages = runtime.getMessages()
    assert.equal(messages.length, 1)
    assert.equal(messages[0].role, 'fish')
    assert.equal(messages[0].text, '鱼鱼去逛完回来啦')

    const entries = runtime.getEntries()
    const injected = entries.find(entry => entry.role === 'user')
    assert.equal(injected.visible, false)
    assert.equal(injected.source.kind, 'chonkyfish-abs-action')
    assert.equal(injected.source.intent, 'browse')
    assert.equal(injected.source.selectionId, 'sel-1')
    assert.equal(injected.source.reviewId, 'rev-1')
    assert.equal(injected.source.messageId, 'msg-1')

    // 2. runtime 忙时拒绝并给出 agent-busy
    model.setGate(() => turnHold)
    const pendingSend = runtime.send('主人说话了')
    await waitUntil(() => runtime.isRunning())
    const envBusy = await host.environment()
    assert.equal(envBusy.ownerSession.busy, true)
    const rejected = await host.surfaceAction({
      text: '再逛一次',
      intent: 'browse',
      selectionId: 'sel-2',
      reviewId: 'rev-2',
      messageId: 'msg-2',
      expectedSessionId: runtime.sessionId,
    })
    assert.equal(rejected.accepted, false)
    assert.equal(rejected.definitive, true)
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.reason, 'agent-busy')

    releaseTurn()
    await pendingSend
    host.close()
    runtime.close()
  } finally {
    releaseTurn?.()
    await model.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('ABS 观测与活动：工具事件产出探索观测，且与 absService / SQLite 闭环', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-abs-obs-'))
  const resources = createResources({ env: {}, homeRoot: dir })
  await resources.ensureLayout()
  const model = await fakeModel([
    { text: '先看一下待办和日程' },
    { tool: { id: 'call_ws', name: 'web_search', arguments: { q: 'chonkyfish' } } },
    { tool: { id: 'call_bash', name: 'bash', arguments: { command: `python3 ${join(resources.paths.personalProfile, 'tools', 'cdp.py')} ws://127.0.0.1:9333/devtools/page/1 eval "document.title"`, workdir: resources.paths.workspace } } },
    { tool: { id: 'call_write', name: 'write', arguments: { path: join(resources.paths.memory, 'note.md'), content: '记住今天学会的事' } } },
    { tool: { id: 'call_abs_state', name: 'read', arguments: { path: join(resources.paths.abs, 'state.json') } } },
    { text: '看完了，记进笔记啦' },
  ])
  let absService = null
  try {
    const runtime = createFishRuntime({
      sessionFile: join(dir, 'desktop', 'chat-session.json'),
      getProvider: () => ({ baseUrl: model.baseUrl, model: 'm', apiKey: 'k' }),
    })
    runtime.tools.register({
      name: 'web_search',
      description: 'search',
      execute: async () => ({ sources: [{ url: 'https://example.org/news', title: 'News' }], truncated: false }),
    })
    runtime.tools.register({
      name: 'bash',
      description: 'bash',
      execute: async () => 'Example News Page',
    })
    runtime.tools.register({
      name: 'write',
      description: 'write',
      execute: async args => ({ path: args.path, operation: 'create' }),
    })
    runtime.tools.register({
      name: 'read',
      description: 'read',
      execute: async args => ({ path: args.path, lines: [{ number: 1, text: 'secret abs state' }] }),
    })

    const host = createDesktopAbsHost({ chat: runtime, resources })
    runtime.on('owner/message', () => host.recordOwnerMessage())
    const observations = []
    host.subscribeObservation(obs => observations.push(obs))

    const absStore = await createAbsStore({ directory: resources.paths.abs, syncDirectory: platform.syncDirectory })
    const activityStore = createAbsActivityRepository({ dbPath: resources.paths.absActivityDatabase, DatabaseSync })
    const cfg = sanitizeAbsConfig({
      mode: 'active',
      activationCooldownMinutes: 0,
      reviewMinRealGapMinutes: 0,
      restHours: { enabled: false, start: '23:00', end: '08:00' },
    })
    let clock = Date.now()
    absService = await createAbsService({
      store: absStore,
      activityStore,
      host,
      getConfig: () => cfg,
      now: () => clock,
      logger: { warn() {} },
    })

    // 第一次唤醒：默认先选 review_pending（feedback: false）
    const firstWake = await absService.wake('manual')
    assert.equal(firstWake.delivered, true)
    assert.equal(firstWake.actionSelection.intent, 'review_pending')
    await waitUntil(() => !runtime.isRunning() && runtime.getMessages().some(m => m.text === '先看一下待办和日程'))

    // 推进 10 分钟（review_pending 仍在 2 小时免疫期），第二次唤醒选 study，并执行工具调用
    clock += 10 * 60000
    await absService.syncClock()
    const wake = await absService.wake('manual')
    assert.equal(wake.delivered, true)
    assert.equal(wake.actionSelection.intent, 'study')
    await waitUntil(() => !runtime.isRunning() && runtime.getMessages().some(m => m.text === '看完了，记进笔记啦'))
    // 等待串行化的 ingestObservation / ingestActivity 落库
    await absService.syncClock()

    const explorations = observations.filter(obs => obs.kind === 'exploration')
    assert.equal(explorations.some(obs => obs.activity === 'web_search' && obs.result === 'explore_content_found' && obs.sources === 1), true)
    assert.equal(explorations.some(obs => obs.activity === 'browse' && obs.result === 'local_content_found' && /^[a-f0-9]{64}$/.test(obs.evidenceKey)), true)
    assert.equal(explorations.some(obs => obs.activity === 'write' && obs.result === 'local_content_found'), true)
    // ABS 自己的 state 目录绝不计为探索观测
    assert.equal(explorations.some(obs => obs.activity === 'read'), false)

    const today = new Date(clock)
    const from = new Date(today.getTime() - 86400000).toISOString()
    const to = new Date(today.getTime() + 86400000).toISOString()
    const activities = absService.activities({ from, to, limit: 10 })
    const episode = activities.episodes.find(item => item.reviewId === wake.reviewId)
    assert.ok(episode)
    assert.equal(episode.claimedStatus, 'claimed')
    assert.equal(episode.inputStatus, 'appended')
    assert.equal(episode.turnStatus, 'completed')
    assert.equal(episode.result, 'verified')
    assert.ok(episode.actionSelection?.visibleAt)
    const verifiedEvidence = episode.evidence.filter(item => item.status === 'verified')
    assert.equal(verifiedEvidence.length, 3)
    assert.deepEqual(verifiedEvidence.map(item => item.kind), ['web_search', 'bash', 'write'])

    // 验证 owner/message 事件会产出 owner_message 观测并写入 lastOwnerMessage
    await runtime.send('在吗')
    await absService.syncClock()
    assert.equal(observations.some(obs => obs.kind === 'owner_message' && obs.sessionId === runtime.sessionId), true)
    assert.equal(absService.inspect().lastOwnerMessage?.sessionId, runtime.sessionId)

    runtime.close()
  } finally {
    await absService?.close()
    await model.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('Proactive 模块：路由投递、未读计数、panelFocused 清零与只读拦截', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-proactive-page-'))
  const model = await fakeModel([
    { text: '主人，刚刚想到一件事' },
    { text: '专注中也要记得喝水呀' },
    { text: '切走之后我又悄悄冒个泡' },
  ])
  const server = await startPageServer({ homeRoot: home, dshRunning: false, logger: { warn() {} } })
  try {
    const base = `http://127.0.0.1:${server.port}`
    await fetch(`${base}/chonkyfish/models`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ activeId: 'p', providers: [{ id: 'p', name: 'P', baseUrl: model.baseUrl, model: 'm', apiKey: 'k' }] }),
    })

    // 启动时已自动注册 desktop 会话到桌面自己的 proactive.json
    const initial = await (await fetch(`${base}${ROUTES.proactive}`)).json()
    assert.equal(initial.activeSessionId, 'desktop')
    assert.equal(initial.unreadCount, 0)
    assert.equal(initial.panelFocused, false)
    const diskProactive = JSON.parse(readFileSync(join(home, 'desktop', 'proactive.json'), 'utf8'))
    assert.equal(diskProactive.activeSessionId, 'desktop')

    // 未聚焦时主动搭话：投递成功且 unreadCount + 1，回复出现在 getMessages()，旁白不作为主人发言
    const send1 = await (await fetch(`${base}${ROUTES.proactive}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ narration: '跟主人打个招呼' }),
    })).json()
    assert.equal(send1.ok, true)
    assert.equal(send1.sessionId, 'desktop')
    assert.equal(send1.unreadCount, 1)
    await waitUntil(() => !server.runtime.isRunning() && server.runtime.getMessages().length === 1)
    assert.equal(server.runtime.getMessages()[0].role, 'fish')
    assert.equal(server.runtime.getMessages()[0].text, '主人，刚刚想到一件事')
    const injectedEntry = server.runtime.getEntries().find(entry => entry.id === send1.messageId)
    assert.equal(injectedEntry.visible, false)
    assert.equal(injectedEntry.source.kind, 'chonkyfish-nudge')

    // 显式指定不存在的会话：拒绝且不猜会话、不加未读
    const wrongRes = await fetch(`${base}${ROUTES.proactive}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'other-session', narration: '不应该送出去' }),
    })
    assert.equal(wrongRes.status, 409)
    const wrongBody = await wrongRes.json()
    assert.equal(wrongBody.ok, false)
    assert.equal(wrongBody.error, 'no-agent')
    assert.equal((await (await fetch(`${base}${ROUTES.proactive}`)).json()).unreadCount, 1)

    // 主聊天聚焦：清零未读；聚焦期间主动搭话不加未读
    const focusRes = await fetch(`${base}${ROUTES.session}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'desktop', panelFocused: true }),
    })
    assert.equal(focusRes.status, 200)
    const focusBody = await focusRes.json()
    assert.equal(focusBody.unreadCount, 0)
    assert.equal(focusBody.panelFocused, true)

    const send2 = await (await fetch(`${base}${ROUTES.proactive}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ narration: '聚焦中搭话' }),
    })).json()
    assert.equal(send2.ok, true)
    assert.equal(send2.unreadCount, 0)
    await waitUntil(() => !server.runtime.isRunning() && server.runtime.getMessages().length === 2)

    // 离开主聊天再搭话 -> 未读 +1，再通过 unread/clear 路由清零
    await fetch(`${base}${ROUTES.session}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'desktop', panelFocused: false }),
    })
    const send3 = await (await fetch(`${base}${ROUTES.proactive}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })).json()
    assert.equal(send3.ok, true)
    assert.equal(send3.unreadCount, 1)
    await waitUntil(() => !server.runtime.isRunning() && server.runtime.getMessages().length === 3)

    const clearRes = await (await fetch(`${base}${ROUTES.proactiveUnreadClear}`, { method: 'POST' })).json()
    assert.equal(clearRes.ok, true)
    assert.equal(clearRes.unreadCount, 0)
    assert.equal(clearRes.panelFocused, true)
  } finally {
    await server.close()
    await model.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('Proactive 模块：无活跃会话时拒绝（不猜会话），且 readOnly 模式禁止写入', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-proactive-no-session-'))
  try {
    const resources = createResources({ env: {}, homeRoot: dir })
    await resources.ensureLayout()
    const runtime = createFishRuntime({
      sessionFile: join(dir, 'desktop', 'chat-session.json'),
      getProvider: () => null,
    })
    const installed = installProactive(runtime, {
      resources,
      desktopResources: resources,
      autoRegisterActiveSession: false,
    })
    const result = await installed.send({})
    assert.equal(result.ok, false)
    assert.equal(result.error, 'no-panel-session')
    assert.equal(installed.inspect().unreadCount, 0)
    installed.close()
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // 只读模式：不落盘写入、不装触发写路由，GET 只读可用
  const roHome = mkdtempSync(join(tmpdir(), 'cf-proactive-ro-'))
  mkdirSync(join(roHome, 'chonkyfish'), { recursive: true })
  writeFileSync(join(roHome, 'chonkyfish', 'proactive.json'), JSON.stringify({ version: 2, activeSessionId: 'dsh-fish', unreadCount: 2 }))
  const roServer = await startPageServer({ homeRoot: roHome, dshRunning: true, sendTurn: async () => ({ text: 'ok' }) })
  try {
    const base = `http://127.0.0.1:${roServer.port}`
    const getRes = await (await fetch(`${base}${ROUTES.proactive}`)).json()
    assert.equal(getRes.readOnly, true)
    assert.equal(getRes.activeSessionId, 'dsh-fish')
    assert.equal(getRes.unreadCount, 2)
    assert.equal(existsSync(join(roHome, 'desktop', 'proactive.json')), false)

    const postRes = await fetch(`${base}${ROUTES.proactive}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(postRes.status, 409)
    assert.equal((await postRes.json()).error, 'PROACTIVE_HOSTED_BY_DSH')

    const sessionRes = await fetch(`${base}${ROUTES.session}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'desktop', panelFocused: true }),
    })
    assert.equal(sessionRes.status, 409)
  } finally {
    await roServer.close()
    rmSync(roHome, { recursive: true, force: true })
  }
})

for (const item of results) {
  if (!item.ok) {
    console.error('FAIL', item.name)
    console.error(item.error)
    process.exitCode = 1
  } else {
    console.log('ok', item.name)
  }
}
if (results.some(item => !item.ok)) process.exit(1)
console.log(`${results.length} passed`)
