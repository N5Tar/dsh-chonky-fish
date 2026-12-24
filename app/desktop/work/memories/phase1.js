import { DESKTOP } from '../../../../core/contracts/spec.js'
import { decodeDraft } from '../algorithms/composer.js'
import { plainDraftText } from '../algorithms/citations.js'
import { memoryTranscript, stage1Prompt } from './algorithms/prompts.js'
import { parseStage1 } from './algorithms/parse.js'
import { redactSecrets } from './algorithms/redact.js'
import { nextWakeDelayMs, selectStage1, shouldTriggerIncremental } from './algorithms/select.js'
import { currentThreadSource } from './sources.js'

const files = DESKTOP.files.workMemoryFiles
const limits = DESKTOP.work.memories
const clock = () => Date.now()
const iso = value => new Date(value).toISOString()

const nonProviderFailures = new Set([
  '工作台已重启，请稍后重试。',
  '记忆提炼已中断，等待重新整理。',
])

export function stage1FailureSummary(db, now = clock()) {
  const rows = db.prepare(`WITH currentSource AS (
      SELECT t.id threadId,source.id sourceTurnId,source.updatedAt sourceUpdatedAt
      ${currentThreadSource} AND t.memoryMode='enabled'
    )
    SELECT s.attemptSourceUpdatedAt sourceUpdatedAt,s.lastError
    FROM currentSource c JOIN memoryStage1 s ON s.threadId=c.threadId
    WHERE s.attemptStatus='failed' AND s.attemptSourceTurnId=c.sourceTurnId
      AND s.attemptSourceUpdatedAt=c.sourceUpdatedAt
    ORDER BY s.threadId`).all()
  const earliest = now - limits.maxRolloutAgeDays * 24 * 60 * 60_000
  const failures = rows.filter(row => {
    const timestamp = Date.parse(row.sourceUpdatedAt)
    return Number.isFinite(timestamp) && timestamp >= earliest && timestamp <= now &&
      !nonProviderFailures.has(row.lastError)
  })
  const sample = failures.find(row => typeof row.lastError === 'string' && row.lastError.trim())?.lastError ?? ''
  return { failedCount: failures.length, sampleError: sample ? redactSecrets(sample).slice(0, 300) : '' }
}

