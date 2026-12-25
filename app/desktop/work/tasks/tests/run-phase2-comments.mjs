import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../../database.js'
import { createTaskStore } from '../store.js'
import { TaskAdapterError } from '../../../../shared/task-adapters/registry.js'
import { formatTaskComment } from '../../../../../core/modules/work-tasks/algorithms/comment-signature.js'

const pause = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(predicate) {
  const end = Date.now() + 1500
  while (Date.now() < end) { if (predicate()) return; await pause() }
  assert.fail('timed out waiting for task comment state')
}

const root = mkdtempSync(join(tmpdir(), 'chonkyfish-phase2-comments-'))
const projectPath = mkdtempSync(join(tmpdir(), 'chonkyfish-phase2-project-'))
const workspace = openDatabase(root), { db, transaction } = workspace
const stat = statSync(projectPath, { bigint: true })
const projectId = 'phase2-comments-project'
db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)')
  .run(projectId, 'Phase 2 comment fixture', projectPath, String(stat.dev), String(stat.ino))

let authenticatedUser = 'owner', postMode = 'ok', postCalls = [], listCalls = 0
let remoteComments = []
let releasePost
let deliveryResult = { commits: [], changed: false }
let dispatches = 0
let duringCidLookup = null
const adapter = {
  id: 'github', capabilities: { pullRequest: true, closeTask: true },
  async testConnection() { return { authenticatedUser, defaultBranch: 'main' } },
  async detectFromProject() { return { host: 'github.com', remoteRef: 'acme/docs' } },
  async listChanges() {
    listCalls++
    return { changes: [{
      task: { externalId: 'issue-42', number: '42', url: 'https://github.com/acme/docs/issues/42', title: 'Comment sync', body: 'Fixture', remoteState: 'open', remoteUpdatedAt: 1 },
      comments: remoteComments,
    }], cursor: 1, authenticatedUser, complete: true }
  },
  async createTask() { return { externalId: 'unused', number: '43', url: 'https://github.com/acme/docs/issues/43', author:'owner' } },
  async postComment(_config, number, body) {
    postCalls.push({ number, body })
    if (postMode === 'delay') await new Promise(resolve => { releasePost = resolve })
    if (postMode === 'fail') throw new TaskAdapterError('NETWORK_ERROR')
    const cid = /\bcid=([^\s]+)/.exec(body)?.[1]
    if (postMode === 'accept-then-throw') {
      remoteComments.push({ externalCommentId: 'remote-accepted', author: authenticatedUser, body, createdAt: 2 })
      throw new TaskAdapterError('NETWORK_ERROR')
    }
    if (postMode === 'confirm-fails') throw new TaskAdapterError('NETWORK_ERROR')
    const result = { externalCommentId: `remote-${postCalls.length}`, createdAt: 2 }
    remoteComments.push({ ...result, author: authenticatedUser, body, cid })
    return result
  },
  async findCommentByCid(_config, _number, taskId, commentId) {
    if (postMode === 'confirm-fails') throw new TaskAdapterError('NETWORK_ERROR')
    await duringCidLookup?.({ taskId, commentId })
    const match = remoteComments.find(comment => comment.body.includes(`task=${taskId} cid=${commentId}`))
    return match ? { externalCommentId: match.externalCommentId, author: match.author } : null
  },
  async findPullRequest() { return null }, async createPullRequest() { return null },
}

const pushes = []
const store = createTaskStore({
  db, transaction, adapters: [adapter], enabled: () => true, projectPath: () => projectPath,
  push: () => pushes.push(Date.now()), workspaces: { detailsContext: () => ({ cwd: projectPath }) },
  reportDelivery: async () => deliveryResult,
  dispatchTask: async () => { dispatches++; return null },
})

