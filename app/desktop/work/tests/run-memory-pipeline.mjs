import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { openDatabase } from '../database.js'
import { createMemories } from '../memories/index.js'
import { memoryWorkspace } from '../memories/workspace.js'
import { runStage1 } from '../memories/phase1.js'
import { runStage2 } from '../memories/phase2.js'
import { memoryFingerprint, rolloutFiles } from '../memories/algorithms/workspace.js'
import { openWorkspace } from '../store.js'

const files = DESKTOP.files.workMemoryFiles
const threadId = '7daaf45f-5a12-468e-a214-2020d8809920'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-memory-pipeline-')))
  const directory = join(root, 'desktop')
  mkdirSync(directory, { mode: 0o700 })
  const database = openDatabase(directory)
  let transactionCount = 0
  const transaction = callback => { transactionCount++; return database.transaction(callback) }
  t.after(() => {
    database.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const now = new Date().toISOString()
  database.transaction(() => {
    database.db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)')
      .run('memory-project', 'Memory fixture', root, 'memory-device', 'memory-inode')
    database.db.prepare(`INSERT INTO thread(id,projectId,provider,draft,updatedAt,turnId,memoryMode)
      VALUES(?,?,?,?,?,?,'enabled')`).run(threadId, 'memory-project', 'codex', '', now, 'memory-turn')
    database.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt)
      VALUES(?,?,?,'completed','',?,?)`).run('memory-turn', threadId, 'memory-input', now, now)
    database.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
      VALUES(?,?,?,'user','','API_KEY=phase-one-secret use --password cli-only-secret Cookie: session=first-cookie-secret; cf_clearance=second-cookie-secret','completed')`)
      .run('memory-user', threadId, 'memory-turn')
  })
  return { directory, ...database, transaction, get transactionCount() { return transactionCount } }
}

const stage1 = JSON.stringify({
  rollout_summary: 'Confirmed a durable workbench preference.',
  rollout_slug: 'durable-preference',
  raw_memory: 'Keep the verified preference for future work.',
})
const stage2 = JSON.stringify({
  noOp: false,
  memoryMd: '# Confirmed preference\nKeep the verified preference for future work.',
  memorySummaryMd: 'Use the verified workbench preference.',
})

test('background pipeline redacts input, writes memory, injects only into fresh sessions and clears revoked sources', async t => {
  const f = fixture(t)
  const prompts = []
  let pushes = 0, memoryConfigured = true
  const textGeneration = {
    configured: task => task === 'memory' && memoryConfigured,
    async runPrompt(task, prompt) {
      assert.equal(task, 'memory')
      prompts.push(prompt)
      if (prompts.length === 1) {
        assert.doesNotMatch(prompt, /phase-one-secret/)
        assert.doesNotMatch(prompt, /cli-only-secret|first-cookie-secret|second-cookie-secret/)
        assert.match(prompt, /REDACTED_SECRET/)
        return stage1
      }
      return stage2
    },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true, push: () => pushes++ })
  t.after(() => service.close())

  const result = await service.handle({ action: 'runNow' })
  assert.equal(result.phase2.status, 'succeeded')
  assert.equal(result.stage1Count, 1)
  assert.equal(result.selectedCount, 1)
  assert.equal(result.files.hasMemoryMd, true)
  assert.equal(result.files.hasSummaryMd, true)
  assert.equal(prompts.length, 2)
  assert.match(memoryWorkspace(f.directory).readFile(files.summary), /verified workbench preference/)
  assert.deepEqual(service.readForTurn({ threadId, newSession: false, wake: false, text: '继续' }), undefined)
  assert.equal(service.readForTurn({ threadId, newSession: true, wake: false, text: '/compact' }), undefined)
  const injected = service.readForTurn({ threadId, newSession: true, wake: false, text: '继续工作' })
  assert.match(injected.instructions, /verified workbench preference/)
  assert.deepEqual(injected.threadIds, [threadId])
  assert.deepEqual(service.readForTurn.citableIds(threadId), [threadId])
  assert.ok(pushes > 0)
  const transactionCount = f.transactionCount ?? 0
  const successAt = result.phase2.lastSuccessAt
  const pushCount = pushes
  const repeat = await service.handle({ action: 'runNow' })
  assert.equal(repeat.phase2.lastSuccessAt, successAt, 'unchanged inputs must not refresh lastSuccessAt')
  assert.equal(pushes, pushCount, 'unchanged inputs must not push refreshed state')
  if (f.transactionCount !== undefined) assert.equal(f.transactionCount, transactionCount, 'unchanged inputs must not open a transaction')

  assert.deepEqual(service.setThreadMode(threadId, 'enabled'), {})
  memoryConfigured = false
  const changed = service.setThreadMode(threadId, 'disabled')
  assert.equal(typeof changed.afterCommit, 'function')
  changed.afterCommit()
  await service.schedule({ immediate: true })
  assert.equal(service.status().selectedCount, 0)
  assert.equal(service.status().files.hasMemoryMd, false)
  assert.equal(prompts.length, 2)
  assert.equal(service.readForTurn({ threadId, newSession: true, wake: false, text: '继续工作' }), undefined)
  assert.equal(f.db.prepare('SELECT count(*) count FROM memoryStage1').get().count, 0)
})

