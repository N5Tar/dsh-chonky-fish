import assert from 'node:assert/strict'
import { Readable } from 'node:stream'

import { createAbsService } from '../service.js'
import { createAbsHttpHandler } from '../../../../app/dsh/adapters/abs/http.js'
import { createState } from '../core.js'
import { sanitizeAbsConfig, mergeAbsConfig } from '../config.js'

const start = Date.parse('2026-11-07T00:00:00Z')
const noDecay = { drives: { social: { decayPerHour: 0 } } }

async function setup(overrides = {}, seed, options = {}) {
  let clock = options.realStart ?? start, cfg = sanitizeAbsConfig(overrides), saved = seed ? structuredClone(seed) : null, callback
  const records = [], deliveries = [], activityRows = new Map(), activityEvents = []
  let acceptance = () => ({ accepted: true, status: 'accepted', sessionId: 'fish', messageId: 'msg-' + deliveries.length })
  const store = {
    read: () => structuredClone(saved),
    async commit(value, rows) { if (saved) assert.ok(value.revision >= saved.revision); saved = structuredClone(value); records.push(...structuredClone(rows)); await options.onCommit?.(value, rows) },
    records: ({ limit }) => records.slice(-limit),
    async close() {},
  }
  const actionSelections = new Map()
  // Mirrors the repository: only an enqueued review_pending moves the review signal.
  let reviewPendingAt = options.lastReviewPendingAt === undefined ? new Date(clock).toISOString() : options.lastReviewPendingAt
  const enqueuedAt = { review_pending: reviewPendingAt, study: new Date(clock).toISOString(), browse: new Date(clock).toISOString(), ...(options.lastEnqueuedAt ?? {}) }
  const enqueuedScore = { ...(options.lastEnqueuedScore ?? {}) }
  const activityStore = {
    recoverOpen() {}, startRuntime() { return 'runtime-test' }, touchRuntime() {}, closeRuntime() {}, prune() {}, close() {},
    recordWake(row) { activityRows.set(row.episodeId, structuredClone(row)); return true },
    recordEvidence(row) { activityEvents.push(structuredClone(row)); return true }, recordTurn(row) { activityEvents.push(structuredClone(row)); return true },
    setAnnotation: async row => row, reportChoice: async row => row,
    query: ({ from, to, limit = 100, offset = 0 }) => ({ window: { from, to, timeZone: 'Asia/Shanghai', complete: false, runtimeWindows: [], gaps: [] }, summary: { episodes: 0, opportunities: 0, totalWakes: 0, notStarted: 0, verified: 0, deferred: 0, failed: 0, unknown: 0 }, episodes: [], interests: [], page: { limit, offset, total: 0, hasMore: false } }),
    recordActionSelection(row) {
      const dispatchStatus = row.intent == null ? 'suppressed' : row.mode === 'shadow' ? 'preview' : 'reserved'
      const persisted = { ...structuredClone(row), dispatchStatus, created: true, reason: row.reason ?? (row.intent == null ? 'no_candidate' : 'selected') }
      actionSelections.set(row.selectionId, persisted)
      return structuredClone(persisted)
    },
    resolveActionSelection({ selectionId, dispatchStatus, at, reason }) {
      const prior = actionSelections.get(selectionId) ?? { selectionId }
      const resolved = { ...prior, dispatchStatus, at, ...(reason != null ? { reason } : {}) }
      actionSelections.set(selectionId, resolved)
      if (dispatchStatus === 'enqueued' && prior.intent) {
        enqueuedAt[prior.intent] = at
        enqueuedScore[prior.intent] = prior.score ?? null
      }
      return structuredClone(resolved)
    },
    actionContext() { return { remindedWorkStreakIds: [] } },
    lastEnqueued(intent) {
      if (!Object.hasOwn(enqueuedAt, intent)) return { at: null, score: null }
      const at = enqueuedAt[intent]
      return { at, score: at == null ? null : (Object.hasOwn(enqueuedScore, intent) ? enqueuedScore[intent] : 1) }
    },
    lastIntentAmong(intents) {
      const rows = [...actionSelections.values()].filter((row) => intents.includes(row.intent))
      return rows.at(-1)?.intent ?? null
    },
    findActionSelection(key) { return actionSelections.get(key?.selectionId) ?? null },
    markActionVisible() { return true },
    recordAttempt() {},
  }
  const host = {
    async environment() { return { ownerSession: { available: true, sessionId: 'fish' }, search: { available: true } } },
    async surfaceAction({ canDeliver, ...payload }) {
      const block = canDeliver?.()
      if (block) return { accepted: false, definitive: true, status: 'rejected', reason: block }
      const outcome = acceptance()
      if (outcome.accepted === false && outcome.definitive !== false) outcome.definitive = true
      if (outcome.accepted !== false) deliveries.push(structuredClone(payload))
      return outcome
    },
    setActionSelectionLookup() {},
    subscribeObservation(fn) { callback = fn; return () => { callback = null } },
    subscribeActivity(fn) { activityEvents.push(fn); return () => {} }, activityReportScope() { return null }, boundSessionId() { return 'fish' },
    close() {},
  }
  const service = await createAbsService({ store, activityStore, host, getConfig: () => cfg, now: () => clock, logger: { warn() {} }, ...(options.timers ? { timers: options.timers } : {}) })
  return {
    service, records, deliveries,
    get state() { return saved },
    get activityRows() { return activityRows },
    now: () => clock,
    advanceMinutes: (minutes) => { clock += minutes * 60000 },
    advanceMs: (ms) => { clock += ms },
    configure: (patch) => { cfg = mergeAbsConfig(cfg, patch) },
    cfg: () => cfg,
    observe: (observation) => callback?.(observation),
    setAcceptance: (fn) => { acceptance = fn },
    close: () => service.close(),
  }
}
let passed = 0
async function test(name, fn) { await fn(); console.log('PASS', name); passed++ }

