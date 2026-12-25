import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openDatabase } from '../../database.js'
import { createTaskStore } from '../store.js'
import { formatTaskComment } from '../../../../../core/modules/work-tasks/algorithms/comment-signature.js'

const pause = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(predicate, message) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) { if (predicate()) return; await pause() }
  assert.fail(message)
}
function addProject(db, path, id) {
  const stat = statSync(path, { bigint: true })
  db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)').run(id, 'task state regression', path, String(stat.dev), String(stat.ino))
  return id
}

const directory = mkdtempSync(join(tmpdir(), 'chonkyfish-task-state-'))
const projectPath = mkdtempSync(join(tmpdir(), 'chonkyfish-task-state-project-'))
const { db, transaction, close } = openDatabase(directory)
const projectId = addProject(db, projectPath, randomUUID())
let changes = []
const dispatches = []
const cancellations = []
function addThread(id) {
  db.prepare('INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES(?,?,?,?,?)').run(id, projectId, 'codex', '', new Date().toISOString())
}
const adapter = {
  id: 'github', capabilities: { pullRequest: true, closeTask: true },
  async testConnection() { return { authenticatedUser: 'owner', defaultBranch: 'main' } },
  async detectFromProject() { return { remoteHost: 'github.com', remoteRef: 'acme/docs' } },
  async listChanges() { return { changes, cursor: Math.max(0, ...changes.map(change => change.task.remoteUpdatedAt)), authenticatedUser: 'owner', complete: true } },
  async createTask() { const number = String(Math.floor(Math.random() * 1000000)); return { externalId: `created-${number}`, number, url: `https://github.com/acme/docs/issues/${number}`, createdAt: Date.now() } },
  async postComment() { return { externalCommentId: `agent-${randomUUID()}`, createdAt: Date.now() } },
  async closeTask() {}, async findPullRequest() { return null }, async createPullRequest() { throw new Error('not used') },
}
const service = createTaskStore({
  db, transaction, adapters: [adapter], enabled: () => true, projectPath: () => projectPath,
  workspaces: { detailsContext: () => ({ cwd: projectPath }) },
  dispatchTask: async ({ task, reason }) => {
    const threadId = `thread-${dispatches.length + 1}`
    const turnId = `turn-${dispatches.length + 1}`
    addThread(threadId)
    db.prepare("UPDATE workTask SET threadId=?,activeTurnId=?,status='running' WHERE id=?").run(threadId, turnId, task.id)
    dispatches.push({ id: task.id, reason, threadId, turnId })
    return { threadId, turnId, branch: '', waitForSettlement: true }
  },
  cancelTask: (threadId, turnId) => cancellations.push({ threadId, turnId }),
})
const remote = (externalId, number, remoteState = 'open', remoteUpdatedAt = 1, comments = []) => ({
  task: { externalId, number: String(number), url: `https://github.com/acme/docs/issues/${number}`, title: `Task ${number}`, body: 'Fixture', remoteState, remoteUpdatedAt },
  comments,
})
const configure = remoteRef => service.handle({ action: 'configure', projectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef, assignee: 'owner', defaultBranch: 'main', autoDispatch: false } })
const insertComment = (taskId, id, author, role, body = id) => db.prepare(`INSERT INTO workTaskComment(id,taskId,externalCommentId,author,role,body,syncState,createdAt)
  VALUES(?,?,?,?,?,?,'synced',?)`).run(id, taskId, id, author, role, body, Date.now())

