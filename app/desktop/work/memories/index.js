import { DESKTOP } from '../../../../core/contracts/spec.js'
import { memoryWorkspace } from './workspace.js'
import { memoryReadPath } from './read.js'
import { runStage1, stage1FailureSummary } from './phase1.js'
import { runStage2 } from './phase2.js'
import { selectedMemorySources } from './sources.js'
import { reject } from '../database.js'
import { defaultAgentRoles } from '../algorithms/agent-routing.js'
import { logMemoryDiagnostic } from './diagnostics.js'

const files = DESKTOP.files.workMemoryFiles
const limits = DESKTOP.work.memories
const emptyFiles = Object.freeze({ basePath: '', hasMemoryMd: false, hasSummaryMd: false, bytes: 0 })

export function createMemories({ db, transaction, directory, textGeneration, enabled, push, agentRoleContext }) {
  let workspace = null, unavailableError = ''
  if (enabled()) {
    transaction(() => {
      // A new work host owns the SQLite lock, so any previous in-flight state is dead.
      db.prepare(`UPDATE memoryStage1 SET
        attemptStatus=CASE WHEN attemptStatus='pending' THEN 'failed' ELSE attemptStatus END,
        status=CASE WHEN status='pending' THEN 'failed' ELSE status END,
        retryAfter=CASE WHEN attemptStatus='pending' OR status='pending' THEN ? ELSE retryAfter END,
        lastError=CASE WHEN attemptStatus='pending' OR status='pending'
          THEN '工作台已重启，请稍后重试。' ELSE lastError END
        WHERE attemptStatus='pending' OR status='pending'`).run(new Date(Date.now() + limits.retryBackoffMs[0]).toISOString())
      db.prepare("UPDATE memoryJob SET status='idle' WHERE id='phase2' AND status='running'").run()
    })
    try { workspace = memoryWorkspace(directory) }
    catch (error) { unavailableError = String(error?.message || '工作台记忆目录不可用。').slice(0, 200) }
  }
  const ready = () => enabled() && !!workspace
  const readForTurn = memoryReadPath({ db, workspace: workspace ?? { basePath: '' }, enabled: ready })
  let epoch = 0, closed = false, running = null, runningOptions = null, activeController = null,
    queued = null, queuedCompletion = null, idle = null
  let cachedFiles = emptyFiles, publishedValid = false

  const settings = () => db.prepare('SELECT useMemories,generateMemories FROM settings').get()
  const guard = (token, manual) => !closed && token === epoch && ready() && (manual || !!settings()?.generateMemories)
  const phase1 = runStage1({ db, transaction, textGeneration, enabled: ready, guard })
  const phase2 = runStage2({ db, transaction, workspace, textGeneration, enabled: ready, guard, agentRoleContext,
    log: event => logMemoryDiagnostic(directory, event) })

  function invalidateSources() {
    const resumeManual = !!(runningOptions?.manual || queued?.manual)
    epoch++
    activeController?.abort()
    return resumeManual
  }
  function clearIdle() { clearTimeout(idle); idle = null }
  function armIdle() {
    clearIdle()
    if (closed || !ready() || !settings()?.generateMemories) return
    const delay = phase1.nextWakeDelay?.()
    if (!Number.isFinite(delay) || delay < 0) return
    idle = setTimeout(() => { idle = null; scheduleAndRefresh().catch(() => {}) }, delay).unref()
  }

  async function execute({ immediate = false, manual = false } = {}) {
    if (closed || !ready() || (!manual && !settings()?.generateMemories)) return false
    const token = epoch
    const controller = new AbortController()
    activeController = controller
    try {
      const stage1Changed = await phase1({ immediate, token, manual, signal: controller.signal })
      if (!guard(token, manual) || controller.signal.aborted) return false
      const stage2Changed = await phase2({ token, manual, signal: controller.signal })
      return !!stage1Changed || !!stage2Changed
    } finally {
      if (activeController === controller) activeController = null
      armIdle()
    }
  }

  function schedule(options = {}) {
    if (closed || !ready()) return Promise.resolve(false)
    if (running) {
      queued = { immediate: !!(queued?.immediate || options.immediate), manual: !!(queued?.manual || options.manual) }
      queuedCompletion ??= Promise.withResolvers()
      return queuedCompletion.promise
    }
    runningOptions = options
    running = execute(options).catch(() => false).finally(() => {
      running = null
      runningOptions = null
      if (queued && !closed) {
        const next = queued, completion = queuedCompletion
        queued = null; queuedCompletion = null
        schedule(next).then(completion?.resolve, completion?.reject)
      }
    })
    return running
  }

  const scheduleAndRefresh = options => {
    if (closed || !ready()) return Promise.resolve(false)
    return schedule(options).then(changed => {
      if (changed && !closed && ready()) {
        refreshFiles()
        push?.()
      }
      return changed
    })
  }

  function refreshFiles() {
    if (closed || !ready()) {
      cachedFiles = { ...emptyFiles }
      publishedValid = false
      return cachedFiles
    }
    try {
      const snapshot = readForTurn.approvedSnapshot()
      if (!snapshot) {
        publishedValid = false
        cachedFiles = { basePath: workspace.basePath, hasMemoryMd: false, hasSummaryMd: false, bytes: 0 }
        return cachedFiles
      }
      const value = workspace.status()
      publishedValid = true
      cachedFiles = { basePath: workspace.basePath, hasMemoryMd: !!value.hasMemoryMd,
        hasSummaryMd: !!value.hasSummaryMd, bytes: value.bytes ?? 0 }
    } catch {
      publishedValid = false
      cachedFiles = { ...emptyFiles, basePath: workspace.basePath }
    }
    return cachedFiles
  }

  function status({ refresh = false } = {}) {
    const values = settings()
    if (!enabled()) return {
      enabled: false,
      useMemories: !!values?.useMemories,
      generateMemories: !!values?.generateMemories,
      modelConfigured: !!textGeneration?.configured?.('memory'),
      stage1Count: 0, selectedCount: 0,
      phase1: { failedCount: 0, sampleError: '' },
      phase2: { status: 'idle', lastSuccessAt: null, lastError: '' },
      files: { ...emptyFiles },
    }
    if (refresh) refreshFiles()
    const valid = ready() && publishedValid && !!readForTurn.approvedSnapshot()
    const counts = db.prepare(`SELECT count(*) stage1Count,
      sum(CASE WHEN selectedForPhase2=1 AND selectedSourceUpdatedAt=sourceUpdatedAt THEN 1 ELSE 0 END) selectedCount
      FROM memoryStage1 WHERE sourceTurnId IS NOT NULL AND status IN ('succeeded','succeeded_no_output')`).get()
    const phase = db.prepare("SELECT status,lastSuccessAt,lastError FROM memoryJob WHERE id='phase2'").get()
    return {
      enabled: true,
      useMemories: !!values?.useMemories,
      generateMemories: !!values?.generateMemories,
      modelConfigured: !!textGeneration?.configured?.('memory'),
      stage1Count: counts?.stage1Count ?? 0,
      selectedCount: valid ? (counts?.selectedCount ?? 0) : 0,
      phase1: stage1FailureSummary(db),
      phase2: !ready()
        ? { status: 'failed', lastSuccessAt: phase?.lastSuccessAt ?? null, lastError: unavailableError || '工作台记忆目录不可用。' }
        : { status: phase?.status ?? 'idle', lastSuccessAt: phase?.lastSuccessAt ?? null, lastError: phase?.lastError ?? '' },
      files: ready() && valid ? { ...cachedFiles } : { ...emptyFiles, basePath: workspace?.basePath ?? '' },
    }
  }

  function setSettings(input) {
    const keys = Object.keys(input).filter(key => key !== 'action')
    if (!keys.length || keys.some(key => !['useMemories', 'generateMemories'].includes(key)) ||
        keys.some(key => typeof input[key] !== 'boolean')) reject('记忆设置无效。')
    const before = settings()
    const nextUse = Object.hasOwn(input, 'useMemories') ? Number(input.useMemories) : Number(before.useMemories)
    const nextGenerate = Object.hasOwn(input, 'generateMemories') ? Number(input.generateMemories) : Number(before.generateMemories)
    transaction(() => db.prepare('UPDATE settings SET useMemories=?,generateMemories=?').run(nextUse, nextGenerate))
    if (nextGenerate !== Number(before.generateMemories)) {
      if (!nextGenerate) { invalidateSources(); clearIdle() }
    }
    return status()
  }

  function setThreadMode(threadId, mode) {
    if (!['enabled', 'disabled'].includes(mode)) reject('会话记忆模式无效。')
    const thread = db.prepare('SELECT memoryMode FROM thread WHERE id=?').get(threadId)
    if (!thread) reject('会话已不存在。')
    if (thread.memoryMode === mode) return {}
    db.prepare('UPDATE thread SET memoryMode=? WHERE id=?').run(mode, threadId)
    if (mode === 'disabled') db.prepare('DELETE FROM memoryStage1 WHERE threadId=?').run(threadId)
    return { afterCommit() {
      if (mode === 'disabled') pruneSources([threadId])
      else invalidateSources()
    } }
  }

  function pruneDeletedCitations(removedIds) {
    const idSet = new Set(removedIds.map(id => String(id).toLowerCase()))
    const prefixes = new Set(removedIds.map(id => String(id).toLowerCase().replaceAll('-', '').slice(0, limits.rolloutIdChars)))
    if (!idSet.size) return
    const rows = db.prepare('SELECT id,memoryCitations FROM message WHERE memoryCitations IS NOT NULL').all()
    const update = db.prepare('UPDATE message SET memoryCitations=? WHERE id=?')
    for (const row of rows) {
      let parsed
      try { parsed = JSON.parse(row.memoryCitations) } catch { continue }
      if (!parsed || typeof parsed !== 'object') continue
      const entries = Array.isArray(parsed.entries) ? parsed.entries : []
      const threadIds = Array.isArray(parsed.threadIds) ? parsed.threadIds : []
      const nextThreadIds = threadIds.filter(id => !idSet.has(String(id).toLowerCase()))
      const nextEntries = entries.filter(entry => {
        if (!entry || typeof entry.path !== 'string' || !entry.path.startsWith(files.rollouts + '/')) return true
        const match = /^\d{4}-\d{2}-\d{2}-([0-9a-f]+)-/i.exec(entry.path.slice(files.rollouts.length + 1))
        return !match || !prefixes.has(match[1].toLowerCase())
      })
      if (nextThreadIds.length === threadIds.length && nextEntries.length === entries.length) continue
      const nextValue = nextEntries.length || nextThreadIds.length
        ? JSON.stringify({ entries: nextEntries, threadIds: nextThreadIds })
        : null
      update.run(nextValue, row.id)
    }
  }

  function pruneSources(removedIds = []) {
    invalidateSources()
    if (closed) return false
    const ids = Array.isArray(removedIds) ? removedIds.filter(Boolean) : []
    const cleanupWorkspace = workspace ?? memoryWorkspace(directory, { create: false })
    if (!cleanupWorkspace) return false
    let changed = cleanupWorkspace.pruneRoleEvidence(ids, selectedMemorySources(db, limits))
    transaction(() => { pruneDeletedCitations(ids) })
    if (!enabled()) return changed
    if (ready()) {
      const job = db.prepare("SELECT generation,watermark FROM memoryJob WHERE id='phase2'").get()
      if (job && job.watermark) {
        const records = selectedMemorySources(db, limits)
        try {
          const explicitlyDisabled = ids.some(id =>
            db.prepare("SELECT 1 FROM thread WHERE id=? AND memoryMode='disabled'").get(id))
          const clearDocuments = explicitlyDisabled && !records.length && workspace.status().hasMemoryMd
          const nextWatermark = clearDocuments
            ? (() => {
                const prepared = workspace.prepare(records, { generation: job.generation })
                prepared.publish({ memoryMd: '', memorySummaryMd: '' })
                return prepared.watermark
              })()
            : workspace.pruneSources(records, { generation: job.generation })
          if (nextWatermark && (nextWatermark !== job.watermark || clearDocuments)) {
            transaction(() => {
              db.prepare('UPDATE memoryStage1 SET selectedForPhase2=0,selectedSourceUpdatedAt=NULL').run()
              const mark = db.prepare(`UPDATE memoryStage1 SET selectedForPhase2=1,selectedSourceUpdatedAt=?
                WHERE threadId=? AND status='succeeded' AND sourceTurnId=? AND sourceUpdatedAt=?`)
              for (const row of records) mark.run(row.sourceUpdatedAt, row.threadId, row.sourceTurnId, row.sourceUpdatedAt)
              db.prepare("UPDATE memoryJob SET watermark=? WHERE id='phase2' AND generation=?")
                .run(nextWatermark, job.generation)
            })
            changed = true
          }
        } catch {}
      }
      refreshFiles()
      armIdle()
      if (changed) push?.()
    }
    return changed
  }

  function noteActivity() {
    if (closed || !ready() || !settings()?.generateMemories) return Promise.resolve(false)
    if (phase1.shouldTriggerIncremental?.()) return scheduleAndRefresh({ immediate: true })
    armIdle()
    return Promise.resolve(false)
  }

  function reset() {
    epoch++
    activeController?.abort()
    if (queuedCompletion) queuedCompletion.resolve(false)
    queued = queuedCompletion = null
    clearIdle()
    if (!workspace) reject('工作台记忆目录未通过安全检查，无法重置。')
    // Advance generation and clear database rows before deleting disk artifacts.
    transaction(() => {
      db.prepare('DELETE FROM memoryStage1').run()
      db.prepare(`DELETE FROM agentRole WHERE id NOT IN (${defaultAgentRoles.map(() => '?').join(',')})`)
        .run(...defaultAgentRoles.map(role => role.id))
      const update = db.prepare(`UPDATE agentRole SET title=?,providerId='',model='',effort='',whenToUse=?,updatedAt=? WHERE id=?`)
      const updatedAt = new Date().toISOString()
      for (const role of defaultAgentRoles) update.run(role.title, role.whenToUse, updatedAt, role.id)
      db.prepare('UPDATE message SET memoryCitations=NULL WHERE memoryCitations IS NOT NULL').run()
      db.prepare(`UPDATE memoryJob SET generation=generation+1,status='idle',watermark='',lastRunAt=NULL,
        lastSuccessAt=NULL,lastError='' WHERE id='phase2'`).run()
    })
    workspace.reset()
    unavailableError = ''
    refreshFiles()
    armIdle()
    push?.()
    return status()
  }

  function readFile(path) {
    if (!ready()) reject('工作台记忆目录不可用，请先重置记忆。')
    try { return { path, text: readForTurn.readFile(path) } }
    catch { reject('记忆文件不存在或路径无效。') }
  }

  function readRoleHandbook(roleId, projectId) {
    if (!ready()) reject('工作台记忆目录不可用，请先重置记忆。')
    if (!db.prepare('SELECT 1 FROM agentRole WHERE id=?').get(roleId)) reject('角色已不存在。')
    try { return workspace.readRoleHandbook(roleId, projectId) }
    catch (error) { reject(String(error?.message || '角色手册读取失败。')) }
  }

  function rememberRolePreference({ roleId, projectId, topic, preference }) {
    if (!ready()) reject('工作台记忆目录不可用，请先重置记忆。')
    if (!db.prepare('SELECT 1 FROM agentRole WHERE id=?').get(roleId)) reject('角色已不存在。')
    try {
      const changed = workspace.rememberRolePreference({ roleId, projectId, topic, preference })
      if (changed) push?.()
      return changed
    } catch (error) { reject(String(error?.message || '角色偏好保存失败。')) }
  }

  function removeRoleHandbook(roleId) {
    try {
      const cleanupWorkspace = workspace ?? memoryWorkspace(directory, { create: false })
      if (!cleanupWorkspace) return false
      const changed = cleanupWorkspace.removeRoleHandbook(roleId)
      if (changed) push?.()
      return changed
    } catch (error) { reject(String(error?.message || '角色手册删除失败。')) }
  }

  function handle(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) reject('记忆命令无效。')
    if (input.action === 'status' && Object.keys(input).length === 1) return status({ refresh: true })
    if (!enabled()) reject('记忆插件未启用。')
    if (input.action === 'setSettings') return setSettings(input)
    if (input.action === 'runNow' && Object.keys(input).length === 1) {
      if (closed) reject('记忆任务已关闭，请重新连接工作台。')
      if (!ready()) return Promise.resolve(status())
      return scheduleAndRefresh({ immediate: true, manual: true }).then(() => status())
    }
    if (input.action === 'reset' && Object.keys(input).length === 1) return reset()
    if (input.action === 'readFile' && Object.keys(input).length === 2 && typeof input.path === 'string') return readFile(input.path)
    reject('记忆命令无效。')
  }

  refreshFiles()

  return Object.freeze({
    readForTurn, status, handle, setThreadMode, invalidateSources, pruneSources, noteActivity,
    schedule: scheduleAndRefresh, readRoleHandbook, rememberRolePreference, removeRoleHandbook,
    async close() {
      closed = true
      epoch++
      activeController?.abort()
      clearIdle()
      if (queuedCompletion) queuedCompletion.resolve(false)
      queued = queuedCompletion = null
      try { await running?.catch(() => {}) } catch {}
    },
  })
}