await test('flush saves observations queued immediately before desktop shutdown', async () => {
  const f = await setup({ mode: 'active' })
  f.observe({ kind: 'owner_message', sessionId: 'fish', seq: 1, at: new Date(f.now()).toISOString() })
  f.observe({ kind: 'owner_message', sessionId: 'fish', seq: 2, at: new Date(f.now()).toISOString() })
  await f.service.flush()
  await f.close()
  assert.equal(f.state.lastOwnerMessage.seq, 2)
})

await test('rest blocks timer/manual/activation at 120x and resumes once at 08:00', async () => {
  const realStart = Date.parse('2026-11-07T23:00:00+08:00')
  const f = await setup({ mode: 'active', timeScale: 120, activationCooldownMinutes: 0 }, null, { realStart })
  for (const cause of ['timer', 'manual', 'transition']) assert.equal((await f.service.wake(cause)).reason, 'REST_HOURS')
  assert.equal(f.deliveries.length, 0)
  const view = f.service.inspect().clockView
  assert.equal(view.rest.resting, true)
  assert.equal(view.nextWakeRealAt, '2026-11-08T00:00:00.000Z')
  f.observe({ kind: 'owner_message', sessionId: 'fish', seq: 1, at: new Date(f.now()).toISOString() })
  await f.service.syncClock()
  assert.ok(f.state.lastOwnerMessage)
  const seed = f.state; await f.close()
  const g = await setup({ mode: 'active', timeScale: 120, activationCooldownMinutes: 0 }, seed, { realStart: realStart + 8 * 3600000 })
  assert.equal((await g.service.wake('manual')).reason, 'REST_HOURS')
  g.advanceMinutes(60)
assert.equal((await g.service.wake('timer')).delivered, true)
  assert.equal((await g.service.wake('timer')).reason, 'NOT_DUE')
  assert.equal(g.deliveries.length, 1)
  await g.close()
})

await test('future deadlines inside rest are shown at morning and disabling rest takes effect', async () => {
  const f = await setup({ mode: 'active', activationCooldownMinutes: 0 }, null, { realStart: Date.parse('2026-11-07T22:00:00+08:00'), lastEnqueuedAt: { study: null } })
  assert.equal((await f.service.wake('timer')).delivered, true)
  assert.equal(f.service.inspect().clockView.nextWakeRealAt, '2026-11-08T00:00:00.000Z')
  f.advanceMinutes(120)
  assert.equal((await f.service.wake('manual')).reason, 'REST_HOURS')
  f.configure({ restHours: { enabled: false } })
assert.equal((await f.service.wake('timer')).delivered, true)
  await f.close()
})