try {
  await configure('acme/docs')
  changes = [remote('closed-inbox', 10)]
  await service.handle({ action: 'sync', projectId }) // establishes a baseline
  let task = (await service.handle({ action: 'list', projectId })).tasks[0]
  assert.equal(task.status, 'inbox')
  changes = [remote('same-id', 11)]
  await service.handle({ action: 'sync', projectId })
  const original = (await service.handle({ action: 'list', projectId })).tasks.find(item => item.externalId === 'same-id')
  assert(original)
  await configure('acme/other-docs')
  changes = [remote('same-id', 11, 'open', 3)]
  await service.handle({ action: 'sync', projectId })
  const mirrors = (await service.handle({ action: 'list', projectId })).tasks.filter(item => item.externalId === 'same-id')
  assert.equal(mirrors.length, 1, 'a new repository binding cannot overwrite a task from the old binding')
  assert.equal(mirrors[0].id, original.id)
  assert.equal(db.prepare('SELECT remoteRef FROM workTask WHERE id=?').get(original.id).remoteRef, 'acme/docs')

  await configure('acme/docs')
  changes = [remote('comment-resume', 12)]
  await service.handle({ action: 'sync', projectId })
  const resumable = (await service.handle({ action: 'list', projectId })).tasks.find(item => item.externalId === 'comment-resume')
  assert(resumable)
  db.prepare("UPDATE workTask SET status='needs_human',activeTurnId='',lastHandledCommentId='cursor-old' WHERE id=?").run(resumable.id)
  insertComment(resumable.id, 'cursor-old', 'owner', 'human', 'Already handled')
  const older = { externalCommentId: 'cursor-old', author: 'owner', body: 'Already handled', createdAt: 31 }
  changes = [remote('comment-resume', 12, 'open', 4, [older])]
  await service.handle({ action: 'sync', projectId })
  assert.equal(dispatches.filter(item => item.id === resumable.id).length, 0, 'a comment at the persisted cursor does not resume a settled task')

  const signedAgent = formatTaskComment({ role: 'agent', taskId: resumable.id, commentId: 'agent-signed', body: 'Agent result' })
  changes = [remote('comment-resume', 12, 'open', 5, [
    older,
    { externalCommentId: 'other-author', author: 'someone-else', body: 'Not an instruction', createdAt: 31 },
    { externalCommentId: 'signed-agent', author: 'owner', body: signedAgent, createdAt: 31 },
    { externalCommentId: 'owner-new', author: 'owner', body: 'Please continue with the requested revision.', createdAt: 31 },
  ])]
  await service.handle({ action: 'sync', projectId })
  await until(() => dispatches.filter(item => item.id === resumable.id).length === 1, 'new authenticated human comment did not resume settled task')
  assert.equal(dispatches.filter(item => item.id === resumable.id).length, 1, 'only the new authenticated human comment resumes once')
  assert.equal(dispatches.find(item => item.id === resumable.id).reason, 'comment')
  await service.onTurnSettled({ threadId: dispatches.at(-1).threadId, turnId: dispatches.at(-1).turnId, status: 'completed' })
  changes = [remote('closed-inbox', 10, 'closed', 2)]
  await service.handle({ action: 'sync', projectId })
  task = (await service.handle({ action: 'list', projectId })).tasks.find(item => item.externalId === 'closed-inbox')
  assert.equal(task.status, 'done', 'remote closure moves an existing inbox mirror to done')

  service.shutdown()
  const queuePath = mkdtempSync(join(tmpdir(), 'chonkyfish-task-queue-project-'))
  const queueProjectId = addProject(db, queuePath, randomUUID())
  const queueDispatches = [], queueCancellations = []
  const queueService = createTaskStore({
    db, transaction, adapters: [adapter], enabled: () => true, projectPath: () => queuePath,
    workspaces: { detailsContext: () => ({ cwd: queuePath }) },
    dispatchTask: async ({ task }) => {
      const index = queueDispatches.length + 1, threadId = `queue-thread-${index}`, turnId = `queue-turn-${index}`
      db.prepare('INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES(?,?,?,?,?)').run(threadId, queueProjectId, 'codex', '', new Date().toISOString())
      db.prepare("UPDATE workTask SET threadId=?,activeTurnId=?,status='running' WHERE id=?").run(threadId, turnId, task.id)
      queueDispatches.push({ id: task.id, threadId, turnId })
      return { threadId, turnId, branch: '', waitForSettlement: true }
    },
    cancelTask: (threadId, turnId) => queueCancellations.push({ threadId, turnId }),
  })
  try {
    await queueService.handle({ action: 'configure', projectId: queueProjectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/queue', assignee: 'owner', defaultBranch: 'main' } })
    changes = [remote('pending-after-restart', 90)]
    await queueService.handle({ action: 'sync', projectId: queueProjectId })
    const pendingAfterRestart = (await queueService.handle({ action: 'list', projectId: queueProjectId })).tasks.find(item => item.externalId === 'pending-after-restart')
    db.prepare("UPDATE workTask SET status='needs_human',lastHandledCommentId='restart-cursor' WHERE id=?").run(pendingAfterRestart.id)
    insertComment(pendingAfterRestart.id, 'restart-cursor', 'owner', 'human', 'Already consumed')
    insertComment(pendingAfterRestart.id, 'restart-later-page', 'owner', 'human', 'Fetched on a later comment page')
    const firstQueued = (await queueService.handle({ action: 'create', projectId: queueProjectId, title: 'Waiter one', body: '' })).task
    const nextQueued = (await queueService.handle({ action: 'create', projectId: queueProjectId, title: 'Waiter two', body: '' })).task
    await queueService.handle({ action: 'dispatch', projectId: queueProjectId, taskId: firstQueued.id })
    await until(() => queueDispatches.some(item => item.id === firstQueued.id), 'first queued turn did not start')
    await queueService.handle({ action: 'dispatch', projectId: queueProjectId, taskId: nextQueued.id })
    await queueService.handle({ action: 'cancel', projectId: queueProjectId, taskId: firstQueued.id })
    assert.deepEqual(queueCancellations.at(-1), { threadId: queueDispatches.at(-1).threadId, turnId: queueDispatches.at(-1).turnId }, 'cancel requests stop for the exact active turn')
    await queueService.onTurnSettled({ threadId: queueDispatches.at(-1).threadId, turnId: queueDispatches.at(-1).turnId, status: 'cancelled' })
    await until(() => queueDispatches.some(item => item.id === nextQueued.id), 'settling a stopped waiter did not release the next queued task')
    queueService.shutdown()
    db.prepare("UPDATE workTask SET status='running',activeTurnId='orphaned-turn' WHERE id=?").run(nextQueued.id)
    const restartedDispatches = []
    const restarted = createTaskStore({
      db, transaction, adapters: [adapter], enabled: () => true, projectPath: () => queuePath, workspaces: { detailsContext: () => ({ cwd: queuePath }) },
      dispatchTask: async ({ task }) => {
        const threadId = `restart-thread-${task.id}`, turnId = `restart-turn-${task.id}`
        db.prepare('INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES(?,?,?,?,?)').run(threadId, queueProjectId, 'codex', '', new Date().toISOString())
        db.prepare("UPDATE workTask SET threadId=?,activeTurnId=?,status='running' WHERE id=?").run(threadId, turnId, task.id)
        restartedDispatches.push(task.id)
        return { threadId, turnId, waitForSettlement: true }
      },
    })
    changes = []
    await restarted.handle({ action: 'sync', projectId: queueProjectId })
    await until(() => restartedDispatches.includes(pendingAfterRestart.id), 'persisted unconsumed comment did not resume after store restart')
    const recovered = db.prepare('SELECT status,activeTurnId FROM workTask WHERE id=?').get(nextQueued.id)
    assert.deepEqual({ ...recovered }, { status: 'failed', activeTurnId: '' }, 'restart clears a stale active turn and marks its running task failed')
    assert.equal(restartedDispatches.filter(id => id === pendingAfterRestart.id).length, 1, 'restart resumes a persisted later-page comment exactly once')
    restarted.shutdown()
  } finally {
    queueService.shutdown()
    rmSync(queuePath, { recursive: true, force: true })
  }

  const boundaryPath = mkdtempSync(join(tmpdir(), 'chonkyfish-task-queue-boundary-'))
  const boundaryProjectId = addProject(db, boundaryPath, randomUUID())
  const boundaryRuns = [], boundaryStops = []
  const boundaryService = createTaskStore({
    db, transaction, adapters: [adapter], enabled: () => true, projectPath: () => boundaryPath,
    workspaces: { detailsContext: () => ({ cwd: boundaryPath }) },
    dispatchTask: async ({ task }) => {
      const index = boundaryRuns.length + 1, threadId = `boundary-thread-${index}`, turnId = `boundary-turn-${index}`
      db.prepare('INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES(?,?,?,?,?)').run(threadId, boundaryProjectId, 'codex', '', new Date().toISOString())
      db.prepare("UPDATE workTask SET threadId=?,activeTurnId=?,status='running' WHERE id=?").run(threadId, turnId, task.id)
      boundaryRuns.push({ id: task.id, threadId, turnId })
      return { threadId, turnId, waitForSettlement: true }
    },
    cancelTask: async (threadId, turnId) => boundaryStops.push({ threadId, turnId }),
  })
  try {
    await boundaryService.handle({ action: 'configure', projectId: boundaryProjectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/boundary', assignee: 'owner', defaultBranch: 'main' } })
    const activeBeforeRebind = (await boundaryService.handle({ action: 'create', projectId: boundaryProjectId, title: 'Active before rebind', body: '' })).task
    const queuedToClose = (await boundaryService.handle({ action: 'create', projectId: boundaryProjectId, title: 'Queued and closed', body: '' })).task
    await boundaryService.handle({ action: 'dispatch', projectId: boundaryProjectId, taskId: activeBeforeRebind.id })
    await until(() => boundaryRuns.some(run => run.id === activeBeforeRebind.id), 'active pre-rebind task did not start')
    await boundaryService.handle({ action: 'dispatch', projectId: boundaryProjectId, taskId: queuedToClose.id })
    db.prepare("UPDATE workTask SET remoteState='closed' WHERE id=?").run(queuedToClose.id)
    await boundaryService.handle({ action: 'cancel', projectId: boundaryProjectId, taskId: activeBeforeRebind.id })
    assert.deepEqual(boundaryStops.at(-1), { threadId: boundaryRuns.at(-1).threadId, turnId: boundaryRuns.at(-1).turnId },
      'cancel requests stop for the exact active turn')
    await boundaryService.onTurnSettled({ threadId: boundaryRuns.at(-1).threadId, turnId: boundaryRuns.at(-1).turnId, status: 'cancelled' })
    await pause()
    assert.equal(boundaryRuns.some(run => run.id === queuedToClose.id), false, 'closed queued task is skipped before dispatcher invocation')

    const activeForQueue = (await boundaryService.handle({ action: 'create', projectId: boundaryProjectId, title: 'Queue blocker', body: '' })).task
    await boundaryService.handle({ action: 'dispatch', projectId: boundaryProjectId, taskId: activeForQueue.id })
    await until(() => boundaryRuns.some(run => run.id === activeForQueue.id), 'second queue blocker did not start')
    const queuedToRebind = (await boundaryService.handle({ action: 'create', projectId: boundaryProjectId, title: 'Queued then rebound', body: '' })).task
    await boundaryService.handle({ action: 'dispatch', projectId: boundaryProjectId, taskId: queuedToRebind.id })
    await boundaryService.handle({ action: 'configure', projectId: boundaryProjectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/third-boundary', assignee: 'owner', defaultBranch: 'main' } })
    await boundaryService.handle({ action: 'cancel', projectId: boundaryProjectId, taskId: activeForQueue.id })
    assert.deepEqual(boundaryStops.at(-1), { threadId: boundaryRuns.find(run => run.id === activeForQueue.id).threadId, turnId: boundaryRuns.find(run => run.id === activeForQueue.id).turnId },
      'remote rebind cannot prevent cancellation of the exact active turn')
    const activeRun = boundaryRuns.find(run => run.id === activeForQueue.id)
    await boundaryService.onTurnSettled({ threadId: activeRun.threadId, turnId: activeRun.turnId, status: 'cancelled' })
    await pause()
    assert.equal(boundaryRuns.some(run => run.id === queuedToRebind.id), false, 'queued task from an obsolete binding is skipped before dispatcher invocation')
  } finally {
    boundaryService.shutdown()
    rmSync(boundaryPath, { recursive: true, force: true })
  }
  console.log('task state regressions passed')
} finally {
  service.shutdown()
  close()
  rmSync(directory, { recursive: true, force: true })
  rmSync(projectPath, { recursive: true, force: true })
}
