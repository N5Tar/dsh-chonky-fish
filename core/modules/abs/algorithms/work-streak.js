/**
 * Rest reminder appetite. A verified fresh work streak becomes ready; the score rises from
 * the base toward 1 as the streak runs past one hour. The registry binds this function.
 */
const MINUTE = 60_000

export const WORK_STREAK_POLICY = Object.freeze({
  workStreakMinimumMs: 60 * MINUTE,
  workSampleFreshnessMs: 20_000,
  restBaseScore: 0.7,
  restRampMs: 30 * MINUTE,
})

const finiteTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null

export function workStreakSignal({ input }) {
  const streak = input.workStreak
  const started = finiteTime(streak?.startedAt)
  const observedThrough = finiteTime(streak?.observedThrough)
  const fresh = observedThrough != null && observedThrough <= input.now
    && input.now - observedThrough <= WORK_STREAK_POLICY.workSampleFreshnessMs
  const streakMinutes = Number.isFinite(streak?.workMinutes) ? streak.workMinutes : 0
  const measuredMs = started != null && observedThrough != null ? observedThrough - started : 0
  const valid = typeof streak?.id === 'string' && streak.id.length > 0 && started != null && observedThrough != null
    && started <= observedThrough && fresh && streakMinutes >= WORK_STREAK_POLICY.workStreakMinimumMs / MINUTE
    && measuredMs >= WORK_STREAK_POLICY.workStreakMinimumMs
  if (!valid) return { ready: false, score: null, blockedReason: 'work_streak_missing_or_unverified' }
  if ((input.remindedWorkStreakIds ?? []).includes(streak.id)) return { ready: false, score: null, blockedReason: 'work_streak_already_reminded' }
  const ramp = Math.min((streakMinutes - 60) / (WORK_STREAK_POLICY.restRampMs / MINUTE), 1)
  return { ready: true, score: WORK_STREAK_POLICY.restBaseScore + (1 - WORK_STREAK_POLICY.restBaseScore) * ramp,
    extra: { workStreakId: streak.id, workMinutes: streakMinutes } }
}