await test('rest timer polls configuration without repeated wakes or audit writes', async () => {
  let callback, delay
  const timers = { setTimeout(fn, ms) { callback = fn; delay = ms; return { unref() {} } }, clearTimeout() {} }
  const f = await setup({ mode: 'active', activationCooldownMinutes: 0 }, null, { realStart: Date.parse('2026-11-07T23:30:00+08:00'), timers })
  await f.service.wake('manual'); f.service.start()
  const count = f.records.length
  assert.equal(delay, 30000)
  for (let i = 0; i < 3; i++) { f.advanceMinutes(.5); callback(); await f.service.syncClock() }
  assert.equal(f.records.length, count)
  assert.equal(f.deliveries.length, 0)
  f.configure({ timeScale: 0 }); await f.service.syncClock()
  assert.equal(f.service.inspect().clockView.nextWakeRealAt, null)
  await f.close()
})

await test('shadow computes and previews without delivering anything', async () => {
  const f = await setup({}, null, { lastEnqueuedAt: { study: null } })
  const result = await f.service.wake('timer')
  assert.equal(result.delivered, false)
  assert.equal(result.reason, 'SHADOW_PREVIEW_ONLY')
  assert.equal(f.deliveries.length, 0)
  assert.equal(f.state.lastReview, null)
  assert.ok(f.state.nextWakeAt)
  assert.ok(result.actionSelection)
  assert.equal(result.actionSelection.intent, 'study')
  assert.equal(result.actionSelection.dispatchStatus, 'preview')
  assert.equal(f.records.find((row) => row.type === 'WakeRecord').gate, 'SHADOW_PREVIEW_ONLY')
  await f.close()
})

await test('shadow keeps previewing review_pending without resetting its signal', async () => {
  const f = await setup({ drives: { social: { decayPerHour: 0 } } }, null, { lastReviewPendingAt: null })
  const first = await f.service.wake('timer')
  assert.equal(first.actionSelection.intent, 'review_pending')
  assert.equal(first.actionSelection.dispatchStatus, 'preview')
  f.advanceMinutes(30)
  const second = await f.service.wake('manual')
  assert.equal(second.actionSelection.intent, 'review_pending', 'a preview is not an enqueued review, so the review stays due')
  assert.equal(second.actionSelection.dispatchStatus, 'preview')
  assert.equal(f.deliveries.length, 0)
  const view = f.service.inspect().actionSignals.find(row => row.intent === 'review_pending')
  assert.equal(view.value, 1)
  await f.close()
})

await test('active delivers one review only after activation cooldown', async () => {
  const later = new Date(start + 3 * 3600000).toISOString()
  const f = await setup({ mode: 'active' }, null, { lastEnqueuedAt: { review_pending: later, browse: later } })
  const first = await f.service.wake('manual')
  assert.equal(first.delivered, false)
  assert.equal(first.reason, 'ACTIVATION_COOLDOWN')
  assert.equal(f.deliveries.length, 0)
  f.advanceMinutes(121)
const second = await f.service.wake('timer')
  assert.equal(second.delivered, true)
  assert.equal(f.deliveries.length, 1)
  const review = f.deliveries[0]
  assert.ok(review.text.includes('前面记下的学习线'))
  for (const word of ['web_search', '目标', '任务', '请']) assert.ok(!review.text.includes(word))
  assert.equal(f.state.lastReview.status, 'delivered')
  assert.equal(f.state.lastReview.messageId, f.deliveries[0].messageId)
  assert.ok(f.records.some((row) => row.type === 'ActionDispatch'))
  assert.equal(f.state.nextWakeAt, new Date(Date.parse(f.state.lastReview.at) + 120 * 60000).toISOString())
  await f.close()
})

await test('scheduled reviews respect the interval; manual review bypasses the schedule', async () => {
  const f = await setup({ mode: 'active', drives: { } })
  await f.service.wake('timer'); f.advanceMinutes(121); await f.service.wake('timer')
  assert.equal(f.deliveries.length, 1)
  f.advanceMinutes(5)
  assert.equal((await f.service.wake('timer')).reason, 'NOT_DUE')
  assert.equal(f.deliveries.length, 1)
assert.equal((await f.service.wake('manual')).delivered, true)
  assert.equal(f.deliveries.length, 2)
  await f.close()
})