test('manual Stage1 provider failure stays visible through Phase2 no-op and clears after a successful no-output retry', async t => {
  const f = fixture(t)
  let stage1Calls = 0
  const noEvidence = JSON.stringify({ rollout_summary: '', rollout_slug: '', raw_memory: '' })
  const textGeneration = {
    configured: () => true,
    async runPrompt(_task, prompt) {
      assert.match(prompt, /^Extract durable workbench memory/)
      stage1Calls++
      if (stage1Calls === 1) throw new Error('synthetic provider outage')
      return noEvidence
    },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true })
  t.after(() => service.close())

  const failed = await service.handle({ action: 'runNow' })
  assert.equal(failed.phase2.status, 'succeeded')
  assert.equal(failed.phase1.failedCount, 1)
  assert.match(failed.phase1.sampleError, /synthetic provider outage/)
  assert.equal(failed.stage1Count, 0)
  assert.equal(failed.files.hasMemoryMd, false)

  const backedOff = await service.handle({ action: 'runNow' })
  assert.equal(backedOff.phase2.status, 'succeeded')
  assert.equal(backedOff.phase1.failedCount, 1)
  assert.equal(stage1Calls, 1)

  f.db.prepare('UPDATE memoryStage1 SET retryAfter=? WHERE threadId=?')
    .run(new Date(Date.now() - 1_000).toISOString(), threadId)
  const retried = await service.handle({ action: 'runNow' })
  assert.equal(retried.phase2.status, 'succeeded')
  assert.equal(retried.phase1.failedCount, 0)
  assert.equal(retried.phase1.sampleError, '')
  assert.equal(retried.stage1Count, 1)
  assert.equal(retried.selectedCount, 0)
  assert.equal(retried.files.hasMemoryMd, false)
  assert.equal(stage1Calls, 2)

  const sourceUpdatedAt = f.db.prepare('SELECT updatedAt FROM turn WHERE id=?').get('memory-turn').updatedAt
  f.db.prepare(`UPDATE memoryStage1 SET attemptStatus='failed',attemptSourceTurnId='stale-turn',
    attemptSourceUpdatedAt=?,lastError='stale fenced result' WHERE threadId=?`).run(sourceUpdatedAt, threadId)
  assert.equal(service.status().phase1.failedCount, 0)
  f.db.prepare(`UPDATE memoryStage1 SET attemptSourceTurnId='memory-turn',
    lastError='记忆提炼已中断，等待重新整理。' WHERE threadId=?`).run(threadId)
  assert.equal(service.status().phase1.failedCount, 0)
})

test('a failed Stage1 refresh preserves accepted evidence until a validated retry replaces it', async t => {
  const f = fixture(t)
  const prompts = []
  let stage1Calls = 0, stage2Calls = 0
  const refreshedStage1 = JSON.stringify({
    rollout_summary: 'Confirmed the updated durable preference.',
    rollout_slug: 'updated-preference',
    raw_memory: 'Keep the new verified preference for future work.',
  })
  const refreshedStage2 = JSON.stringify({
    noOp: false,
    memoryMd: '# Updated preference\nKeep the new verified preference for future work.',
    memorySummaryMd: 'Use the newly verified workbench preference.',
  })
  const textGeneration = {
    configured: () => true,
    async runPrompt(_task, prompt) {
      prompts.push(prompt)
      if (prompt.startsWith('Extract durable')) {
        stage1Calls++
        if (stage1Calls === 2) throw new Error('synthetic refresh failure')
        return stage1Calls === 1 ? stage1 : refreshedStage1
      }
      stage2Calls++
      return stage2Calls === 1 ? stage2 : refreshedStage2
    },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true })
  t.after(() => service.close())

  await service.handle({ action: 'runNow' })
  const acceptedBefore = f.db.prepare(`SELECT status,sourceTurnId,sourceUpdatedAt,rolloutSummary,rawMemory
    FROM memoryStage1 WHERE threadId=?`).get(threadId)
  assert.equal(acceptedBefore.status, 'succeeded')
  assert.equal(acceptedBefore.sourceTurnId, 'memory-turn')

  const updatedAt = new Date(Date.now() - 1_000).toISOString()
  f.transaction(() => {
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt)
      VALUES('memory-turn-refresh',?,?,'completed','',?,?)`).run(threadId, 'memory-input-refresh', updatedAt, updatedAt)
    f.db.prepare('UPDATE thread SET turnId=?,updatedAt=? WHERE id=?').run('memory-turn-refresh', updatedAt, threadId)
    f.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
      VALUES('memory-user-refresh',?,?,'user','','A newer turn updates the verified preference.','completed')`)
      .run(threadId, 'memory-turn-refresh')
  })

  const failed = await service.handle({ action: 'runNow' })
  assert.equal(failed.phase2.status, 'succeeded')
  assert.equal(failed.phase1.failedCount, 1)
  assert.match(failed.phase1.sampleError, /synthetic refresh failure/)
  const afterFailure = f.db.prepare(`SELECT status,sourceTurnId,sourceUpdatedAt,rolloutSummary,rawMemory,
    attemptStatus,attemptSourceTurnId,attemptSourceUpdatedAt,retryAfter,lastError
    FROM memoryStage1 WHERE threadId=?`).get(threadId)
  assert.equal(afterFailure.status, 'succeeded')
  assert.equal(afterFailure.sourceTurnId, 'memory-turn')
  assert.equal(afterFailure.sourceUpdatedAt, acceptedBefore.sourceUpdatedAt)
  assert.equal(afterFailure.rolloutSummary, acceptedBefore.rolloutSummary)
  assert.equal(afterFailure.rawMemory, acceptedBefore.rawMemory)
  assert.equal(afterFailure.attemptStatus, 'failed')
  assert.equal(afterFailure.attemptSourceTurnId, 'memory-turn-refresh')
  assert.equal(afterFailure.attemptSourceUpdatedAt, updatedAt)
  assert.ok(afterFailure.retryAfter)
  assert.match(afterFailure.lastError, /synthetic refresh failure/)
  assert.equal(service.status().selectedCount, 1)
  assert.match(memoryWorkspace(f.directory).readFile(files.index), /verified preference/)

  const stillBackedOff = await service.handle({ action: 'runNow' })
  assert.equal(stillBackedOff.phase2.status, 'succeeded')
  assert.equal(stillBackedOff.phase1.failedCount, 1)
  assert.equal(stage1Calls, 2)
  assert.equal(prompts.length, 3)

  const laterAt = new Date().toISOString()
  f.transaction(() => {
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt)
      VALUES('memory-turn-later',?,?,'completed','',?,?)`).run(threadId, 'memory-input-later', laterAt, laterAt)
    f.db.prepare('UPDATE thread SET turnId=?,updatedAt=? WHERE id=?').run('memory-turn-later', laterAt, threadId)
    f.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
      VALUES('memory-user-later',?,?,'user','','A still newer turn is eligible after the stale failure.','completed')`)
      .run(threadId, 'memory-turn-later')
  })
  const retried = await service.handle({ action: 'runNow' })
  assert.equal(retried.phase2.status, 'succeeded')
  assert.equal(retried.phase1.failedCount, 0)
  assert.equal(stage1Calls, 3)
  assert.equal(stage2Calls, 2)
  const replaced = f.db.prepare(`SELECT status,sourceTurnId,rolloutSummary,rawMemory,attemptStatus,
    attemptSourceTurnId,lastError FROM memoryStage1 WHERE threadId=?`).get(threadId)
  assert.equal(replaced.status, 'succeeded')
  assert.equal(replaced.sourceTurnId, 'memory-turn-later')
  assert.match(replaced.rolloutSummary, /updated durable preference/)
  assert.match(replaced.rawMemory, /new verified preference/)
  assert.equal(replaced.attemptStatus, null)
  assert.equal(replaced.attemptSourceTurnId, null)
  assert.equal(replaced.lastError, '')
  assert.match(memoryWorkspace(f.directory).readFile(files.summary), /newly verified workbench preference/)
})

