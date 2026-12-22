import { selectStage2 } from './algorithms/select.js'

export const currentThreadSource = `FROM thread t JOIN memoryJob job ON job.id='phase2'
  JOIN turn source ON source.id=t.turnId AND source.threadId=t.id
  WHERE source.status='completed' AND source.memoryEligible=1 AND source.memoryGeneration>=job.generation`

export const eligibleTurnSource = `FROM memoryStage1 s JOIN thread t ON t.id=s.threadId
  JOIN turn source ON source.id=s.sourceTurnId AND source.threadId=s.threadId
  JOIN memoryJob job ON job.id='phase2'
  WHERE source.status='completed' AND source.memoryEligible=1 AND source.memoryGeneration>=job.generation`

const sourceRows = `SELECT s.threadId,s.status,s.sourceTurnId,s.sourceUpdatedAt,s.rolloutSlug,s.rolloutSummary,s.rawMemory,
    s.usageCount,s.lastUsageAt,s.generatedAt,s.selectedForPhase2,s.selectedSourceUpdatedAt,t.memoryMode
  ${eligibleTurnSource}`

// Phase two and turn reads must see the same permission-checked source set.
export function selectedMemorySources(db, limits, now = Date.now()) {
  return selectStage2(db.prepare(sourceRows).all(), now, limits)
}