try {
  await store.handle({ action: 'testConnection', projectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs', assignee: 'owner' } })
  await store.handle({ action: 'configure', projectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs', assignee: 'owner' } })
  await store.handle({ action: 'sync', projectId })
  const task = (await store.handle({ action: 'list', projectId })).tasks[0]
  assert(task, 'fixture task should be mirrored')

  postMode = 'delay'
  releasePost = null
  const sending = store.handle({ action: 'comment', projectId, taskId: task.id, body: 'Pending comment body' })
  await until(() => releasePost)
  const pendingRow = db.prepare('SELECT * FROM workTaskComment WHERE taskId=?').get(task.id)
  assert.equal(pendingRow.syncState, 'pending', 'locally saved comment stays pending while the remote call is unresolved')
  assert.match(pendingRow.body, /cid=/, 'the immutable local comment ID is embedded as CID before sending')
  const pendingRead = await store.handle({ action: 'read', projectId, taskId: task.id })
  assert.equal(pendingRead.comments[0].syncState, 'pending')
  assert.equal(pendingRead.comments[0].local, true, 'signed fixture comment is marked as local')
  releasePost()
  await sending
  assert.equal(db.prepare('SELECT syncState FROM workTaskComment WHERE id=?').get(pendingRow.id).syncState, 'synced')

  postMode = 'fail'
  await assert.rejects(() => store.handle({ action: 'comment', projectId, taskId: task.id, body: 'Retry this original text' }))
  const failedBefore = db.prepare("SELECT * FROM workTaskComment WHERE body LIKE '%Retry this original text%' AND role='human'").get()
  assert.equal(failedBefore.syncState, 'failed')
  const failedRead = await store.handle({ action: 'read', projectId, taskId: task.id })
  assert(failedRead.comments.some(row => row.id === failedBefore.id && row.body === 'Retry this original text' && row.canRetry),
    'failed comment remains visible with its original text and retry affordance')
  postMode = 'ok'
  const retry = await store.handle({ action: 'retryComment', projectId, taskId: task.id, commentId: failedBefore.id })
  assert.equal(retry.comment.id, failedBefore.id)
  assert.match(postCalls.at(-1).body, new RegExp(`cid=${failedBefore.id}`))
  assert.equal(db.prepare('SELECT syncState FROM workTaskComment WHERE id=?').get(failedBefore.id).syncState, 'synced')

  const historicalSecretId = 'historical-secret-comment'
  db.prepare("INSERT INTO workTaskComment(id,taskId,author,role,body,syncState,createdAt) VALUES(?,?,?,'human',?,'failed',?)")
    .run(historicalSecretId,task.id,'owner',formatTaskComment({role:'human',taskId:task.id,commentId:historicalSecretId,
      body:'Credential Bearer sk-live-fake-1234567890 api_key=fixture-secret-987654'}),Date.now())
  postMode = 'ok'
  const historicalSecretRetry=await store.handle({action:'retryComment',projectId,taskId:task.id,commentId:historicalSecretId})
  assert.doesNotMatch(historicalSecretRetry.comment.body,/sk-live-fake|fixture-secret-987654/,'retry response also returns the redacted body')
  assert.doesNotMatch(postCalls.at(-1).body,/sk-live-fake|fixture-secret-987654/,'retry redacts old failed signed bodies before sending')
  assert.doesNotMatch(db.prepare('SELECT body FROM workTaskComment WHERE id=?').get(historicalSecretId).body,/sk-live-fake|fixture-secret-987654/)

  postMode = 'accept-then-throw'
  await assert.rejects(() => store.handle({ action: 'comment', projectId, taskId: task.id, body: 'Accepted before local failure' }))
  const acceptedFailed = db.prepare("SELECT * FROM workTaskComment WHERE body LIKE '%Accepted before local failure%'").get()
  assert.equal(acceptedFailed.syncState, 'failed')
  const sentBeforeReconcile = postCalls.length
  postMode = 'ok'
  const afterReconcile = await store.handle({ action: 'retryComment', projectId, taskId: task.id, commentId: acceptedFailed.id })
  assert.equal(afterReconcile.comment.id, acceptedFailed.id)
  assert.equal(postCalls.length, sentBeforeReconcile, 'retry first reconciles an already accepted CID instead of posting twice')

  postMode = 'accept-then-throw'
  await assert.rejects(() => store.handle({ action: 'comment', projectId, taskId: task.id, body: 'Confirmation unavailable' }))
  const confirmationUnavailable = db.prepare("SELECT * FROM workTaskComment WHERE body LIKE '%Confirmation unavailable%'").get()
  postMode = 'confirm-fails'
  const noResendCount = postCalls.length
  await assert.rejects(() => store.handle({ action: 'retryComment', projectId, taskId: task.id, commentId: confirmationUnavailable.id }))
  assert.equal(postCalls.length, noResendCount, 'failed reconciliation must not blindly repost')
  assert.equal(db.prepare('SELECT syncState FROM workTaskComment WHERE id=?').get(confirmationUnavailable.id).syncState, 'failed')

  postMode = 'fail'
  await assert.rejects(() => store.handle({ action: 'comment', projectId, taskId: task.id, body: 'CAS zero retry fixture' }))
  const casZero = db.prepare("SELECT * FROM workTaskComment WHERE body LIKE '%CAS zero retry fixture%'").get()
  postMode = 'ok'
  const beforeCasRetry = postCalls.length
  duringCidLookup = ({ commentId }) => {
    if (commentId === casZero.id) db.prepare("UPDATE workTaskComment SET externalCommentId='remote-concurrently-confirmed',syncState='synced' WHERE id=?").run(commentId)
  }
  const casResult = await store.handle({ action: 'retryComment', projectId, taskId: task.id, commentId: casZero.id })
  duringCidLookup = null
  assert.equal(casResult.comment.id, casZero.id)
  assert.equal(casResult.comment.externalCommentId, 'remote-concurrently-confirmed')
  assert.equal(postCalls.length, beforeCasRetry, 'failed-to-pending CAS losing to a concurrent confirmation must not post')

  postMode = 'fail'
  await assert.rejects(() => store.handle({ action: 'comment', projectId, taskId: task.id, body: 'Concurrent retry fixture' }))
  const concurrent = db.prepare("SELECT * FROM workTaskComment WHERE body LIKE '%Concurrent retry fixture%'").get()
  postMode = 'delay'
  releasePost = null
  const callCount = postCalls.length
  const firstRetry = store.handle({ action: 'retryComment', projectId, taskId: task.id, commentId: concurrent.id })
  await until(() => releasePost)
  const secondRetry = store.handle({ action: 'retryComment', projectId, taskId: task.id, commentId: concurrent.id })
  assert.equal(postCalls.length, callCount + 1, 'concurrent retry clicks coalesce into one remote post')
  releasePost()
  await Promise.all([firstRetry, secondRetry])

  const agentId = 'agent-failed-cid'
  db.prepare("INSERT INTO workTaskComment(id,taskId,externalCommentId,author,role,body,syncState,createdAt) VALUES(?,?,NULL,?,'agent',?,'failed',?)")
    .run(agentId, task.id, 'owner', formatTaskComment({ role: 'agent', taskId: task.id, commentId: agentId, body: 'Agent output' }), Date.now())
  const agentRead = await store.handle({ action: 'read', projectId, taskId: task.id })
  const agentComment = agentRead.comments.find(row => row.id === agentId)
  assert.equal(agentComment.local, true)
  assert.equal(agentComment.canRetry, true, 'locally signed agent comments expose safe retry too')
  postMode = 'ok'
  await store.handle({ action: 'retryComment', projectId, taskId: task.id, commentId: agentId })
  assert.equal(dispatches, 0, 'retrying an agent comment must not wake the task session')

  await assert.rejects(() => store.handle({ action: 'retryComment', projectId: 'other-project', taskId: task.id, commentId: concurrent.id }))
  await assert.rejects(() => store.handle({ action: 'retryComment', projectId, taskId: 'other-task', commentId: concurrent.id }))
  postMode = 'fail'
  await assert.rejects(() => store.handle({ action: 'comment', projectId, taskId: task.id, body: 'Identity guard comment' }))
  const identityGuard = db.prepare("SELECT * FROM workTaskComment WHERE body LIKE '%Identity guard comment%'").get()
  await store.handle({ action: 'configure', projectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/changed', assignee: 'owner' } })
  await assert.rejects(() => store.handle({ action: 'retryComment', projectId, taskId: task.id, commentId: identityGuard.id }), /旧的远端连接/)
  await store.handle({ action: 'configure', projectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs', assignee: 'owner' } })
  authenticatedUser = 'someone-else'
  await store.handle({ action: 'testConnection', projectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs', assignee: 'owner' } })
  postMode = 'fail'
  await assert.rejects(() => store.handle({ action: 'retryComment', projectId, taskId: task.id, commentId: identityGuard.id }), /监听账号|已验证账号|评论账号已变化|旧的远端连接/)

  authenticatedUser = 'owner'; postMode = 'ok'
  await store.handle({ action: 'configure', projectId, config: { adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs', assignee: 'owner' } })
  const assigneeRaceId = 'assignee-change-during-reconcile'
  db.prepare("INSERT INTO workTaskComment(id,taskId,author,role,body,syncState,createdAt) VALUES(?,?,?,'human',?,'failed',?)")
    .run(assigneeRaceId,task.id,'owner',formatTaskComment({role:'human',taskId:task.id,commentId:assigneeRaceId,body:'must stay local'}),Date.now())
  const postsBeforeAssigneeRace = postCalls.length
  duringCidLookup = () => db.prepare("UPDATE projectTaskConfig SET assignee='other' WHERE projectId=?").run(projectId)
  await assert.rejects(()=>store.handle({action:'retryComment',projectId,taskId:task.id,commentId:assigneeRaceId}),/assignee|账号/)
  duringCidLookup = null
  assert.equal(postCalls.length,postsBeforeAssigneeRace,'assignee change during CID lookup prevents remote send')
  db.prepare("UPDATE projectTaskConfig SET assignee='owner',authenticatedUser='owner' WHERE projectId=?").run(projectId)
  db.prepare('INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES(?,?,?,?,?)')
    .run('phase2-attention-thread', projectId, 'codex', '', new Date().toISOString())
  db.prepare("UPDATE workTask SET threadId=?,activeTurnId=?,status='running' WHERE id=?")
    .run('phase2-attention-thread', 'phase2-turn-needs-human', task.id)
  deliveryResult = { commits: [], changed: false }
  const needsHumanNotice = await store.onTurnSettled({ threadId: 'phase2-attention-thread', turnId: 'phase2-turn-needs-human', status: 'completed' })
  assert.equal(needsHumanNotice, 'needs_attention', 'needs_human settlement maps to the single work.notice attention kind')
  assert.equal(db.prepare('SELECT status FROM workTask WHERE id=?').get(task.id).status, 'needs_human')
  assert.equal((await store.onTurnSettled({ threadId: 'phase2-attention-thread', turnId: 'phase2-turn-needs-human', status: 'completed' })) || '', '',
    'settled task cannot emit the same attention notice twice')
  db.prepare("UPDATE workTask SET activeTurnId=?,status='running' WHERE id=?").run('phase2-turn-in-review', task.id)
  deliveryResult = { commits: [{ sha: 'abc123' }], changed: true }
  const reviewNotice = await store.onTurnSettled({ threadId: 'phase2-attention-thread', turnId: 'phase2-turn-in-review', status: 'completed' })
  assert.equal(reviewNotice, 'needs_attention', 'in_review settlement uses the same single attention kind')
  assert.equal(db.prepare('SELECT status FROM workTask WHERE id=?').get(task.id).status, 'in_review')

  console.log('phase 2 task comment regressions passed')
} finally {
  store.shutdown()
  workspace.close()
  rmSync(root, { recursive: true, force: true })
  rmSync(projectPath, { recursive: true, force: true })
}
