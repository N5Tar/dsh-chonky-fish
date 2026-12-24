import { DESKTOP } from '../../../../core/contracts/spec.js'
import { parseStage2 } from './algorithms/parse.js'
import { stage2Prompt } from './algorithms/prompts.js'
import { redactSecrets } from './algorithms/redact.js'
import { selectedMemorySources } from './sources.js'
import { mergeModelPreferences } from '../algorithms/agent-routing.js'
import { cleanModelPreferences } from './algorithms/model-preferences.js'

const files = DESKTOP.files.workMemoryFiles
const limits = DESKTOP.work.memories
const iso = value => new Date(value).toISOString()

function sourceSet(records) {
  return JSON.stringify(records.map(row => [row.threadId, row.sourceTurnId, row.sourceUpdatedAt])
    .sort((a, b) => a[0] < b[0] ? -1 : Number(a[0] > b[0])))
}

export function runStage2({ db, transaction, workspace, textGeneration, enabled, guard, agentRoleContext, log }) {
  const nowIso = () => iso(Date.now())
  const currentRecords = () => selectedMemorySources(db, limits)

  function acquire(token, manual) {
    let generation
    transaction(() => {
      if (!enabled() || !guard(token, manual)) return
      const result = db.prepare(`UPDATE memoryJob SET status='running',lastRunAt=?,lastError=''
        WHERE id='phase2' AND status!='running'`).run(nowIso())
      if (result.changes) generation = db.prepare("SELECT generation FROM memoryJob WHERE id='phase2'").get()?.generation
    })
    return generation
  }

  function matching(token, manual, generation, expectedSet, expectedWatermark) {
    if (!enabled() || !guard(token, manual)) return false
    const job = db.prepare("SELECT generation,status FROM memoryJob WHERE id='phase2'").get()
    if (!job || job.generation !== generation || job.status !== 'running') return false
    const records = currentRecords()
    if (sourceSet(records) !== expectedSet) return false
    return workspace.watermark(records) === expectedWatermark
  }

  function markPublished(generation, watermark, records, modelPreferences) {
    const selected = db.prepare(`SELECT threadId,sourceTurnId,sourceUpdatedAt FROM memoryStage1
      WHERE selectedForPhase2=1 AND selectedSourceUpdatedAt=sourceUpdatedAt`).all()
    if (sourceSet(selected) !== sourceSet(records)) {
      db.prepare('UPDATE memoryStage1 SET selectedForPhase2=0,selectedSourceUpdatedAt=NULL').run()
      const mark = db.prepare(`UPDATE memoryStage1 SET selectedForPhase2=1,selectedSourceUpdatedAt=?
        WHERE threadId=? AND status='succeeded' AND sourceTurnId=? AND sourceUpdatedAt=?`)
      for (const row of records) mark.run(row.sourceUpdatedAt, row.threadId, row.sourceTurnId, row.sourceUpdatedAt)
    }
    const preferences = syncAgentRoles(records.length ? modelPreferences : [])
    const published = db.prepare(`UPDATE memoryJob SET status='succeeded',watermark=?,lastSuccessAt=?,lastError=''
      WHERE id='phase2' AND generation=? AND status='running'`).run(watermark, nowIso(), generation).changes === 1
    return { published, preferences }
  }

  function syncAgentRoles(preferences) {
    const existing = db.prepare('SELECT * FROM agentRole ORDER BY id').all()
    const stats = { proposed: preferences?.length ?? null, updated: 0, removed: 0 }
    if (preferences === undefined) return stats
    const context = agentRoleContext?.()
    if (!context) return stats
    const merged = mergeModelPreferences(existing, cleanModelPreferences(preferences), context)
    const save = db.prepare(`INSERT INTO agentRole(id,title,providerId,model,effort,whenToUse,updatedAt)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,providerId=excluded.providerId,
      model=excluded.model,effort=excluded.effort,whenToUse=excluded.whenToUse,updatedAt=excluded.updatedAt`)
    const keep = new Set(merged.map(row => row.id))
    const previous = new Map(existing.map(row => [row.id, row]))
    for (const row of merged) {
      const prior = previous.get(row.id)
      if (prior && ['title', 'providerId', 'model', 'effort', 'whenToUse'].every(key => prior[key] === row[key])) continue
      save.run(row.id,row.title,row.providerId,row.model,row.effort,row.whenToUse,row.updatedAt)
      stats.updated++
    }
    const remove = db.prepare('DELETE FROM agentRole WHERE id=?')
    for (const row of existing) if (!keep.has(row.id)) stats.removed += Number(remove.run(row.id).changes)
    return stats
  }

  function release(generation, failed, message = '') {
    transaction(() => {
      db.prepare(`UPDATE memoryJob SET status=?,lastError=? WHERE id='phase2' AND generation=? AND status='running'`)
        .run(failed ? 'failed' : 'idle', failed ? message : '', generation)
    })
  }

  async function run({ token, manual = false, signal } = {}) {
    if (!enabled() || !guard(token, manual) || signal?.aborted) return false
    const before = db.prepare("SELECT generation,watermark FROM memoryJob WHERE id='phase2'").get()
    if (before && before.status !== 'running') {
      const records = currentRecords()
      const prepared = await workspace.prepare(records, { generation: before.generation })
      if (!signal?.aborted && guard(token, manual) && !prepared.diff && !prepared.requiresFreshMemory &&
          before.watermark === prepared.watermark && workspace.isPublished(before.generation, before.watermark)) {
        prepared.commit()
        return false
      }
    }
    const generation = acquire(token, manual)
    if (!Number.isSafeInteger(generation) || generation < 0) return false

    const started = performance.now()
    let step = 'prepare', sourceCount = 0, preferenceStats
    let finished = false, failed = false, failureMessage = ''
    try {
      const records = currentRecords()
      sourceCount = records.length
      const expectedSet = sourceSet(records)
      const prepared = await workspace.prepare(records, { generation })
      if (signal?.aborted || !matching(token, manual, generation, expectedSet, prepared.watermark)) return false

      const job = db.prepare("SELECT watermark FROM memoryJob WHERE id='phase2'").get()
      const priorWatermark = job?.watermark ?? ''
      const priorPublished = !!priorWatermark && workspace.isPublished(generation, priorWatermark)
      const nextThreadIds = new Set(records.map(row => String(row.threadId).toLowerCase()))
      const removedEvidence = (prepared.publishedThreadIds ?? []).some(id => !nextThreadIds.has(id))
      const fresh = prepared.requiresFreshMemory || !priorPublished || removedEvidence

      const publish = (documents, modelPreferences) => {
        step = 'publish'
        if (!matching(token, manual, generation, expectedSet, prepared.watermark)) return false
        prepared.publish(documents)
        transaction(() => {
          if (!matching(token, manual, generation, expectedSet, prepared.watermark)) return
          const result = markPublished(generation, prepared.watermark, records, modelPreferences)
          finished = result.published
          preferenceStats = result.preferences
        })
        return finished
      }

      if (!prepared.diff && !fresh && priorWatermark === prepared.watermark) {
        prepared.commit()
        transaction(() => {
          db.prepare("UPDATE memoryJob SET status='succeeded' WHERE id='phase2' AND generation=? AND status='running'")
            .run(generation)
        })
        finished = true
        return false
      }
      if (!records.length) {
        if (priorPublished && !removedEvidence && workspace.status().hasMemoryMd) {
          prepared.commit()
          transaction(() => {
            db.prepare("UPDATE memoryJob SET status='succeeded' WHERE id='phase2' AND generation=? AND status='running'")
              .run(generation)
          })
          finished = true
          return false
        }
        return publish({ memoryMd: '', memorySummaryMd: '' })
      }

      const diff = fresh ? prepared.fullDiff() : prepared.diff
      if (!textGeneration?.configured?.('memory')) return false

      const memoryMd = fresh ? '' : workspace.readFile(files.index, { generation, watermark: priorWatermark })
      const memorySummaryMd = fresh ? '' : workspace.readFile(files.summary, { generation, watermark: priorWatermark })
      const roleContext = agentRoleContext?.() ?? { roles: [], providers: [] }
      const prompt = stage2Prompt({ diff, memoryMd, memorySummaryMd, roles: roleContext.roles, providers: roleContext.providers }, files, limits)
      let helperError = ''
      step = 'generation'
      const output = await textGeneration.runPrompt('memory', prompt, {
        memoryStage: 'phase2',
        timeoutMs: limits.timeoutMs,
        maxTokens: limits.maxTokens,
        maxOutputChars: limits.maxMemoryMdBytes + limits.maxSummaryMdBytes + 4096,
        signal,
        onError: error => { helperError = String(error?.message || '') },
      })
      if (!output) throw new Error(helperError || '记忆模型未返回可用文本，可能超过服务端输出长度上限。')
      step = 'parse'
      const parsed = parseStage2(output, limits)
      if (signal?.aborted || !matching(token, manual, generation, expectedSet, prepared.watermark)) return false

      const nextDocs = parsed.noOp
        ? fresh ? { memoryMd: '', memorySummaryMd: '' } : { memoryMd, memorySummaryMd }
        : { memoryMd: parsed.memoryMd, memorySummaryMd: parsed.memorySummaryMd }
      return publish(nextDocs, parsed.modelPreferences)
    } catch (error) {
      failed = true
      failureMessage = redactSecrets(String(error?.message || '记忆整合失败。')).slice(0, 300)
      return false
    } finally {
      if (!finished) release(generation, failed, failureMessage)
      log?.({ event: 'consolidation', stage: 'phase2', outcome: finished ? 'succeeded' : failed ? 'failed' : 'skipped',
        step, generation, sourceCount, elapsedMs: Math.round(performance.now() - started),
        ...(finished && preferenceStats && { preferences: preferenceStats }) })
    }
  }

  return run
}
