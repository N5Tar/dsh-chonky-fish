import assert from 'node:assert/strict'

import { ABS_ACTIONS, ABS_ACTION_INTENTS, ABS_ACTION_VIEWS, ABS_HISTORY_INTENTS, ABS_NO_FEEDBACK_INTENTS, actionSignals, renderActionPrompt } from '../actions.js'
import { immunityCurve } from '../algorithms/immunity-curve.js'
import { workStreakSignal } from '../algorithms/work-streak.js'
import { ABS_ACTION_VIEWS as SPEC_VIEWS } from '../../../contracts/spec.js'
import { selectAbsAction } from '../selector.js'

const promptContext = { now: '2026-11-25T12:00:00.000Z', workMinutes: 75, currentSessionId: 's1', socialGap: 0.5,
  ownerInteraction: { sourceKind: 'user', sessionId: 's1', realAt: '2026-11-25T10:00:00.000Z' } }
// Registry integrity: one entry per action carries everything the rest of ABS needs.
assert.equal(new Set(ABS_ACTION_INTENTS).size, ABS_ACTIONS.length, 'intents are unique')
for (const action of ABS_ACTIONS) {
  assert.ok(typeof action.label === 'string' && action.label, action.intent + ' label')
  assert.ok(Number.isInteger(action.priority), action.intent + ' priority')
  assert.equal(typeof action.signal, 'function', action.intent + ' signal')
  assert.ok(renderActionPrompt({ intent: action.intent, ...promptContext }).length > 0, action.intent + ' prompt')
  assert.equal(ABS_ACTION_VIEWS[action.intent].label, action.label)
  assert.throws(() => { action.label = 'x' }, TypeError, 'entries are frozen')
}
assert.throws(() => renderActionPrompt({ intent: 'nope' }), TypeError)
assert.deepEqual(ABS_NO_FEEDBACK_INTENTS, ['review_pending'])
assert.deepEqual(ABS_HISTORY_INTENTS, ['review_pending', 'study', 'browse', 'chat_owner'])
assert.equal(ABS_ACTIONS.find(action => action.intent === 'remind_rest').algorithm, workStreakSignal)
for (const intent of ['review_pending', 'study', 'browse', 'chat_owner']) {
  const action = ABS_ACTIONS.find(row => row.intent === intent)
  assert.equal(action.algorithm, immunityCurve, intent)
}
assert.equal(ABS_ACTIONS.find(action => action.intent === 'study').immunityMs, 40 * 60_000)
for (const intent of ['review_pending', 'study', 'browse']) {
  assert.equal(ABS_ACTIONS.find(action => action.intent === intent).ceiling, 'elapsed', intent)
}
for (const intent of ['review_pending', 'browse', 'chat_owner']) {
  const action = ABS_ACTIONS.find(row => row.intent === intent)
  assert.equal(action.immunityMs, 2 * 3_600_000, intent)
}
assert.equal(ABS_ACTIONS.find(action => action.intent === 'chat_owner').ceiling, 'social')
const boundNow = Date.parse('2026-11-25T12:00:00.000Z')
for (const action of ABS_ACTIONS.filter(row => row.algorithm === immunityCurve && row.ceiling === 'elapsed')) {
  const last = { at: new Date(boundNow - action.immunityMs).toISOString(), score: 0.08 }
  const input = { now: boundNow, lastEnqueued: { [action.intent]: last } }
  assert.deepEqual(action.signal({ input, policy: { minimumGap: 0.65 } }), immunityCurve(
    { now: boundNow, lastEnqueued: last },
    { immunityMs: action.immunityMs, ceiling: action.ceiling },
  ), action.intent + ' signal uses the registry parameters')
}
assert.equal(ABS_ACTION_VIEWS.continue_interest.retired, true, 'retired history keeps a name')
assert.ok(!ABS_ACTION_INTENTS.includes('continue_interest'), 'retired actions are never selectable')
assert.equal(SPEC_VIEWS, ABS_ACTION_VIEWS, 'the client projection comes from the registry')

// Every registered action is a selector candidate: a ready signal with a top score is chosen.
const now = Date.parse('2026-11-25T12:00:00.000Z')
const base = { mode: 'active', now, currentSessionId: 's1', ownerInteraction: promptContext.ownerInteraction, socialGap: null, workStreak: null, remindedWorkStreakIds: [] }
const heldNow = at => ({ at, score: 1 })
assert.equal(selectAbsAction({ ...base, lastEnqueued: { review_pending: { at: null, score: null }, study: heldNow(new Date(now).toISOString()), browse: heldNow(new Date(now).toISOString()) } }).intent, 'review_pending')
for (const row of actionSignals({ now, lastEnqueued: {} })) {
  assert.equal(ABS_ACTION_VIEWS[row.intent].label, row.label)
  assert.ok(row.basis, row.intent + ' shown with a basis')
}

console.log('ABS action registry: ok')
