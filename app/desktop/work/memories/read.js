import { DESKTOP } from '../../../../core/contracts/spec.js'
import { memoryReadPrompt } from './algorithms/prompts.js'
import { selectedMemorySources } from './sources.js'

const files = DESKTOP.files.workMemoryFiles
const limits = DESKTOP.work.memories
const lineCount = body => (body.endsWith('\n') ? body.slice(0, -1) : body).split('\n').length

function recordsKey(records) {
  return JSON.stringify(records.map(row => [row.threadId, row.sourceTurnId, row.sourceUpdatedAt,
    row.rolloutSlug, row.rolloutSummary, row.rawMemory]))
}

export function memoryReadPath({ db, workspace, enabled }) {
  let cachedKey = '', cachedSnapshot = null

  const approvedSnapshot = () => {
    const job = db.prepare("SELECT generation,watermark FROM memoryJob WHERE id='phase2'").get()
    if (!job || !job.watermark) return null
    const records = selectedMemorySources(db, limits)
    const stamp = workspace.baselineKey?.() ?? ''
    const key = stamp + '|' + job.generation + '|' + job.watermark + '|' + recordsKey(records)
    if (key === cachedKey) return cachedSnapshot
    const threadIds = workspace.publishedThreadIds(job.generation, job.watermark, records)
    cachedKey = key
    cachedSnapshot = threadIds ? { threadIds, generation: job.generation, watermark: job.watermark } : null
    return cachedSnapshot
  }

  function citableIds(threadId) {
    try {
      if (!enabled() || !db.prepare('SELECT useMemories FROM settings').get()?.useMemories ||
          db.prepare("SELECT 1 FROM thread WHERE id=? AND memoryMode='enabled'").get(threadId) == null) return []
      return approvedSnapshot()?.threadIds ?? []
    } catch { return [] }
  }

  function readForTurn({ threadId, newSession, wake, text }) {
    try {
      if (!newSession || wake || !enabled() || typeof text !== 'string' || text.trimStart().startsWith('/')) return
      const settings = db.prepare('SELECT useMemories FROM settings').get()
      const thread = db.prepare('SELECT memoryMode FROM thread WHERE id=?').get(threadId)
      if (!settings?.useMemories || thread?.memoryMode !== 'enabled') return
      const snapshot = approvedSnapshot()
      if (!snapshot?.threadIds.length) return
      const summary = workspace.readFile(files.summary, snapshot)
      if (!summary.trim()) return
      return { instructions: memoryReadPrompt({ basePath: workspace.basePath, summary }, files, limits),
        threadIds: snapshot.threadIds }
    } catch { return }
  }
  readForTurn.readFile = path => {
    const snapshot = approvedSnapshot()
    if (!snapshot) throw new Error('记忆内容尚未通过当前来源校验。')
    return workspace.readFile(path, snapshot)
  }
  readForTurn.approvedSnapshot = approvedSnapshot
  readForTurn.citableIds = citableIds
  readForTurn.validCitations = entries => {
    if (!enabled()) return []
    const snapshot = approvedSnapshot()
    if (!snapshot) return []
    const fileLines = new Map()
    return entries.filter(entry => {
      try {
        let count = fileLines.get(entry.path)
        if (count === undefined) {
          const body = workspace.readFile(entry.path, snapshot)
          count = body ? lineCount(body) : 0
          fileLines.set(entry.path, count)
        }
        return count > 0 && entry.endLine <= count
      } catch { return false }
    })
  }
  return readForTurn
}