test('reset fences an in-flight extraction and close drains the model callback before SQLite closes', async t => {
  const f = fixture(t)
  let started
  const didStart = new Promise(resolve => { started = resolve })
  let finish
  const modelResult = new Promise(resolve => { finish = resolve })
  const textGeneration = {
    configured: () => true,
    runPrompt: async () => { started(); return modelResult },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true })
  const running = service.handle({ action: 'runNow' })
  await didStart
  const resetting = service.handle({ action: 'reset' })
  finish(stage1)
  await running
  await resetting
  await service.close()
  assert.equal(f.db.prepare('SELECT count(*) count FROM memoryStage1').get().count, 0)
  assert.equal(memoryWorkspace(f.directory).status().hasMemoryMd, false)
  await setImmediate()
})

test('turning off automatic generation fences and releases an in-flight extraction lease', async t => {
  const f = fixture(t)
  let started
  const didStart = new Promise(resolve => { started = resolve })
  let finish
  const modelResult = new Promise(resolve => { finish = resolve })
  const textGeneration = {
    configured: () => true,
    runPrompt: async () => { started(); return modelResult },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true })
  t.after(() => service.close())
  const running = service.handle({ action: 'runNow' })
  await didStart
  const paused = service.handle({ action: 'setSettings', generateMemories: false })
  assert.equal(paused.generateMemories, false)
  finish(stage1)
  await running
  const item = f.db.prepare('SELECT status,attemptStatus,rawMemory FROM memoryStage1 WHERE threadId=?').get(threadId)
  assert.equal(item.status, 'failed')
  assert.equal(item.attemptStatus, 'failed')
  assert.equal(item.rawMemory, '')
  assert.equal(service.status().stage1Count, 0)
})

test('reset cutoff excludes old completed history after edits and extracts only a later round in the same thread', async t => {
  const f = fixture(t)
  const prompts = []
  const textGeneration = {
    configured: () => true,
    async runPrompt(_task, prompt) {
      prompts.push(prompt)
      return prompts.length % 2 ? stage1 : stage2
    },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true })
  t.after(() => service.close())
  await service.handle({ action: 'reset' })
  assert.equal(f.db.prepare("SELECT generation FROM memoryJob WHERE id='phase2'").get().generation, 1)

  f.transaction(() => f.db.prepare("UPDATE thread SET title='renamed after reset',draft='edited only' WHERE id=?").run(threadId))
  await service.handle({ action: 'runNow' })
  assert.equal(prompts.length, 0)

  const now = new Date().toISOString()
  f.transaction(() => {
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt,memoryGeneration)
      VALUES(?,?,?,'completed','',?,?,1)`).run('memory-turn-after-reset', threadId, 'memory-input-after-reset', now, now)
    f.db.prepare('UPDATE thread SET turnId=?,updatedAt=? WHERE id=?').run('memory-turn-after-reset', now, threadId)
    f.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
      VALUES(?,?,?,'user','','Post-reset task: only this new round is available.','completed')`)
      .run('memory-user-after-reset', threadId, 'memory-turn-after-reset')
  })
  const result = await service.handle({ action: 'runNow' })
  assert.equal(result.phase2.status, 'succeeded')
  assert.match(prompts[0], /Post-reset task/)
  assert.doesNotMatch(prompts[0], /phase-one-secret|cli-only-secret|first-cookie-secret|second-cookie-secret/)
})