export function runStage1({ db, transaction, textGeneration, enabled, guard }) {
  const candidateRows = db.prepare(`WITH currentSource AS (
      SELECT t.id threadId,t.memoryMode,job.generation,source.id sourceTurnId,source.updatedAt sourceUpdatedAt
      ${currentThreadSource}
    )
    SELECT c.threadId,c.sourceTurnId,c.sourceUpdatedAt,c.generation,c.memoryMode,
      s.status stageStatus,s.sourceTurnId stageTurnId,s.sourceUpdatedAt stageUpdatedAt,
      s.attemptStatus,s.attemptSourceTurnId,s.attemptSourceUpdatedAt,s.retryAfter,s.retryCount
    FROM currentSource c LEFT JOIN memoryStage1 s ON s.threadId=c.threadId`)
  const transcriptRows = db.prepare(`SELECT m.role,m.title,m.text,m.turnId FROM message m JOIN turn t ON t.id=m.turnId
    WHERE m.threadId=? AND t.status='completed' AND t.memoryEligible=1 AND t.memoryGeneration>=?
      AND m.role IN ('user','assistant','step')
    ORDER BY m.seq DESC LIMIT 256`)
  const projectPath = db.prepare('SELECT p.path FROM thread t JOIN project p ON p.id=t.projectId WHERE t.id=?')
  const modelSelectionRows = db.prepare(`SELECT DISTINCT coalesce(instanceId,provider) providerId,selectedModel model,selectedEffort effort
    FROM turn WHERE threadId=? AND status='completed' AND memoryEligible=1 AND memoryGeneration>=? AND selectedModel IS NOT NULL
    ORDER BY providerId,model,effort`)
  const currentSource = db.prepare(`SELECT 1 ${currentThreadSource}
      AND t.id=? AND t.memoryMode='enabled' AND source.id=? AND source.updatedAt=?`)
  const deltaCharCount = db.prepare(`SELECT coalesce(sum(length(m.text)), 0) chars
    FROM message m JOIN turn t ON t.id=m.turnId
    WHERE m.threadId=? AND t.status='completed' AND t.memoryEligible=1 AND t.memoryGeneration>=?
      AND m.role IN ('user','assistant') AND (? IS NULL OR t.updatedAt>?)`)

  function loadCandidates() {
    return candidateRows.all().map(({
      stageStatus, stageTurnId, stageUpdatedAt, attemptStatus, attemptSourceTurnId, attemptSourceUpdatedAt, ...candidate
    }) => ({
      ...candidate,
      updatedAt: candidate.sourceUpdatedAt,
      acceptedUpdatedAt: stageStatus === 'succeeded' || stageStatus === 'succeeded_no_output' ? stageUpdatedAt : null,
      retryCount: attemptSourceTurnId === candidate.sourceTurnId && attemptSourceUpdatedAt === candidate.sourceUpdatedAt
        ? candidate.retryCount : 0,
      stage1: attemptStatus || stageStatus ? {
        status: attemptStatus ?? stageStatus,
        sourceUpdatedAt: attemptStatus ? attemptSourceUpdatedAt : stageUpdatedAt,
        sourceTurnId: attemptStatus ? attemptSourceTurnId : stageTurnId,
        retryAfter: candidate.retryAfter,
      } : null,
    }))
  }

  function transcript(threadId, generation) {
    const messages = []
    for (const row of transcriptRows.all(threadId, generation).reverse()) {
      if (row.role === 'step') {
        if (row.title) messages.push({ role: 'step', title: row.title })
        continue
      }
      const text = row.role === 'user' ? plainDraftText(decodeDraft(row.text)) : row.text
      const previous = messages.at(-1)
      if (row.role === 'assistant' && previous?.role === 'assistant' && previous.turnId === row.turnId) previous.text += text
      else messages.push({ role: row.role, text, turnId: row.turnId })
    }
    return memoryTranscript(messages, files, limits)
  }

  function retryAfter(retryCount, current) {
    const delay = limits.retryBackoffMs[Math.min(Math.max(0, retryCount), limits.retryBackoffMs.length - 1)]
    return iso(current + delay)
  }

  function stillValid(item, token, manual, signal) {
    return enabled() && guard(token, manual) && !signal?.aborted &&
      (!item || Boolean(currentSource.get(item.threadId, item.sourceTurnId, item.sourceUpdatedAt)))
  }

  async function run({ immediate = false, token, manual = false, signal } = {}) {
    if (!stillValid(null, token, manual, signal) || !textGeneration?.configured?.('memory')) return 0
    const current = clock()
    const candidates = loadCandidates()
    const chosen = selectStage1(candidates, current, limits, { immediate })
    if (!chosen.length) return 0
    const claimed = []
    transaction(() => {
      for (const candidate of chosen) {
        if (!stillValid(null, token, manual, signal)) break
        // Accepted fields remain the last validated evidence while attempt* tracks this refresh.
        const result = db.prepare(`INSERT INTO memoryStage1(threadId,status,sourceTurnId,sourceUpdatedAt,
            attemptStatus,attemptSourceTurnId,attemptSourceUpdatedAt)
          VALUES(?,'failed',NULL,?,'pending',?,?)
          ON CONFLICT(threadId) DO UPDATE SET attemptStatus='pending',
            attemptSourceTurnId=excluded.attemptSourceTurnId,attemptSourceUpdatedAt=excluded.attemptSourceUpdatedAt,
            retryCount=CASE WHEN memoryStage1.attemptSourceTurnId IS NOT excluded.attemptSourceTurnId OR
                memoryStage1.attemptSourceUpdatedAt IS NOT excluded.attemptSourceUpdatedAt THEN 0 ELSE memoryStage1.retryCount END,
            retryAfter=NULL,lastError=''
          WHERE (memoryStage1.sourceTurnId IS NOT excluded.attemptSourceTurnId OR
              memoryStage1.sourceUpdatedAt IS NOT excluded.attemptSourceUpdatedAt OR
              memoryStage1.attemptStatus='pending' OR
              (memoryStage1.attemptStatus='failed' AND
                (memoryStage1.retryAfter IS NULL OR memoryStage1.retryAfter<=?)))`)
          .run(candidate.threadId, candidate.sourceUpdatedAt, candidate.sourceTurnId, candidate.sourceUpdatedAt, iso(current))
        if (result.changes) claimed.push(candidate)
      }
    })
    if (!claimed.length) return 0

    let cursor = 0, completed = 0
    const settledIds = new Set()
    const workers = Array.from({ length: Math.min(limits.phase1Concurrency, claimed.length) }, async () => {
      while (cursor < claimed.length) {
        const item = claimed[cursor++]
        if (!stillValid(item, token, manual, signal)) continue
        let errorText = ''
        try {
          const prompt = stage1Prompt({ transcript: transcript(item.threadId, item.generation), projectPath: projectPath.get(item.threadId)?.path ?? '',
            modelSelections: modelSelectionRows.all(item.threadId, item.generation) })
          let helperError = ''
          const output = await textGeneration.runPrompt('memory', prompt, {
            memoryStage: 'phase1',
            timeoutMs: limits.timeoutMs,
            maxTokens: limits.maxTokens,
            maxOutputChars: limits.maxSummaryBytes + limits.maxRawMemoryBytes,
            signal,
            onError: error => { helperError = String(error?.message || '') },
          })
          if (!output) throw new Error(helperError || '记忆模型未返回可用文本，可能超过服务端输出长度上限。')
          const parsed = parseStage1(output, limits)
          if (!stillValid(item, token, manual, signal)) continue
          transaction(() => {
            if (!stillValid(item, token, manual, signal)) return
            const result = db.prepare(`UPDATE memoryStage1 SET status=?,sourceTurnId=?,sourceUpdatedAt=?,
                rolloutSlug=?,rolloutSummary=?,rawMemory=?,generatedAt=?,selectedForPhase2=0,selectedSourceUpdatedAt=NULL,
                attemptStatus=NULL,attemptSourceTurnId=NULL,attemptSourceUpdatedAt=NULL,
                retryCount=0,retryAfter=NULL,lastError=''
              WHERE threadId=? AND attemptStatus='pending' AND attemptSourceTurnId=? AND attemptSourceUpdatedAt=?
                AND (?=1 OR (SELECT generateMemories FROM settings)=1)`)
              .run(parsed.noOp ? 'succeeded_no_output' : 'succeeded', item.sourceTurnId, item.sourceUpdatedAt,
                parsed.rolloutSlug, parsed.rolloutSummary, parsed.rawMemory, iso(clock()),
                item.threadId, item.sourceTurnId, item.sourceUpdatedAt, Number(manual))
            if (result.changes) { completed++; settledIds.add(item.threadId) }
          })
        } catch (error) {
          errorText = redactSecrets(String(error?.message || '记忆提炼失败。')).slice(0, 300)
        }
        if (errorText && stillValid(null, token, manual, signal)) {
          transaction(() => {
            if (!stillValid(item, token, manual, signal)) return
            const retryCount = Math.max(0, item.retryCount || 0) + 1
            const result = db.prepare(`UPDATE memoryStage1 SET attemptStatus='failed',retryCount=?,retryAfter=?,lastError=?
              WHERE threadId=? AND attemptStatus='pending' AND attemptSourceTurnId=? AND attemptSourceUpdatedAt=?
                AND (?=1 OR (SELECT generateMemories FROM settings)=1)`)
              .run(retryCount, retryAfter(retryCount - 1, clock()), errorText,
                item.threadId, item.sourceTurnId, item.sourceUpdatedAt, Number(manual))
            if (result.changes) settledIds.add(item.threadId)
          })
        }
      }
    })
    try {
      const settled = await Promise.allSettled(workers)
      const failure = settled.find(result => result.status === 'rejected')
      if (failure) throw failure.reason
    } finally {
      const retry = iso(clock())
      transaction(() => {
        const resetPending = db.prepare(`UPDATE memoryStage1 SET attemptStatus='failed',retryAfter=?,
            lastError='记忆提炼已中断，等待重新整理。'
          WHERE threadId=? AND attemptStatus='pending' AND attemptSourceTurnId=? AND attemptSourceUpdatedAt=?`)
        for (const item of claimed) {
          if (!settledIds.has(item.threadId)) resetPending.run(retry, item.threadId, item.sourceTurnId, item.sourceUpdatedAt)
        }
      })
    }
    return completed
  }

  run.shouldTriggerIncremental = () => {
    if (!textGeneration?.configured?.('memory')) return false
    const current = clock()
    const candidates = loadCandidates()
    const eligible = selectStage1(candidates, current, { ...limits, phase1BatchLimit: Number.MAX_SAFE_INTEGER }, { immediate: true })
    if (!eligible.length) return false
    if (eligible.length >= limits.incrementalThreadThreshold) return true
    const enriched = eligible.map(item => ({
      ...item,
      deltaChars: deltaCharCount.get(item.threadId, item.generation, item.acceptedUpdatedAt, item.acceptedUpdatedAt)?.chars ?? 0,
    }))
    return shouldTriggerIncremental(enriched, current, limits)
  }

  run.nextWakeDelay = () => {
    if (!textGeneration?.configured?.('memory')) return null
    return nextWakeDelayMs(loadCandidates(), clock(), limits)
  }
  return run
}
