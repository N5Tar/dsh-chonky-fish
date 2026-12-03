import assert from 'node:assert/strict'
import { selectAbsAction, ABS_ACTION_POLICY } from '../selector.js'
import { actionSignals } from '../actions.js'
import { sanitizeAbsConfig, mergeAbsConfig } from '../config.js'

const now = Date.parse('2026-11-25T12:00:00.000Z')
const owner = { sessionId: 'fish', realAt: '2026-11-25T10:00:00.000Z', sourceKind: 'user' }
const fired = (at, score = 1) => ({ at, score: at == null ? null : score })
// Reviewed one hour ago: inside the two-hour immunity, so review_pending stays out of the way by default.
const recentReview = '2026-11-25T11:00:00.000Z'
// Studied 20 minutes ago: inside the 40-minute study immunity.
const recentStudy = '2026-11-25T11:40:00.000Z'
const held = { study: fired(recentStudy), browse: fired(recentReview) }
const base = {
  now, mode: 'active', currentSessionId: 'fish', ownerInteraction: owner,
  socialGap: 0.5, workStreak: null, remindedWorkStreakIds: [],
  lastEnqueued: { review_pending: fired(recentReview), ...held },
}
const withReview = review => ({ ...base, lastEnqueued: { ...held, review_pending: fired(review) } })

assert.equal(selectAbsAction(base).intent, null)
assert.equal(selectAbsAction(base).reason, 'no_candidate')
assert.ok(selectAbsAction(base).blocked.some((row) => row.intent === 'review_pending' && row.reason === 'gap_below_threshold'))
assert.ok(selectAbsAction(base).blocked.some((row) => row.intent === 'chat_owner' && row.reason === 'gap_below_threshold'))

const lowered = selectAbsAction({ ...base, policy: { minimumGap: 0.3 } })
assert.equal(lowered.intent, 'chat_owner')
assert.equal(lowered.reason, 'selected')

const explore = selectAbsAction({
  ...base, socialGap: 0.2, lastEnqueued: { ...held, study: fired(null), review_pending: fired(recentReview) },
})
assert.equal(explore.intent, 'study', 'a study that has never run saturates on its own clock')
assert.equal(explore.score, 1)

const afterStudy = selectAbsAction({
  ...base, socialGap: 0.2,
  lastEnqueued: { review_pending: fired(recentReview), study: fired('2026-11-25T06:00:00.000Z'), browse: fired('2026-11-25T00:00:00.000Z') },
})
assert.equal(afterStudy.intent, 'browse', 'browse uses its own clock and is not tied to study')
assert.ok(Math.abs(afterStudy.score - 10.4 / 24) < 1e-12)
assert.ok(selectAbsAction(base).blocked.some((row) => row.intent === 'study' && row.reason === 'gap_below_threshold'))
assert.ok(selectAbsAction(base).blocked.some((row) => row.intent === 'browse' && row.reason === 'gap_below_threshold'))

// review_pending: score min(1, h/24), a candidate only once two hours have passed since the last enqueued review.
const neverReviewed = selectAbsAction({ ...withReview(null), socialGap: 0.2 })
assert.equal(neverReviewed.intent, 'review_pending', 'never reviewed saturates and wins immediately')
assert.equal(neverReviewed.score, 1)

const sixHours = selectAbsAction({ ...withReview('2026-11-25T06:00:00.000Z'), socialGap: 0.2 })
assert.equal(sixHours.intent, 'review_pending', 'six hours is past immunity, and the curve keeps the score below the old linear 0.25')
assert.ok(Math.abs(sixHours.score - 4.4 / 24) < 1e-12)
assert.ok(sixHours.blocked.every((row) => row.intent !== 'review_pending'))