await test('real-time minimum gap prevents flooding under acceleration', async () => {
  const f = await setup({ mode: 'active', timeScale: 60, reviewIntervalMinutes: 10, drives: { social: { decayPerHour: 0, initialSatisfaction: 0 } } }, null, { lastEnqueuedAt: { study: new Date(start - 39 * 60000).toISOString() } })
  f.observe({ kind: 'owner_message', sessionId: 'fish', seq: 1, at: new Date(f.now()).toISOString() })
  await f.service.wake('timer')
  f.advanceMinutes(1) // 60 ABS minutes, past activation
assert.equal((await f.service.wake('timer')).delivered, true)
  assert.equal(f.deliveries.length, 1)
  const next = Date.parse(f.state.nextWakeAt)
  f.advanceMs(10000) // 10 real seconds = 10 ABS minutes, but the real gap is 10 real minutes
  assert.ok(next > f.now())
  assert.equal((await f.service.wake('timer')).reason, 'NOT_DUE')
  assert.equal(f.deliveries.length, 1)
  f.advanceMinutes(10)
assert.equal((await f.service.wake('timer')).delivered, true)
  await f.close()
})

await test('pause blocks delivery and keeps state frozen', async () => {
  const f = await setup({ mode: 'active', drives: { } })
  await f.service.wake('timer'); f.advanceMinutes(121)
  f.configure({ timeScale: 0 }); await f.service.syncClock()
  const frozen = f.service.inspect().clockView.virtualNow
  f.advanceMinutes(30)
  assert.equal((await f.service.wake('timer')).reason, 'TIME_PAUSED')
  assert.equal(f.deliveries.length, 0)
  assert.equal(f.service.inspect().clockView.virtualNow, frozen)
  await f.close()
})

await test('delivery failure is recorded without inventing success', async () => {
  const f = await setup({ mode: 'active', drives: { } })
  f.setAcceptance(() => ({ accepted: false, status: 'rejected', reason: 'agent-busy', definitive: true }))
  await f.service.wake('timer'); f.advanceMinutes(121)
const result = await f.service.wake('timer')
  assert.equal(result.delivered, false)
  assert.equal(result.reason, 'agent-busy')
  assert.equal(f.state.lastReview.status, 'failed')
  assert.ok(f.records.some((row) => row.type === 'ActionDispatch'))
  assert.ok(!f.records.some((row) => row.type === 'ReviewFailed'))
  await f.close()
})

await test('owner messages raise social satisfaction once per record', async () => {
  const f = await setup(noDecay)
  const before = f.state.drives.social.satisfaction
  f.observe({ kind: 'owner_message', sessionId: 'fish', seq: 11, at: new Date(f.now()).toISOString() })
  await f.service.syncClock()
  assert.ok(Math.abs(f.state.drives.social.satisfaction - before - .05) < 1e-12)
  assert.ok(f.state.lastOwnerMessage)
  f.observe({ kind: 'owner_message', sessionId: 'fish', seq: 11, at: new Date(f.now()).toISOString() })
  await f.service.syncClock()
  assert.ok(Math.abs(f.state.drives.social.satisfaction - before - .05) < 1e-12)
  assert.equal(f.state.observations.filter((row) => row.kind === 'owner_message').length, 1)
  await f.close()
})

await test('verified exploration updates the chat hook and does not move social satisfaction', async () => {
  const f = await setup(noDecay)
  const before = f.state.drives.social.satisfaction
  f.observe({ kind: 'exploration', result: 'explore_no_usable_content', sessionId: 'fish', seq: 20, at: new Date(f.now()).toISOString(), sources: 0 })
  await f.service.syncClock()
  assert.equal(f.state.drives.social.satisfaction, before)
  assert.equal(f.state.lastExploration.resultKind, 'explore_no_usable_content')
  f.observe({ kind: 'exploration', result: 'explore_content_found', sessionId: 'fish', seq: 21, at: new Date(f.now()).toISOString(), sources: 3 })
  await f.service.syncClock()
  assert.equal(f.state.drives.social.satisfaction, before)
  assert.equal(f.state.lastExploration.sources, 3)
  assert.equal(f.records.some((row) => row.type === 'FeedbackApplied'), false)
  await f.close()
})

await test('ledger records social decay with real timestamps', async () => {
  const f = await setup({ timeScale: 120, drives: { social: { initialSatisfaction: .98, decayPerHour: 0.008 } } })
  f.advanceMinutes(10); await f.service.wake('timer')
  const row = f.state.changeLedger.filter((row) => row.reason === 'natural_decay' && row.driveId === 'social').at(-1)
  assert.ok(row)
  assert.equal(row.realAt, new Date(f.now()).toISOString())
  await f.close()
})

