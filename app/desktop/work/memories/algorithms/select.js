const dayMs = 24 * 60 * 60_000

function byThreadId(a, b) {
  return a.threadId < b.threadId ? -1 : Number(a.threadId > b.threadId)
}

export function selectStage1(candidates, now, { idleDelayMs, maxRolloutAgeDays, phase1BatchLimit }, { immediate = false } = {}) {
  const earliest = now - maxRolloutAgeDays * dayMs
  const latest = now - (immediate ? 0 : idleDelayMs)
  return candidates.filter(({ memoryMode, turnStatus, isDraft, isChild, updatedAt, sourceTurnId, stage1 }) => {
    if (memoryMode !== 'enabled' || (turnStatus !== undefined && turnStatus !== 'completed') || isDraft || isChild) return false
    const updated = Date.parse(updatedAt)
    if (!(updated >= earliest && updated <= latest)) return false
    if (!stage1) return true
    if (sourceTurnId != null && stage1.sourceTurnId !== sourceTurnId) return true
    if (updated > Date.parse(stage1.sourceUpdatedAt)) return true
    return stage1.status === 'pending' ||
      (stage1.status === 'failed' && (stage1.retryAfter == null || Date.parse(stage1.retryAfter) <= now))
  }).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || byThreadId(a, b))
    .slice(0, phase1BatchLimit)
}

export function selectStage2(records, now, { maxUnusedDays, phase2TopN }) {
  const earliest = now - maxUnusedDays * dayMs
  const lastUsed = row => Date.parse(row.lastUsageAt ?? row.generatedAt)
  return records.filter(row => row.status === 'succeeded' && row.memoryMode !== 'disabled' && lastUsed(row) >= earliest)
    .sort((a, b) => b.usageCount - a.usageCount || lastUsed(b) - lastUsed(a) || byThreadId(a, b))
    .slice(0, phase2TopN)
}