test('a source removed during async prepare is rechecked before any consolidation prompt is sent', async t => {
  const f = fixture(t)
  const time = new Date().toISOString()
  f.transaction(() => f.db.prepare(`INSERT INTO memoryStage1(threadId,status,sourceTurnId,sourceUpdatedAt,rolloutSlug,
    rolloutSummary,rawMemory,generatedAt) VALUES(?,'succeeded','memory-turn',?,'current-fact','Current fact.','Current fact.',?)`)
    .run(threadId, time, time))
  let prepareStarted
  const didPrepare = new Promise(resolve => { prepareStarted = resolve })
  let finishPrepare
  const preparedResult = new Promise(resolve => { finishPrepare = resolve })
  let epoch = 0, modelCalls = 0, writes = 0
  const controller = new AbortController()
  const workspace = {
    recover() {},
    prepare: async () => { prepareStarted(); return preparedResult },
    readFile: () => '',
    writeConsolidated: () => writes++,
    reset: () => writes++,
  }
  const phase2 = runStage2({ db: f.db, transaction: f.transaction, workspace, enabled: () => true,
    guard: token => token === epoch,
    textGeneration: { runPrompt: async () => { modelCalls++; return stage2 } },
  })
  const running = phase2({ token: 0, signal: controller.signal })
  await didPrepare
  f.transaction(() => {
    f.db.prepare('DELETE FROM memoryStage1 WHERE threadId=?').run(threadId)
    f.db.prepare('DELETE FROM thread WHERE id=?').run(threadId)
  })
  epoch++
  controller.abort()
  finishPrepare({ diff: '+++ rollout.md\n+current evidence', watermark: 'prepared-old-source', commit() {} })
  await running
  assert.equal(modelCalls, 0)
  assert.equal(writes, 0)
  assert.equal(f.db.prepare("SELECT status FROM memoryJob WHERE id='phase2'").get().status, 'idle')
})

test('disabling one source aborts its extraction batch and resets sibling in-flight rows', async t => {
  const f = fixture(t)
  const secondId = '00000000-0000-4000-8000-000000000002'
  const time = new Date().toISOString()
  f.transaction(() => {
    f.db.prepare('INSERT INTO thread(id,projectId,provider,draft,updatedAt,turnId,memoryMode) VALUES(?,?,?,?,?,?,?)')
      .run(secondId, 'memory-project', 'codex', '', time, 'second-turn', 'enabled')
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt)
      VALUES(?,?,?,'completed','',?,?)`).run('second-turn', secondId, 'second-input', time, time)
  })
  let epoch = 0, started = 0, notifyStarted
  const bothStarted = new Promise(resolve => { notifyStarted = resolve })
  const finish = []
  const controller = new AbortController()
  const phase1 = runStage1({ db: f.db, transaction: f.transaction, enabled: () => true,
    guard: token => token === epoch,
    textGeneration: {
      configured: () => true,
      runPrompt: () => new Promise(resolve => {
        finish.push(resolve)
        if (++started === 2) notifyStarted()
      }),
    },
  })
  const running = phase1({ immediate: true, token: 0, signal: controller.signal })
  await bothStarted
  f.transaction(() => {
    f.db.prepare("UPDATE thread SET memoryMode='disabled' WHERE id=?").run(secondId)
    f.db.prepare('DELETE FROM memoryStage1 WHERE threadId=?').run(secondId)
  })
  epoch++
  controller.abort()
  for (const complete of finish) complete(stage1)
  await running
  const remaining = f.db.prepare('SELECT status,attemptStatus FROM memoryStage1 WHERE threadId=?').get(threadId)
  assert.equal(remaining.status, 'failed')
  assert.equal(remaining.attemptStatus, 'failed')
  assert.equal(f.db.prepare('SELECT count(*) count FROM memoryStage1 WHERE threadId=?').get(secondId).count, 0)
})

test('deleted source history stays visible in a fork but never becomes evidence; a later fork turn remains eligible', async t => {
  const f = fixture(t)
  const forkId = '00000000-0000-4000-8000-000000000010'
  const keeperId = '00000000-0000-4000-8000-000000000011'
  const time = new Date().toISOString()
  f.transaction(() => {
    f.db.prepare(`INSERT INTO thread(id,projectId,provider,draft,updatedAt,turnId,memoryMode)
      VALUES(?,?,?,?,?,?,'enabled')`).run(forkId, 'memory-project', 'codex', '', time, 'memory-turn')
    f.db.prepare('INSERT INTO threadFork(threadId,sourceThreadId,rootThreadId,turnId) VALUES(?,?,?,?)')
      .run(forkId, threadId, threadId, 'memory-turn')
    f.db.prepare('INSERT INTO forkHistory(threadId,turnId) VALUES(?,?)').run(forkId, 'memory-turn')
    f.db.prepare("UPDATE thread SET memoryMode='disabled' WHERE id=?").run(threadId)
    f.db.prepare(`INSERT INTO thread(id,projectId,provider,draft,updatedAt,turnId,memoryMode)
      VALUES(?,?,?,?,?,?,'enabled')`).run(keeperId, 'memory-project', 'codex', '', time, 'keeper-turn')
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt)
      VALUES(?,?,?,'completed','',?,?)`).run('keeper-turn', keeperId, 'keeper-input', time, time)
    f.db.prepare(`INSERT INTO memoryStage1(threadId,status,sourceTurnId,sourceUpdatedAt,rolloutSlug,rolloutSummary,
      rawMemory,generatedAt) VALUES(?,'succeeded','keeper-turn',?,'independent','Independent retained evidence.',
      'Keep independent memory.',?)`).run(keeperId, time, time)
    f.db.prepare('DELETE FROM thread WHERE id=?').run(threadId)
  })

  const inherited = f.db.prepare(`SELECT t.threadId,t.memoryEligible,m.threadId messageOwner,m.text FROM turn t
    JOIN message m ON m.turnId=t.id WHERE t.id=?`).get('memory-turn')
  assert.equal(inherited.threadId, forkId)
  assert.equal(inherited.messageOwner, forkId)
  assert.equal(inherited.memoryEligible, 0)
  assert.match(inherited.text, /phase-one-secret/)
  assert.equal(f.db.prepare('SELECT rawMemory FROM memoryStage1 WHERE threadId=?').get(keeperId).rawMemory,
    'Keep independent memory.')

  const prompts = []
  const forkStage1 = JSON.stringify({
    rollout_summary: 'New fork-owned evidence only.',
    rollout_slug: 'fork-new-evidence',
    raw_memory: 'Retain only the new fork-owned evidence.',
  })
  const textGeneration = {
    configured: () => true,
    async runPrompt(_task, prompt) {
      prompts.push(prompt)
      return prompts.length === 1 ? forkStage1 : stage2
    },
  }
  const phase1 = runStage1({ db: f.db, transaction: f.transaction, textGeneration,
    enabled: () => true, guard: () => true })
  assert.equal(await phase1({ immediate: true, manual: true, token: 0 }), 0)
  assert.equal(prompts.length, 0)

  const laterAt = new Date(Date.now() - 20).toISOString()
  f.transaction(() => {
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt)
      VALUES(?,?,?,'completed','',?,?)`).run('fork-own-turn', forkId, 'fork-own-input', laterAt, laterAt)
    f.db.prepare('UPDATE thread SET turnId=?,updatedAt=? WHERE id=?').run('fork-own-turn', laterAt, forkId)
    f.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
      VALUES('fork-own-message',?,?,'user','','New fork-owned evidence.', 'completed')`).run(forkId, 'fork-own-turn')
  })
  assert.equal(await phase1({ immediate: true, manual: true, token: 0 }), 1)
  assert.match(prompts[0], /New fork-owned evidence/)
  assert.doesNotMatch(prompts[0], /phase-one-secret/)

  const workspace = {
    async prepare(records) {
      assert.deepEqual(records.map(row => row.threadId).sort(), [keeperId, forkId].sort())
      const entries = rolloutFiles(records, files, DESKTOP.work.memories)
      const diff = Object.entries(entries).map(([path, body]) => '+++ ' + path + '\n' +
        body.split('\n').map(line => line ? '+' + line : '+').join('\n')).join('\n')
      const watermark = memoryFingerprint(entries)
      return { diff, watermark, requiresFreshMemory: true, publishedThreadIds: [], fullDiff: () => diff,
        publish() {}, commit() {} }
    },
    watermark(records) { return memoryFingerprint(rolloutFiles(records, files, DESKTOP.work.memories)) },
    isPublished: () => false,
    readFile: () => '',
  }
  const phase2 = runStage2({ db: f.db, transaction: f.transaction, workspace, textGeneration,
    enabled: () => true, guard: () => true })
  assert.equal(await phase2({ manual: true, token: 0 }), true)
  assert.match(prompts[1], /Independent retained evidence/)
  assert.match(prompts[1], /New fork-owned evidence/)
  assert.doesNotMatch(prompts[1], /phase-one-secret/)
})