await test('a search result updates the chat hook without moving social satisfaction', async () => {
  const f = await setup({ mode: 'active' }, null, { lastEnqueuedAt: { review_pending: new Date(start + 3 * 3600000).toISOString(), browse: new Date(start + 3 * 3600000).toISOString() } })
  await f.service.wake('timer'); f.advanceMinutes(121); await f.service.wake('timer')
  const before = f.state.drives.social.satisfaction
  f.observe({ kind: 'exploration', result: 'explore_content_found', sessionId: 'fish', seq: 30, at: new Date(f.now()).toISOString(), sources: 2 })
  await f.service.syncClock()
  assert.equal(f.state.drives.social.satisfaction, before)
  assert.equal(f.state.lastExploration.sources, 2)
  assert.equal(f.deliveries.length, 1)
  await f.close()
})

await test('restart keeps state and does not replay missed reviews', async () => {
  const f = await setup({ mode: 'active', drives: { } })
  await f.service.wake('timer'); f.advanceMinutes(121); await f.service.wake('timer')
  const snapshot = structuredClone(f.state)
  await f.close()
  const g = await setup({ mode: 'active' }, snapshot, { realStart: start + 600000 })
  assert.equal(g.service.inspect().lastReview.status, 'delivered')
  assert.equal(g.deliveries.length, 0)
  assert.ok(g.service.inspect().nextWakeAt)
  const result = await g.service.wake('timer')
  assert.equal(result.delivered, false)
  assert.ok(['NOT_DUE', 'ACTIVATION_COOLDOWN'].includes(result.reason))
  await g.close()
})

await test('fields from retired ABS versions are dropped on startup, drives and clock survive', async () => {
  const saved = createState(start)
  Object.assign(saved, { motivations: [{ id: 'old-motivation' }], executions: [], history: [], proposalIds: ['old-proposal'],
    budget: { day: '2026-11-07', llmCalls: 3 }, activeInitialized: true, evaluationOnlyPending: false, lastInternalProposalAt: '2026-11-07T00:00:00.000Z' })
  const f = await setup({}, saved)
  for (const key of ['motivations', 'executions', 'history', 'proposalIds', 'budget', 'activeInitialized', 'evaluationOnlyPending', 'lastInternalProposalAt']) {
    assert.equal(key in f.state, false, key)
  }
  assert.ok(!f.records.some((row) => row.type === 'StateMigrated'), 'no migration audit record is written')
  assert.ok(f.state.drives.social.satisfaction > 0)
  await f.close()
})

await test('60x and 1x produce identical internal state for the same ABS elapsed time', async () => {
  const flatSocial = { drives: { social: { decayPerHour: 0 } } }
  const normal = await setup(flatSocial)
  const fast = await setup({ ...flatSocial, timeScale: 60 })
  await normal.service.wake('timer')
  await fast.service.wake('timer')
  normal.advanceMinutes(120)
  fast.advanceMinutes(2)
  await normal.service.wake('timer')
  await fast.service.wake('timer')
  assert.deepEqual(normal.state.drives, fast.state.drives)
  assert.equal(normal.state.nextWakeAt, fast.state.nextWakeAt)
  assert.equal(fast.service.inspect().clockView.nextWakeRealAt, new Date(start + 4 * 60000).toISOString())
  await normal.close(); await fast.close()
})

await test('clock scale changes are persisted without delivering', async () => {
  const f = await setup({ mode: 'active', drives: { } })
  await f.service.wake('timer'); f.advanceMinutes(121); await f.service.wake('timer')
  const deliveries = f.deliveries.length
  f.configure({ timeScale: 60 })
  await f.service.syncClock()
  assert.equal(f.deliveries.length, deliveries)
  assert.ok(f.records.some((row) => row.type === 'ClockScaleChanged'))
  assert.equal(f.service.inspect().clockView.timeScale, 60)
  await f.close()
})

await test('review_pending wins when never reviewed, and study uses its own clock afterwards', async () => {
  const f = await setup({ mode: 'active', activationCooldownMinutes: 0, drives: { social: { decayPerHour: 0 } } }, null, { lastReviewPendingAt: null, lastEnqueuedAt: { study: null } })
  const first = await f.service.wake('timer')
  assert.equal(first.delivered, true)
  assert.equal(first.actionSelection.intent, 'review_pending')
  assert.match(f.deliveries[0].text, /日程和待办/)
  f.advanceMinutes(60)
  const before = f.state.drives.social.satisfaction
  const second = await f.service.wake('manual')
  assert.equal(second.actionSelection.intent, 'study', 'study was never run, so its own clock is saturated while review is inside two hours')
  assert.match(f.deliveries[1].text, /学习线/)
  assert.equal(f.state.drives.social.satisfaction, before, 'selection alone never changes social satisfaction')
  await f.close()
})

