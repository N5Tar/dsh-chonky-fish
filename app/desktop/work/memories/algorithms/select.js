const dayMs = 24 * 60 * 60_000

function byThreadId(a, b) {
  return a.threadId < b.threadId ? -1 : Number(a.threadId > b.threadId)
}

function isStage1Candidate(candidate, now, earliest) {
  const { memoryMode, turnStatus, isDraft, isChild, updatedAt, sourceTurnId, stage1 } = candidate
  if (memoryMode !== 'enabled' || (turnStatus !== undefined && turnStatus !== 'completed') || isDraft || isChild) return false
  const updated = Date.parse(updatedAt)
  if (!(updated >= earliest && updated <= now)) return false
  if (!stage1) return true
  if (sourceTurnId != null && stage1.sourceTurnId !== sourceTurnId) return true
  if (updated > Date.parse(stage1.sourceUpdatedAt)) return true
  return stage1.status === 'pending' ||
    (stage1.status === 'failed' && (stage1.retryAfter == null || Date.parse(stage1.retryAfter) <= now))
}

export function selectStage1(candidates, now, { idleDelayMs, maxRolloutAgeDays, phase1BatchLimit }, { immediate = false } = {}) {
  const earliest = now - maxRolloutAgeDays * dayMs
  const latest = now - (immediate ? 0 : idleDelayMs)
  return candidates.filter(candidate => {
    if (!isStage1Candidate(candidate, now, earliest)) return false
    return Date.parse(candidate.updatedAt) <= latest
  }).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || byThreadId(a, b))
    .slice(0, phase1BatchLimit)
}

export function shouldTriggerIncremental(candidates, now, limits) {
  const eligible = selectStage1(candidates, now, { ...limits, phase1BatchLimit: Number.MAX_SAFE_INTEGER }, { immediate: true })
  if (!eligible.length) return false
  if (eligible.length >= limits.incrementalThreadThreshold) return true
  let totalChars = 0
  for (const item of eligible) totalChars += Math.max(0, Number(item.deltaChars) || 0)
  return totalChars >= limits.incrementalCharThreshold
}

export function nextWakeDelayMs(candidates, now, limits) {
  const earliest = now - limits.maxRolloutAgeDays * dayMs
  const delays = []
  if (selectStage1(candidates, now, limits, { immediate: false }).length) delays.push(limits.idleDelayMs)
  for (const candidate of candidates) {
    if (isStage1Candidate(candidate, now, earliest)) {
      const readyAt = Date.parse(candidate.updatedAt) + limits.idleDelayMs
      if (readyAt > now) delays.push(Math.max(1_000, readyAt - now))
    }
    if (candidate.stage1?.status === 'failed' &&
        candidate.stage1.sourceTurnId === candidate.sourceTurnId &&
        candidate.stage1.sourceUpdatedAt === candidate.sourceUpdatedAt) {
      const retryAt = Date.parse(candidate.stage1.retryAfter)
      if (Number.isFinite(retryAt) && retryAt > now) delays.push(Math.max(1_000, retryAt - now))
    }
  }
  return delays.length ? Math.min(...delays) : null
}

export function selectStage2(records, now, { maxUnusedDays, phase2TopN }) {
  const earliest = now - maxUnusedDays * dayMs
  const lastUsed = row => Date.parse(row.lastUsageAt ?? row.generatedAt)
  return records.filter(row => row.status === 'succeeded' && row.memoryMode !== 'disabled' && lastUsed(row) >= earliest)
    .sort((a, b) => b.usageCount - a.usageCount || lastUsed(b) - lastUsed(a) || byThreadId(a, b))
    .slice(0, phase2TopN)
}