// Two-hour minimum interval, with one minute of slack for timer lateness around the default 120-minute wake cadence.
const at = minutes => ({ ...withReview(new Date(now - minutes * 60_000).toISOString()), socialGap: 0.2 })
assert.equal(selectAbsAction(at(100)).reason, 'no_candidate', '100 minutes is below the two-hour interval')
assert.equal(selectAbsAction(at(118)).reason, 'no_candidate', 'two minutes short is still blocked')
assert.equal(selectAbsAction(at(119.5)).intent, 'review_pending', 'within one minute of two hours counts as two hours')
assert.equal(selectAbsAction(at(120)).intent, 'review_pending')
assert.ok(Math.abs(selectAbsAction(at(120)).score - 1 / 60) < 1e-12, 'a gap of 1 ends the two-hour immunity at 1/60')
const justReady = selectAbsAction(at(119.5))
assert.ok(justReady.score < 1 / 60, 'the one-minute slack does not jump the score to the curve end')

const twelveHours = selectAbsAction({ ...withReview('2026-11-25T00:00:00.000Z'), socialGap: 0.2 })
assert.equal(twelveHours.intent, 'review_pending')
assert.ok(Math.abs(twelveHours.score - 10.4 / 24) < 1e-12)

// The immunity deficit means 24 hours is no longer a full appetite. A long absence still caps at 1.
const atDay = selectAbsAction({ ...withReview('2026-11-24T12:00:00.000Z'), socialGap: 0.2 })
assert.ok(atDay.score < 1, 'twenty-four hours still carries the immunity deficit')
assert.equal(selectAbsAction({ ...withReview('2026-11-20T12:00:00.000Z'), socialGap: 0.2 }).score, 1, 'a week overdue is still capped at 1')

// A review loses to chat_owner while the social gap is larger, and wins once its own curve is higher.
const chatAhead = selectAbsAction({ ...withReview('2026-11-24T20:00:00.000Z'), socialGap: 0.8, policy: { minimumGap: 0.3 } })
assert.equal(chatAhead.intent, 'chat_owner', 'a 16h curve sits near 0.6 and loses to a 0.8 social gap')
const reviewAhead = selectAbsAction({ ...withReview('2026-11-24T20:00:00.000Z'), socialGap: 0.5, policy: { minimumGap: 0.3 } })
assert.equal(reviewAhead.intent, 'review_pending')

// Equal score 1: remind_rest has the higher registry priority, so it takes the slot and review waits for the next wake.
const workStreak = { id: 'streak-1', startedAt: '2026-11-25T10:30:00.000Z', observedThrough: '2026-11-25T11:59:55.000Z', workMinutes: 90 }
const restFirst = selectAbsAction({ ...withReview(null), workStreak, socialGap: 0.2 })
assert.equal(restFirst.intent, 'remind_rest')
assert.equal(restFirst.score, 1)
const restDone = selectAbsAction({ ...withReview(null), workStreak, remindedWorkStreakIds: ['streak-1'], socialGap: 0.2 })
assert.equal(restDone.intent, 'review_pending', 'once the streak was reminded, the review is next')

const browseOnly = selectAbsAction({
  ...base, socialGap: null,
  lastEnqueued: { review_pending: fired(recentReview), study: fired(recentReview), browse: fired(null) },
})
assert.equal(browseOnly.intent, 'browse', 'browse is chosen from its own clock when the others were recent')

// Future review timestamps clamp to zero hours rather than producing a negative signal.
const future = selectAbsAction({ ...withReview('2026-11-25T13:00:00.000Z'), socialGap: 0.2 })
assert.equal(future.reason, 'no_candidate', 'a future timestamp clamps to zero hours and stays blocked')

// Legacy continue_interest is no longer selectable and is absent from candidates.
for (const row of [neverReviewed, explore, afterStudy, sixHours]) assert.notEqual(row.intent, 'continue_interest')