await test('review_pending waits for its two-hour minimum interval, then takes the slot when nothing else is ready', async () => {
  const f = await setup({ mode: 'active', activationCooldownMinutes: 0, drives: { social: { decayPerHour: 0 } } }, null, { lastReviewPendingAt: null, lastEnqueuedAt: { study: new Date(start + 100 * 60000).toISOString(), browse: new Date(start + 30 * 60000).toISOString() } })
  const first = await f.service.wake('timer')
  assert.equal(first.actionSelection.intent, 'review_pending')
  f.advanceMinutes(15)
  const early = await f.service.wake('manual')
  assert.equal(early.actionSelection.intent, null, 'fifteen minutes after a review nothing is ready, and review_pending is inside its interval')
  f.advanceMinutes(106)
  const later = await f.service.wake('manual')
  assert.equal(later.actionSelection.intent, 'review_pending', 'two hours after the last review it fills the idle slot')
  assert.ok(later.actionSelection.score < 0.1, 'at a low score, so any ready action would outrank it')
  await f.close()
})

await test('study and browse are chosen from their own clocks', async () => {
  const f = await setup({ mode: 'active', activationCooldownMinutes: 0 }, null, { lastEnqueuedAt: { study: null, browse: null } })
  const first = await f.service.wake('manual')
  f.advanceMinutes(10)
  const second = await f.service.wake('manual')
  assert.equal(first.actionSelection.intent, 'study', 'equal saturated scores keep registry order')
  assert.equal(second.actionSelection.intent, 'browse', 'after study is enqueued, browse still has its own saturated clock')
  await f.close()
})

await test('memory writes update the chat hook and do not change social satisfaction', async () => {
  const f = await setup({ drives: { social: { decayPerHour: 0 } } })
  const before = f.state.drives.social.satisfaction
  const key = (n) => n.toString(16).padStart(64, '0')
  const memoryWrite = (n, at) => ({ kind: 'exploration', result: 'local_content_found', activity: 'write', sessionId: 'fish', seq: n, turn: n, evidenceKey: key(n), at })
  const day1 = '2026-11-07T10:00:00.000Z'
  for (let n = 1; n <= 4; n++) { f.observe(memoryWrite(n, day1)); await f.service.syncClock() }
  assert.equal(f.state.drives.social.satisfaction, before)
  assert.equal(f.state.lastExploration.activity, 'write')
  assert.equal(f.state.dailyEvidence, undefined, 'no daily counter is kept')
  await f.close()
})

await test('browse results without a verified object do not count as learning and feed the chat hook only when verified', async () => {
  const f = await setup(noDecay)
  f.observe({ kind: 'exploration', result: 'unverified_activity', activity: 'browse', sessionId: 'fish', seq: 1, turn: 1, at: new Date(f.now()).toISOString() })
  await f.service.syncClock()
  assert.ok(!f.state.lastExploration, 'unverified browse leaves no exploration hook')
  f.observe({ kind: 'exploration', result: 'local_content_found', activity: 'browse', sessionId: 'fish', seq: 2, turn: 2, evidenceKey: 'd'.repeat(64), at: new Date(f.now()).toISOString() })
  await f.service.syncClock()
  assert.equal(f.state.lastExploration.resultKind, 'local_content_found')
  assert.equal(f.state.lastExploration.activity, 'browse')
  await f.close()
})

async function request(handler, method, body, token) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method
  req.headers = token === undefined ? {} : { 'x-chonkyfish-token': token }
  const result = {}
  await handler(req, { writeHead(status) { result.status = status }, end(text) { result.body = text ? JSON.parse(text) : null } })
  return result
}

await test('HTTP exposes state/environment without delivery side effects', async () => {
  const f = await setup()
  const handler = createAbsHttpHandler({ service: f.service, resources: { async updateConfig() {} }, token: 'token' })
  assert.equal((await request(handler, 'GET', undefined, 'bad')).status, 200)
  const current = await request(handler, 'GET')
  assert.equal(current.status, 200)
  assert.ok(current.body.state.drives)
  assert.equal(current.body.state.lastReview, null)
  assert.equal(current.body.environment.ownerSession.available, true)
  const before = JSON.stringify(f.state), deliveries = f.deliveries.length
  assert.equal((await request(handler, 'POST', { action: 'export' })).status, 200)
  assert.equal(JSON.stringify(f.state), before)
  assert.equal(f.deliveries.length, deliveries)
  assert.equal((await request(handler, 'POST', { action: 'report', satisfactionDelta: 1 })).status, 400)
  await f.close()
})

