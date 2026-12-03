/**
 * Appetite after an action. The registry supplies the immunity length and the ceiling.
 * This file does not know which intent it serves, and it does not read storage or the clock.
 *
 * `lastEnqueued.at` is the real time of the latest enqueued selection. `lastEnqueued.score`
 * is the gap recorded at that moment. A missing score means the strongest immunity (gap 1).
 * A score of 0 is a real gap. No enqueued row means the appetite is already saturated.
 */
const HOUR = 3_600_000
const SATURATION_HOURS = 24
const GAP_EXPONENT = 3
const SLACK_MS = 60_000

const finiteTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null
const clamp01 = value => Math.max(0, Math.min(1, value))
const blocked = (value, min = null) => ({ ready: false, score: null, value, min, blockedReason: 'gap_below_threshold' })

function triggerGap(score) {
  if (score == null || !Number.isFinite(score)) return 1
  return clamp01(score)
}

function curveValue(elapsedMs, immunityMs, gap) {
  const immunityHours = immunityMs / HOUR
  const elapsedHours = Math.max(0, elapsedMs) / HOUR
  const exponent = 1 + GAP_EXPONENT * gap
  const progressPower = exponent + 1
  const hours = elapsedHours < immunityHours
    ? immunityHours * (elapsedHours / immunityHours) ** progressPower / progressPower
    : immunityHours / progressPower + (elapsedHours - immunityHours)
  return Math.min(1, hours / SATURATION_HOURS)
}

function socialGap(value) {
  return Number.isFinite(value) ? clamp01(value) : null
}

/**
 * @param {{ now: number, lastEnqueued?: { at?: string|null, score?: number|null }, socialGap?: number|null }} input
 * @param {{ immunityMs: number, ceiling: 'elapsed'|'social', minimumGap?: number }} parameters
 */
export function immunityCurve(input, parameters) {
  const immunityMs = parameters?.immunityMs
  if (!Number.isFinite(immunityMs) || immunityMs <= 0) throw new TypeError('immunityMs must be a positive finite number')
  if (parameters.ceiling !== 'elapsed' && parameters.ceiling !== 'social') throw new TypeError('Invalid immunity ceiling')
  const record = input?.lastEnqueued
  const enqueuedAt = finiteTime(record?.at)
  if (parameters.ceiling === 'social') {
    const gap = socialGap(input?.socialGap)
    const minimumGap = Number.isFinite(parameters.minimumGap) ? parameters.minimumGap : 0.65
    if (gap == null) return blocked(null, minimumGap)
    if (enqueuedAt == null) {
      const ready = gap >= minimumGap
      return { ready, score: ready ? gap : null, value: gap, min: minimumGap, blockedReason: 'gap_below_threshold' }
    }
    const elapsedMs = Math.max(0, input.now - enqueuedAt)
    if (elapsedMs + SLACK_MS < immunityMs) {
      const progress = Math.min(1, elapsedMs / immunityMs) ** (2 + GAP_EXPONENT * triggerGap(record.score))
      return blocked(gap * progress, minimumGap)
    }
    const ready = gap >= minimumGap
    return { ready, score: ready ? gap : null, value: gap, min: minimumGap, blockedReason: 'gap_below_threshold' }
  }
  if (enqueuedAt == null) return { ready: true, score: 1, value: 1, min: null, blockedReason: 'gap_below_threshold' }
  const elapsedMs = Math.max(0, input.now - enqueuedAt)
  const value = curveValue(elapsedMs, immunityMs, triggerGap(record.score))
  const ready = elapsedMs + SLACK_MS >= immunityMs
  return { ready, score: ready ? value : null, value, min: null, blockedReason: 'gap_below_threshold' }
}
