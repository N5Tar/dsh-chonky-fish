import { priceUsage, cacheSavingsUsd, createOverrideRateTable, lookupRate } from './pricing.js'

// One DSH assistant/message carries one request. The four buckets are disjoint.
export function deepseekRecord(line, sessionId) {
  const { type, data, time, seq } = JSON.parse(line)
  const u = data?.usage, source = data?.message?.source
  if (type !== 'assistant/message' || !u || !Number.isFinite(time) || !source?.model) return []
  const totals = { uncachedInputTokens: u.inputTokens, cachedInputTokens: u.cacheReadTokens ?? 0,
    cacheCreationTokens: u.cacheWriteTokens ?? 0, outputTokens: u.outputTokens, reasoningTokens: 0 }
  if (!Object.values(totals).every(n => Number.isSafeInteger(n) && n >= 0)) return []
  return [{ sessionId, timestampMs: time, model: source.model, totals, speed: 'standard', reportedCostUsd: null,
    dedupeKey: data.message.id || (Number.isInteger(seq) ? sessionId + ':' + seq : null) }]
}

export function usageStart(now, days) {
  const d = new Date(now)
  d.setMinutes(0, 0, 0)
  if (days === 1) return +d - 23 * 3600000
  d.setHours(0)
  d.setDate(d.getDate() - days + 1)
  return +d
}

// Keep raw paths, session ids, request ids and message content behind the work host.
export function summarize(sources, { days, now, prices }, rates) {
  const since = usageStart(now, days), overrides = createOverrideRateTable(prices)
  const rows = new Map(), sessions = new Map(), seen = new Set(), models = new Map()
  for (const { id, driver, records } of sources) {
    for (const record of records) {
      const { timestampMs, totals: t, sessionId, dedupeKey } = record
      if (!Number.isFinite(timestampMs) || timestampMs < since || timestampMs > now) continue
      const model = typeof record.model === 'string' && /^[\w. /:@+-]{1,160}$/.test(record.model) ? record.model : '未知模型'
      const date = new Date(timestampMs)
      date.setMinutes(0, 0, 0)
      if (days !== 1) date.setHours(0)
      if (!Object.values(t).every(n => Number.isSafeInteger(n) && n >= 0)) continue
      if (dedupeKey) {
        const key = driver + ':' + dedupeKey
        if (seen.has(key)) continue
        seen.add(key)
      }
      const key = JSON.stringify([id, model, +date])
      if (!rows.has(key)) rows.set(key, { id, model, time: +date, sessions: new Set(), requests: 0, unpriced: 0, reported: 0,
        input: 0, cached: 0, writes: 0, output: 0, reasoning: 0, total: 0, cost: 0, savings: 0,
        inputCost: 0, readCost: 0, writeCost: 0, outputCost: 0, premium: 0 })
      const row = rows.get(key)
      const session = driver + ':' + sessionId
      if (!sessions.has(session)) sessions.set(session, sessions.size)
      row.sessions.add(sessions.get(session))
      if (!models.has(model)) {
        const r = lookupRate(rates, record.rateModel || model)
        models.set(model, r ? [r.inputCostPerToken, r.cacheReadCostPerToken, r.cacheCreationCostPerToken, r.outputCostPerToken].map(n => +(n * 1e6).toFixed(7)) : null)
      }
      row.requests++
      row.input += t.uncachedInputTokens
      row.cached += t.cachedInputTokens
      row.writes += t.cacheCreationTokens
      row.output += t.outputTokens
      row.reasoning += t.reasoningTokens
      row.total += t.uncachedInputTokens + t.cachedInputTokens + t.cacheCreationTokens + t.outputTokens
      const { costSource, costUsd, categoryCostUsd: split, speedPremiumUsd } = priceUsage(rates, record, overrides)
      if (costSource === 'unpriced') row.unpriced++
      if (costSource === 'providerReported') row.reported++
      row.cost += costUsd
      row.premium += speedPremiumUsd
      row.savings += cacheSavingsUsd(rates, record, overrides)
      if (split) {
        row.inputCost += split.input
        row.readCost += split.cacheRead
        row.writeCost += split.cacheWrite
        row.outputCost += split.output
      }
    }
  }
  return { rows: [...rows.values()].map(row => ({ ...row, sessions: [...row.sessions] })), prices: Object.fromEntries(models), since, now }
}