await test('HTTP without tokens preserves method, payload and input validation', async () => {
  const f = await setup()
  const handler = createAbsHttpHandler({ service: f.service, resources: {}, maxBodyBytes: 32 })
  assert.equal((await request(handler, 'GET')).status, 200)
  assert.deepEqual(await request(handler, 'HEAD'), { status: 200, body: null })
  assert.equal((await request(handler, 'DELETE')).status, 405)
  assert.equal((await request(handler, 'POST')).status, 400)
  assert.equal((await request(handler, 'POST', [])).status, 400)
  assert.equal((await request(handler, 'POST', { action: 'wake', x: 1 })).status, 409)
  assert.equal((await request(handler, 'POST', { action: 'export', padding: 'x'.repeat(33) })).status, 413)
  await f.close()
})

await test('HTTP mode activation requires confirmation and isolated replay stays isolated', async () => {
  const f = await setup()
  const handler = createAbsHttpHandler({ service: f.service, resources: { async updateConfig(patch) { f.configure(patch.abs) } }, token: 'token' })
  assert.equal((await request(handler, 'POST', { action: 'mode', mode: 'active' })).status, 409)
  f.advanceMinutes(30)
  const virtualNow = f.service.inspect().clockView.virtualNow
  const replay = await request(handler, 'POST', { action: 'replay', hours: 72 })
  assert.equal(replay.status, 200)
  assert.equal(replay.body.result.isolated, true)
  assert.equal(Date.parse(replay.body.result.at), Date.parse(virtualNow) + 72 * 3600000)
  assert.equal(replay.body.result.review, undefined)
  assert.equal(f.deliveries.length, 0)
  const activated = await request(handler, 'POST', { action: 'mode', mode: 'active', confirmActive: true })
  assert.equal(activated.status, 200)
  assert.equal(f.cfg().mode, 'active')
  await f.close()
})

await test('HTTP rest settings validate, persist and never wake on save', async () => {
  const f = await setup()
  const handler = createAbsHttpHandler({ service: f.service, resources: { async updateConfig(patch) { f.configure(patch.abs) } }, token: 'token' })
  const input = { action: 'rest-hours', enabled: true, start: '22:30', end: '07:30' }
  assert.equal((await request(handler, 'POST', input, 'bad')).status, 200)
  for (const patch of [{ enabled: 'true' }, { start: '24:00' }, { end: '22:30' }, { start: null }, { timeZone: 'UTC' }]) assert.equal((await request(handler, 'POST', { ...input, ...patch })).status, 409)
  const result = await request(handler, 'POST', input)
  assert.equal(result.status, 200)
  assert.deepEqual(f.cfg().restHours, { enabled: true, start: '22:30', end: '07:30' })
  assert.equal(f.deliveries.length, 0)
  assert.equal(result.body.result.rest.start, '22:30')
  await f.close()
})

await test('HTTP scale validation and export', async () => {
  const f = await setup()
  const handler = createAbsHttpHandler({ service: f.service, resources: { async updateConfig(patch) { f.configure(patch.abs) } }, token: 'token' })
  for (const timeScale of [-1, 121, null, '60', true]) assert.equal((await request(handler, 'POST', { action: 'time-scale', timeScale })).status, 409)
  assert.equal((await request(handler, 'POST', { action: 'time-scale', timeScale: 60 })).status, 200)
  assert.equal(f.cfg().timeScale, 60)
  const exported = await request(handler, 'POST', { action: 'export' })
  assert.equal(exported.status, 200)
  assert.ok(exported.body.result.content.length > 0)
  await f.close()
})

await test('HTTP pacing tunes review gap and actionPolicy', async () => {
  const f = await setup()
  const handler = createAbsHttpHandler({
    service: f.service,
    resources: { async updateConfig(patch) { f.configure(patch.abs); return { abs: f.cfg() } } },
  })
  assert.equal((await request(handler, 'POST', { action: 'pacing' })).status, 409)
  const result = await request(handler, 'POST', {
    action: 'pacing', reviewMinRealGapMinutes: 2, reviewIntervalMinutes: 30,
    actionPolicy: { minimumGap: 0.3 },
  })
  assert.equal(result.status, 200)
  assert.equal(result.body.result.reviewMinRealGapMinutes, 2)
  assert.equal(result.body.result.reviewIntervalMinutes, 30)
  assert.equal(result.body.result.actionPolicy.minimumGap, 0.3)
  assert.equal(f.cfg().actionPolicy.minimumGap, 0.3)
  await f.close()
})