test('phase2 runs incremental updates when existing rollout lines change and fresh rebuilds only when a source is removed', async t => {
  const f = fixture(t)
  const prompts = []
  let stage1Calls = 0
  const textGeneration = {
    configured: () => true,
    async runPrompt(_task, prompt) {
      prompts.push(prompt)
      if (prompt.startsWith('Extract durable')) {
        stage1Calls++
        return stage1Calls === 1 ? stage1 : JSON.stringify({
          rollout_summary: 'Updated durable preference.',
          rollout_slug: 'durable-preference',
          raw_memory: 'Updated verified preference.',
        })
      }
      return JSON.stringify({
        noOp: false,
        memoryMd: '# Updated\nINCREMENTAL_OK',
        memorySummaryMd: 'INCREMENTAL_SUMMARY',
      })
    },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true })
  t.after(() => service.close())

  assert.equal((await service.handle({ action: 'runNow' })).phase2.status, 'succeeded')
  const updatedAt = new Date().toISOString()
  f.transaction(() => {
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt)
      VALUES('turn-inc',?,?,'completed','',?,?)`).run(threadId, 'input-inc', updatedAt, updatedAt)
    f.db.prepare('UPDATE thread SET turnId=?,updatedAt=? WHERE id=?').run('turn-inc', updatedAt, threadId)
    f.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
      VALUES('msg-inc',?,?,'user','','Update existing preference.','completed')`).run(threadId, 'turn-inc')
  })
  assert.equal((await service.handle({ action: 'runNow' })).phase2.status, 'succeeded')
  const incrementalPayload = JSON.parse(prompts.at(-1).split('\n').at(-1))
  assert.match(incrementalPayload.memoryMd, /INCREMENTAL_OK/, 'modified rollout must stay incremental')
  assert.match(incrementalPayload.diff, /^-/m, 'incremental diff contains replaced lines')

  // Removing a published thread must trigger a fresh rebuild with empty prior docs.
  const threadB = '00000000-0000-4000-8000-000000000099'
  f.transaction(() => {
    f.db.prepare(`INSERT INTO thread(id,projectId,provider,draft,updatedAt,turnId,memoryMode)
      VALUES(?,'memory-project','codex','',?,?,'enabled')`).run(threadB, updatedAt, 'turn-b')
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt)
      VALUES('turn-b',?,?,'completed','',?,?)`).run(threadB, 'input-b', updatedAt, updatedAt)
    f.db.prepare(`INSERT INTO memoryStage1(threadId,status,sourceTurnId,sourceUpdatedAt,rolloutSlug,rolloutSummary,rawMemory,generatedAt)
      VALUES(?,'succeeded','turn-b',?,'extra-b','Extra fact B.','Extra raw B.',?)`).run(threadB, updatedAt, updatedAt)
  })
  assert.equal((await service.handle({ action: 'runNow' })).phase2.status, 'succeeded')
  f.transaction(() => f.db.prepare("UPDATE thread SET memoryMode='disabled' WHERE id=?").run(threadB))
  assert.equal((await service.handle({ action: 'runNow' })).phase2.status, 'succeeded')
  const freshPayload = JSON.parse(prompts.at(-1).split('\n').at(-1))
  assert.equal(freshPayload.memoryMd, '', 'removed source thread must force a fresh consolidation')
  assert.equal(freshPayload.memorySummaryMd, '')
})

test('corrupt baseline self-heals on runNow, selectedCount drops to 0 when invalid, and unsafe memory dir refuses reset', async t => {
  const f = fixture(t)
  const textGeneration = {
    configured: () => true,
    async runPrompt(_task, prompt) { return prompt.startsWith('Extract durable') ? stage1 : stage2 },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true })
  t.after(() => service.close())
  const first = await service.handle({ action: 'runNow' })
  assert.equal(first.selectedCount, 1)
  assert.equal(first.files.hasMemoryMd, true)

  const baselinePath = join(f.directory, DESKTOP.files.workDirectory, DESKTOP.files.workMemories, files.baseline)
  writeFileSync(baselinePath, '{corrupted', { mode: 0o600 })
  const invalid = service.handle({ action: 'status' })
  assert.equal(invalid.files.hasMemoryMd, false)
  assert.equal(invalid.selectedCount, 0, 'selectedCount must match the invalidated publication')
  assert.throws(() => service.handle({ action: 'readFile', path: files.index }))

  const rebuilt = await service.handle({ action: 'runNow' })
  assert.equal(rebuilt.phase2.status, 'succeeded')
  assert.equal(rebuilt.selectedCount, 1)
  assert.equal(rebuilt.files.hasMemoryMd, true)
  assert.match(service.handle({ action: 'readFile', path: files.index }).text, /Confirmed preference/)

  if (process.platform !== 'win32') {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-memory-unsafe-')))
    const desktopDir = join(root, 'desktop')
    const outside = join(root, 'outside')
    mkdirSync(desktopDir, { mode: 0o700 })
    mkdirSync(join(desktopDir, DESKTOP.files.workDirectory), { mode: 0o700 })
    mkdirSync(outside, { mode: 0o700 })
    writeFileSync(join(outside, 'MEMORY.md'), 'leave untouched', { mode: 0o600 })
    const db = openDatabase(desktopDir)
    t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })
    symlinkSync(outside, join(desktopDir, DESKTOP.files.workDirectory, DESKTOP.files.workMemories))
    const unsafe = createMemories({ ...db, directory: desktopDir, textGeneration, enabled: () => true })
    t.after(() => unsafe.close())
    assert.equal(unsafe.status().phase2.status, 'failed')
    assert.throws(() => unsafe.handle({ action: 'reset' }), /未通过安全检查/)
    assert.equal(readFileSync(join(outside, 'MEMORY.md'), 'utf8'), 'leave untouched')
  }
})

test('reset commits database generation and clears citations before deleting disk artifacts', async t => {
  const f = fixture(t)
  const textGeneration = {
    configured: () => true,
    async runPrompt(_task, prompt) { return prompt.startsWith('Extract durable') ? stage1 : stage2 },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true })
  t.after(() => service.close())
  await service.handle({ action: 'runNow' })
  f.db.prepare('UPDATE message SET memoryCitations=? WHERE id=?').run(
    JSON.stringify({ entries: [{ path: files.index, startLine: 1, endLine: 1, note: 'old' }], threadIds: [threadId] }),
    'memory-user',
  )
  const reset = service.handle({ action: 'reset' })
  assert.equal(reset.phase2.status, 'idle')
  assert.equal(reset.stage1Count, 0)
  assert.equal(f.db.prepare("SELECT generation FROM memoryJob WHERE id='phase2'").get().generation, 1)
  assert.equal(f.db.prepare('SELECT memoryCitations FROM message WHERE id=?').get('memory-user').memoryCitations, null)
  assert.equal(existsSync(join(f.directory, DESKTOP.files.workDirectory, DESKTOP.files.workMemories, files.baseline)), false)
  assert.equal(existsSync(join(f.directory, DESKTOP.files.workDirectory, DESKTOP.files.workMemories, files.index)), false)
})

test('openWorkspace stores split reply citations, strips control blocks unconditionally, and injects after initial slash command', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-memory-timeline-')))
  const directory = join(root, 'desktop'), project = join(root, 'repo')
  mkdirSync(directory)
  mkdirSync(project)
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))

  const otherId = '00000000-0000-4000-8000-000000000001'
  const prompts = []
  let helperReply = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'memory-model' }] })
    const body = JSON.parse(options.body)
    prompts.push(body.messages[0].content)
    const value = [stage1, stage2][helperReply++]
    return Response.json({ choices: [{ message: { content: value } }] })
  })

  const answers = []
  const calls = []
  const runner = {
    configure() {},
    inspect: id => ({ available: true, enabled: true, model: 'work-model', modelsStatus: 'ready', models: [{ id: 'work-model' }] }),
    status: id => ({ id, available: true, enabled: true, modelsStatus: 'ready' }),
    notices: () => false,
    run(options) {
      calls.push(options)
      options.onEvent({ type: 'session', sessionId: 'session-' + options.threadId, model: options.model || 'work-model' })
      const answer = answers.shift()
      if (answer?.citation) {
        const boundary = answer.text.indexOf('</citation_entries>') + '</citation_entries>'.length
        options.onEvent({ type: 'delta', id: 'answer', phase: 'final_answer', text: answer.text.slice(0, boundary) })
        options.onEvent({ type: 'delta', id: 'commentary', phase: 'commentary', text: '过程消息保留。' })
        options.onEvent({ type: 'delta', id: 'answer', text: answer.text.slice(boundary) })
      } else options.onEvent({ type: 'delta', id: 'answer', phase: 'final_answer', text: answer?.text ?? '已完成。' })
      return Promise.resolve({ status: 'completed' })
    },
  }
  let workspace = openWorkspace({ directory, protectedRoots: [], runner, memoriesEnabled: () => true })
  let closed = false
  t.after(async () => { if (!closed) await workspace.close() })
  const request = async (type, values = {}) => {
    const result = await workspace.handle({ requestId: randomUUID(), type, ...values })
    assert.equal(result.ok, true, type + ': ' + result.error)
    return result
  }
  const waitForTurn = async threadId => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const thread = (await request('snapshot')).state.threads.find(row => row.id === threadId)
      if (thread?.status === 'completed') return thread
      await delay(5)
    }
    assert.fail('等待工作轮次完成超时')
  }
  let projectId
  const createThread = async () => (await request('createThread', { projectId, provider: 'codex' })).threadId
  const send = async (threadId, text) => {
    await request('saveDraft', { threadId, draft: text })
    await request('startTurn', { threadId, draft: text, inputId: randomUUID() })
    return waitForTurn(threadId)
  }

  const projectResult = await request('openProject', { path: project })
  projectId = projectResult.projectId
  // The helper is an existing text generator; its response remains text only.
  const connected = await request('providerSettings', { input: {
    action: 'textGenerators', op: 'connect', kind: 'openai', name: 'Memory helper', key: 'test-key',
  } })
  const helperId = connected.data.connected
  await request('providerSettings', { input: { action: 'textGenerators', op: 'select', name: 'memory', provider: helperId, model: 'memory-model' } })

  // Fix the fixture project ID before creating the source thread.
  const sourceThread = (await request('createThread', { projectId, provider: 'codex' })).threadId
  answers.push({ text: '已记录这条工作记录。' })
  await send(sourceThread, '完成一项可验证的任务。')
  const generated = await request('memories', { input: { action: 'runNow' } })
  assert.equal(generated.data.phase2.status, 'succeeded')
  assert.equal(prompts.length, 2)
  const diagnosticsText = readFileSync(join(directory, DESKTOP.files.workDirectory, DESKTOP.files.workMemoryDiagnostics), 'utf8')
  assert.doesNotMatch(diagnosticsText, /test-key|完成一项可验证的任务|verified workbench preference/)
  const diagnostics = diagnosticsText.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(diagnostics.map(({ event, stage, outcome }) => [event, stage, outcome]), [
    ['generation', 'phase1', 'succeeded'], ['generation', 'phase2', 'succeeded'], ['consolidation', 'phase2', 'succeeded'],
  ])

  const consumerThread = await createThread()
  const citation = '依据已确认的偏好继续工作。\n\n<fish-mem-citation>\n<citation_entries>\n' +
    'MEMORY.md:1-2|note=[支持后续工作]\n</citation_entries>\n<thread_ids>\n' + sourceThread + '\n' + otherId +
    '\n</thread_ids>\n</fish-mem-citation>'
  answers.push({ text: citation, citation: true })
  const consumer = await send(consumerThread, '开始一项新工作。')
  assert.match(calls.at(-1).memoryInstructions, /verified workbench preference/)
  const assistant = consumer.messages.filter(row => row.role === 'assistant')
  assert.deepEqual(assistant.map(row => row.text), ['依据已确认的偏好继续工作。', '过程消息保留。'])
  const final = assistant.find(row => row.memoryCitations)
  assert.deepEqual(final.memoryCitations, {
    entries: [{ path: 'MEMORY.md', startLine: 1, endLine: 2, note: '支持后续工作' }],
    threadIds: [sourceThread],
  })
  assert.equal(JSON.stringify(assistant).includes('fish-mem-citation'), false)

  // Invalid / empty citation blocks and mid-turn disabled mode must still strip the raw tag.
  const slashThread = await createThread()
  answers.push({ text: '帮助信息。' })
  await send(slashThread, '/help')
  assert.equal(calls.at(-1).memoryInstructions, undefined)
  answers.push({ text: '首条普通回复。\n\n<fish-mem-citation>\n<citation_entries>\n</citation_entries>\n<thread_ids>\n</thread_ids>\n</fish-mem-citation>' })
  const afterSlash = await send(slashThread, '开始普通对话。')
  assert.match(calls.at(-1).memoryInstructions, /verified workbench preference/)
  assert.equal(calls.at(-1).injectMemory, true)
  const afterSlashAssistant = afterSlash.messages.filter(row => row.role === 'assistant')
  assert.deepEqual(afterSlashAssistant.map(row => row.text), ['帮助信息。', '首条普通回复。'])
  assert.equal(afterSlashAssistant.at(-1).memoryCitations, undefined)
  answers.push({ text: '第三轮普通回复。' })
  await send(slashThread, '继续对话。')
  assert.equal(calls.at(-1).memoryInstructions, undefined)

  await request('memories', { input: { action: 'setSettings', useMemories: false } })
  answers.push({ text: '关闭记忆后的回复。\n\n<fish-mem-citation>\n<citation_entries>\nMEMORY.md:1-1|note=[should strip]\n</citation_entries>\n<thread_ids>\n' + sourceThread + '\n</thread_ids>\n</fish-mem-citation>' })
  const disabledTurn = await send(slashThread, '记忆已关闭。')
  const disabledAssistant = disabledTurn.messages.filter(row => row.role === 'assistant').at(-1)
  assert.equal(disabledAssistant.text, '关闭记忆后的回复。')
  assert.equal(disabledAssistant.memoryCitations, undefined)
  assert.equal(existsSync(join(directory, DESKTOP.files.workDirectory, DESKTOP.files.workMemories, files.baseline)), true)

  await workspace.close()
  closed = true
  const persisted = openDatabase(directory)
  try {
    assert.equal(persisted.db.prepare('SELECT usageCount FROM memoryStage1 WHERE threadId=?').get(sourceThread).usageCount, 1)
    assert.equal(persisted.db.prepare('SELECT count(*) count FROM memoryStage1 WHERE threadId=?').get(otherId).count, 0)
  } finally { persisted.close() }
})

test('auto triggers stay quiet on settings/mode/small turn, fire on incremental threshold, and deletion prunes only source references', async t => {
  const f = fixture(t)
  const prompts = []
  const textGeneration = {
    configured: () => true,
    async runPrompt(_task, prompt) {
      prompts.push(prompt)
      return prompt.startsWith('Extract durable') ? stage1 : stage2
    },
  }
  const service = createMemories({ ...f, textGeneration, enabled: () => true })
  t.after(() => service.close())

  // Turning off & on generateMemories, changing thread mode, and a small fresh turn do not run the model.
  service.handle({ action: 'setSettings', generateMemories: false })
  service.handle({ action: 'setSettings', generateMemories: true })
  assert.equal(await service.noteActivity(), false)
  assert.equal(prompts.length, 0)

  const disabled = service.setThreadMode(threadId, 'disabled')
  disabled.afterCommit?.()
  const enabled = service.setThreadMode(threadId, 'enabled')
  enabled.afterCommit?.()
  assert.equal(prompts.length, 0)

  // Manual runNow extracts & publishes consolidated memory.
  const published = await service.handle({ action: 'runNow' })
  assert.equal(published.phase2.status, 'succeeded')
  assert.equal(published.files.hasMemoryMd, true)
  assert.equal(prompts.length, 2)

  // Record a citation referencing both MEMORY.md and the source thread's rollout file.
  const prefix = threadId.replaceAll('-', '').slice(0, DESKTOP.work.memories.rolloutIdChars)
  const rolloutRef = `${files.rollouts}/2026-12-23-${prefix}-durable-preference.md`
  const otherThread = '00000000-0000-4000-8000-000000000077'
  const now = new Date().toISOString()
  f.transaction(() => {
    f.db.prepare(`INSERT INTO thread(id,projectId,provider,draft,updatedAt,turnId,memoryMode)
      VALUES(?,'memory-project','codex','',?,?,'enabled')`).run(otherThread, now, 'other-turn')
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt,memoryEligible)
      VALUES('other-turn',?,?,'completed','',?,?,0)`).run(otherThread, 'other-input', now, now)
    f.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status,memoryCitations)
      VALUES('other-msg',?,?,'assistant','','Cited reply.','completed',?)`).run(
      otherThread, 'other-turn',
      JSON.stringify({
        entries: [
          { path: files.index, startLine: 1, endLine: 2, note: 'keep doc ref' },
          { path: rolloutRef, startLine: 1, endLine: 2, note: 'drop source ref' },
        ],
        threadIds: [threadId],
      }),
    )
    // Delete the source thread (CASCADE removes memoryStage1 row).
    f.db.prepare('DELETE FROM thread WHERE id=?').run(threadId)
  })

  // Pruning source references preserves MEMORY.md & memory_summary.md with zero LLM calls.
  service.pruneSources([threadId])
  assert.equal(prompts.length, 2, 'deleting a thread must not trigger an LLM consolidation call')
  assert.equal(service.status().selectedCount, 0)
  assert.equal(service.status().files.hasMemoryMd, true)
  assert.match(service.handle({ action: 'readFile', path: files.index }).text, /verified preference/)
  const injectedAfterDelete = service.readForTurn({ threadId: otherThread, newSession: true, wake: false, text: '继续工作' })
  assert.match(injectedAfterDelete.instructions, /verified workbench preference/)
  const prunedCitations = JSON.parse(f.db.prepare("SELECT memoryCitations FROM message WHERE id='other-msg'").get().memoryCitations)
  assert.deepEqual(prunedCitations, {
    entries: [{ path: files.index, startLine: 1, endLine: 2, note: 'keep doc ref' }],
    threadIds: [],
  })

  // A subsequent runNow with no eligible threads keeps preserved memory intact.
  await service.handle({ action: 'runNow' })
  assert.equal(prompts.length, 2)
  assert.equal(service.status().files.hasMemoryMd, true)

  // A small eligible turn stays below the incremental threshold.
  f.transaction(() => {
    f.db.prepare(`INSERT INTO turn(id,threadId,inputId,status,error,updatedAt,startedAt,memoryEligible)
      VALUES('small-turn',?,?,'completed','',?,?,1)`).run(otherThread, 'small-input', now, now)
    f.db.prepare('UPDATE thread SET turnId=?,updatedAt=? WHERE id=?').run('small-turn', now, otherThread)
    f.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
      VALUES('small-msg',?,?,'user','short','short turn','completed')`).run(otherThread, 'small-turn')
  })
  assert.equal(await service.noteActivity(), false)
  assert.equal(prompts.length, 2)

  // Crossing the incremental char threshold triggers automatic consolidation on noteActivity().
  f.transaction(() => {
    f.db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
      VALUES('big-msg',?,?,'user','',?,'completed')`)
      .run(otherThread, 'small-turn', 'A'.repeat(DESKTOP.work.memories.incrementalCharThreshold))
  })
  assert.equal(await service.noteActivity(), true)
  assert.equal(prompts.length, 4)
})
