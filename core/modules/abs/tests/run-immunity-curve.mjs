import assert from 'node:assert/strict'

import { immunityCurve } from '../algorithms/immunity-curve.js'

const HOUR = 3_600_000
const now = Date.parse('2026-11-25T12:00:00.000Z')
const near = (elapsedMs, score = 1) => ({
  now,
  lastEnqueued: { at: new Date(now - elapsedMs).toISOString(), score },
})
const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} !~ ${expected}`)

const twoHours = { immunityMs: 2 * HOUR, ceiling: 'elapsed' }
const studyWindow = { immunityMs: (40 / 60) * HOUR, ceiling: 'elapsed' }

const fresh = immunityCurve({ now, lastEnqueued: { at: null, score: null } }, twoHours)
assert.equal(fresh.value, 1)
assert.equal(fresh.ready, true)
assert.equal(fresh.score, 1)
assert.equal(fresh.min, null)

const missing = immunityCurve({ now }, twoHours)
assert.equal(missing.value, 1)
assert.equal(missing.ready, true)

const half = immunityCurve(near(HOUR, 1), twoHours)
assert.equal(half.ready, false)
assert.equal(half.score, null)
closeTo(half.value, 0.0005208333333333333)

const done = immunityCurve(near(2 * HOUR, 1), twoHours)
assert.equal(done.ready, true)
closeTo(done.score, 1 / 60)
closeTo(done.value, 1 / 60)

const later = immunityCurve(near(3 * HOUR, 1), twoHours)
closeTo(later.value, 0.05833333333333333)

const gentle = immunityCurve(near(2 * HOUR, 0.08), twoHours)
closeTo(gentle.value, 0.03720238095238095)

const studied = immunityCurve(near((40 / 60) * HOUR, 1), studyWindow)
assert.equal(studied.ready, true)
closeTo(studied.score, 1 / 180)

const tooEarly = immunityCurve(near(2 * HOUR - 90_000, 1), twoHours)
assert.equal(tooEarly.ready, false)
const slack = immunityCurve(near(2 * HOUR - 30_000, 1), twoHours)
assert.equal(slack.ready, true)
assert.ok(slack.score < 1 / 60, 'slack does not jump the score to the end of the curve')

const zero = immunityCurve(near(2 * HOUR, 0), twoHours)
const zeroAtFire = immunityCurve(near(2 * HOUR, null), twoHours)
assert.equal(zero.ready, true)
closeTo(zero.value, 1 / 24)
closeTo(zero.score, 1 / 24)
closeTo(zeroAtFire.value, 1 / 60)

const future = immunityCurve({ now, lastEnqueued: { at: new Date(now + HOUR).toISOString(), score: 1 } }, twoHours)
assert.equal(future.value, 0)
assert.equal(future.ready, false)

const social = { immunityMs: 2 * HOUR, ceiling: 'social', minimumGap: 0.65 }
const chatting = immunityCurve({ ...near(HOUR, 1), socialGap: 1 }, social)
assert.equal(chatting.ready, false)
assert.equal(chatting.score, null)
closeTo(chatting.value, 0.03125)
const chatDue = immunityCurve({ ...near(2 * HOUR - 30_000, 1), socialGap: 0.8 }, social)
assert.equal(chatDue.ready, true)
assert.equal(chatDue.score, 0.8)
const chatShy = immunityCurve({ ...near(2 * HOUR, 1), socialGap: 0.5 }, social)
assert.equal(chatShy.ready, false)
const chatNew = immunityCurve({ now, socialGap: 0.8, lastEnqueued: { at: null, score: null } }, social)
assert.equal(chatNew.ready, true)
assert.equal(chatNew.score, 0.8)
const chatUnknown = immunityCurve({ now, socialGap: null, lastEnqueued: { at: null, score: null } }, social)
assert.equal(chatUnknown.ready, false)

assert.throws(() => immunityCurve({ now }, { immunityMs: 0, ceiling: 'elapsed' }), TypeError)
assert.throws(() => immunityCurve({ now }, { immunityMs: Number.NaN, ceiling: 'elapsed' }), TypeError)

console.log('ABS immunity curve: ok')