const cfg = sanitizeAbsConfig({})
assert.equal(cfg.actionPolicy.minimumGap, ABS_ACTION_POLICY.minimumGap)
assert.ok(!('explorationScoreFactor' in cfg.actionPolicy))
assert.ok(!('reviewMinGap' in cfg.actionPolicy), 'the retired review gate is not part of the policy')
const merged = mergeAbsConfig(cfg, { actionPolicy: { minimumGap: 0.25 }, reviewMinRealGapMinutes: 2 })
assert.equal(merged.actionPolicy.minimumGap, 0.25)
assert.ok(!('explorationScoreFactor' in merged.actionPolicy))
assert.equal(merged.reviewMinRealGapMinutes, 2)
assert.equal(sanitizeAbsConfig({ actionPolicy: { minimumGap: 9 } }).actionPolicy.minimumGap, 1)
assert.ok(!('reviewMinGap' in sanitizeAbsConfig({ actionPolicy: { reviewMinGap: 0.9 } }).actionPolicy), 'a stored reviewMinGap from an older config is dropped')
assert.equal(selectAbsAction({ ...withReview('2026-11-25T00:00:00.000Z'), socialGap: 0.2, policy: { reviewMinGap: 0.9 } }).intent, 'review_pending', 'a stale reviewMinGap policy key is ignored')

// Display signals share the selector's computation.
const signals = actionSignals({ now, lastEnqueued: { review_pending: fired('2026-11-25T00:00:00.000Z'), study: fired(recentStudy), browse: fired(recentReview) } })
assert.deepEqual(signals.map(row => row.intent), ['review_pending', 'study', 'browse'])
assert.deepEqual(signals.map(row => row.basis), ['距上次回看的免疫曲线', '距上次学习的免疫曲线', '距上次逛网站的免疫曲线'])
assert.deepEqual(signals.map(row => row.ready), [true, false, false])
assert.ok(Math.abs(signals[0].score - 10.4 / 24) < 1e-12)
assert.deepEqual(signals.map(row => row.min), [null, null, null])
const quiet = actionSignals({ now, lastEnqueued: { review_pending: fired(recentReview), study: fired(recentStudy), browse: fired(recentReview) } })
assert.deepEqual(quiet.map(row => row.ready), [false, false, false])
const studyMinutes = minutes => ({ ...base, lastEnqueued: { ...base.lastEnqueued, study: fired(new Date(now - minutes * 60_000).toISOString()) }, socialGap: 0.2 })
assert.equal(selectAbsAction(studyMinutes(38)).blocked.some(row => row.intent === 'study'), true, '38 minutes is inside the study immunity')
assert.equal(selectAbsAction(studyMinutes(39)).intent, 'study', 'within one minute of 40 minutes counts')
assert.equal(selectAbsAction(studyMinutes(40)).intent, 'study')
assert.ok(Math.abs(selectAbsAction(studyMinutes(40)).score - 1 / 180) < 1e-12)
assert.deepEqual(actionSignals({ now, lastEnqueued: { review_pending: fired(null), study: fired(null), browse: fired(null) } }).map(row => row.value), [1, 1, 1])

const HOUR = 3_600_000
const chatImmune = selectAbsAction({
  ...base, socialGap: 1, policy: { minimumGap: 0.65 },
  lastEnqueued: { ...base.lastEnqueued, chat_owner: fired(new Date(now - HOUR).toISOString(), 1) },
})
assert.ok(chatImmune.blocked.some(row => row.intent === 'chat_owner' && row.reason === 'gap_below_threshold'))
const chatDue = selectAbsAction({
  ...base, socialGap: 1, policy: { minimumGap: 0.65 },
  lastEnqueued: { ...base.lastEnqueued, chat_owner: fired(new Date(now - (2 * HOUR - 30_000)).toISOString(), 1) },
})
assert.equal(chatDue.intent, 'chat_owner')
assert.equal(chatDue.score, 1)
const chatShy = selectAbsAction({
  ...base, socialGap: 0.5, policy: { minimumGap: 0.65 },
  lastEnqueued: { ...base.lastEnqueued, chat_owner: fired(new Date(now - 2 * HOUR).toISOString(), 1) },
})
assert.notEqual(chatShy.intent, 'chat_owner')

console.log('ABS selector/actionPolicy: ok')
