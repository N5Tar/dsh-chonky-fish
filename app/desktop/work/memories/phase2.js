import { DESKTOP } from '../../../../core/contracts/spec.js'
import { parseStage2 } from './algorithms/parse.js'
import { stage2Prompt } from './algorithms/prompts.js'
import { redactSecrets } from './algorithms/redact.js'
import { selectedMemorySources } from './sources.js'

const files = DESKTOP.files.workMemoryFiles
const limits = DESKTOP.work.memories
const iso = value => new Date(value).toISOString()

function sourceSet(records) {
  return JSON.stringify(records.map(row => [row.threadId, row.sourceTurnId, row.sourceUpdatedAt])
    .sort((a, b) => a[0] < b[0] ? -1 : Number(a[0] > b[0])))
}

export function runStage2({ db, transaction, workspace, textGeneration, enabled, guard }) {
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

  function markPublished(generation, watermark, records) {
    const selected = db.prepare(`SELECT threadId,sourceTurnId,sourceUpdatedAt FROM memoryStage1
      WHERE selectedForPhase2=1 AND selectedSourceUpdatedAt=sourceUpdatedAt`).all()
    if (sourceSet(selected) !== sourceSet(records)) {
      db.prepare('UPDATE memoryStage1 SET selectedForPhase2=0,selectedSourceUpdatedAt=NULL').run()
      const mark = db.prepare(`UPDATE memoryStage1 SET selectedForPhase2=1,selectedSourceUpdatedAt=?
        WHERE threadId=? AND status='succeeded' AND sourceTurnId=? AND sourceUpdatedAt=?`)
      for (const row of records) mark.run(row.sourceUpdatedAt, row.threadId, row.sourceTurnId, row.sourceUpdatedAt)
    }
    return db.prepare(`UPDATE memoryJob SET status='succeeded',watermark=?,lastSuccessAt=?,lastError=''
      WHERE id='phase2' AND generation=? AND status='running'`).run(watermark, nowIso(), generation).changes === 1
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

    let finished = false, failed = false, failureMessage = ''
    try {
      const records = currentRecords()
      const expectedSet = sourceSet(records)
      const prepared = await workspace.prepare(records, { generation })
      if (signal?.aborted || !matching(token, manual, generation, expectedSet, prepared.watermark)) return false

      const job = db.prepare("SELECT watermark FROM memoryJob WHERE id='phase2'").get()
      const priorWatermark = job?.watermark ?? ''
      const priorPublished = !!priorWatermark && workspace.isPublished(generation, priorWatermark)
      const nextThreadIds = new Set(records.map(row => String(row.threadId).toLowerCase()))
      const removedEvidence = (prepared.publishedThreadIds ?? []).some(id => !nextThreadIds.has(id))
      const fresh = prepared.requiresFreshMemory || !priorPublished || removedEvidence

      const publish = documents => {
        if (!matching(token, manual, generation, expectedSet, prepared.watermark)) return false
        prepared.publish(documents)
        transaction(() => {
          if (!matching(token, manual, generation, expectedSet, prepared.watermark)) return
          finished = markPublished(generation, prepared.watermark, records)
        })
        return finished
      }

      if (!prepared.diff && !fresh && priorWatermark === prepared.watermark) {
        prepared.commit()
        finished = true
        return false
      }
      if (!records.length) return publish({ memoryMd: '', memorySummaryMd: '' })

      const diff = fresh ? prepared.fullDiff() : prepared.diff
      if (!textGeneration?.configured?.('memory')) return false

      const memoryMd = fresh ? '' : workspace.readFile(files.index, { generation, watermark: priorWatermark })
      const memorySummaryMd = fresh ? '' : workspace.readFile(files.summary, { generation, watermark: priorWatermark })
      const prompt = stage2Prompt({ diff, memoryMd, memorySummaryMd }, files, limits)
      let helperError = ''
      const output = await textGeneration.runPrompt('memory', prompt, {
        timeoutMs: limits.timeoutMs,
        maxTokens: limits.maxTokens,
        maxOutputChars: limits.maxMemoryMdBytes + limits.maxSummaryMdBytes + 4096,
        signal,
        onError: error => { helperError = String(error?.message || '') },
      })
      if (!output) throw new Error(helperError || '记忆模型未返回可用文本，可能超过服务端输出长度上限。')
      const parsed = parseStage2(output, limits)
      if (signal?.aborted || !matching(token, manual, generation, expectedSet, prepared.watermark)) return false

      const nextDocs = parsed.noOp
        ? fresh ? { memoryMd: '', memorySummaryMd: '' } : { memoryMd, memorySummaryMd }
        : { memoryMd: parsed.memoryMd, memorySummaryMd: parsed.memorySummaryMd }
      return publish(nextDocs)
    } catch (error) {
      failed = true
      failureMessage = redactSecrets(String(error?.message || '记忆整合失败。')).slice(0, 300)
      return false
    } finally {
      if (!finished) release(generation, failed, failureMessage)
    }
  }

  return run
}