await test('storage failure blocks further work', async () => {
  const f = await setup({}, undefined, { onCommit: async (_state, rows) => { if (rows.some((row) => row.type === 'ClockScaleChanged')) throw new Error('simulated storage failure') } })
  f.configure({ timeScale: 60 })
  await assert.rejects(f.service.syncClock(), /simulated storage failure/)
  assert.equal(f.service.inspect().storageUncertain, true)
  await assert.rejects(f.service.wake('timer'), /ABS_STORAGE_UNCERTAIN/)
  assert.equal(f.deliveries.length, 0)
  await f.close()
})

await test('service start schedules the ABS deadline in real time', async () => {
  const scheduled = []
  const timers = { setTimeout(callback, delay) { const handle = { callback, delay, unref() {} }; scheduled.push(handle); return handle }, clearTimeout(handle) { if (handle) handle.cleared = true } }
  const f = await setup({ timeScale: 60 }, undefined, { timers })
  await f.service.wake('timer')
  f.service.start()
  assert.ok(scheduled.length > 0)
  assert.ok(scheduled.at(-1).delay >= 250 && scheduled.at(-1).delay <= 30000)
  await f.close()
  assert.equal(scheduled.at(-1).cleared, true)
})

await test('immunity signals follow real time and the score stored on that enqueued row', async () => {
  const realStart = start
  const ahead = createState(new Date(realStart + 10 * 86400000).toISOString(), { timeScale: 60 })
  const hourAgo = new Date(realStart - 3_600_000).toISOString()
  const saturated = await setup({ timeScale: 60, drives: { social: { decayPerHour: 0 } } }, ahead, {
    realStart,
    lastEnqueuedAt: { review_pending: hourAgo },
    lastEnqueuedScore: { review_pending: 1 },
  })
  const paced = await setup({ timeScale: 1, drives: { social: { decayPerHour: 0 } } }, null, {
    realStart,
    lastEnqueuedAt: { review_pending: hourAgo },
    lastEnqueuedScore: { review_pending: 1 },
  })
  const fast = saturated.service.inspect().actionSignals.find(row => row.intent === 'review_pending')
  const plain = paced.service.inspect().actionSignals.find(row => row.intent === 'review_pending')
  assert.ok(Math.abs(fast.value - 0.0005208333333333333) < 1e-12, '60x does not shorten a real hour of immunity')
  assert.ok(Math.abs(plain.value - fast.value) < 1e-12)
  assert.equal(saturated.service.inspect().clockView.timeScale, 60)
  await saturated.close()
  await paced.close()

  const twoHoursAgo = new Date(realStart - 2 * 3_600_000).toISOString()
  const recordedZero = await setup({ timeScale: 60 }, ahead, {
    realStart,
    lastEnqueuedAt: { review_pending: twoHoursAgo },
    lastEnqueuedScore: { review_pending: 0 },
  })
  const gentle = await setup({ timeScale: 60 }, ahead, {
    realStart,
    lastEnqueuedAt: { review_pending: twoHoursAgo },
    lastEnqueuedScore: { review_pending: 0.08 },
  })
  const zeroSignal = recordedZero.service.inspect().actionSignals.find(row => row.intent === 'review_pending')
  const gentleSignal = gentle.service.inspect().actionSignals.find(row => row.intent === 'review_pending')
  assert.ok(Math.abs(zeroSignal.value - 1 / 24) < 1e-12, 'a stored score of 0 is the trigger gap')
  assert.ok(Math.abs(gentleSignal.value - 0.03720238095238095) < 1e-12)
  await recordedZero.close()
  await gentle.close()
})

await test('inspect exposes read-only split action signals without recording anything', async () => {
  const f = await setup({ drives: { social: { decayPerHour: 0 } } }, null, { lastReviewPendingAt: null })
  const before = f.records.length
  const signals = f.service.inspect().actionSignals
  assert.deepEqual(signals.map(row => row.intent), ['review_pending', 'study', 'browse'])
  assert.equal(signals[0].value, 1, 'never reviewed saturates')
  assert.equal(signals[0].ready, true)
  assert.deepEqual(signals.slice(1).map(row => row.ready), [false, false], 'study and browse keep their own clocks')
  assert.equal(f.records.length, before)
  await f.close()
})

console.log(`ABS service/HTTP: ${passed} groups passed`)
