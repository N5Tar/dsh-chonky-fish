import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DESKTOP } from '../../../../../core/contracts/spec.js'
import { openWorkspace } from '../../store.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'fish-task-dispatch-')))
const repo = join(root, 'repo'), bare = join(root, 'remote.git')
const workHome = join(root, 'app-home')
const command = (cwd, ...args) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}
mkdirSync(repo); mkdirSync(bare); mkdirSync(workHome)
mkdirSync(join(workHome, DESKTOP.dataDir))
command(bare, 'init', '--bare', '--initial-branch=main')
command(repo, 'init', '--initial-branch=main')
command(repo, 'config', 'user.name', 'Task Test')
command(repo, 'config', 'user.email', 'task@example.invalid')
writeFileSync(join(repo, 'README.md'), 'original checkout\n')
command(repo, 'add', 'README.md'); command(repo, 'commit', '-m', 'initial')
command(repo, 'remote', 'add', 'origin', bare)
command(repo, 'push', '-u', 'origin', 'main')
command(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main')

let startResolve
const started = new Promise(resolve => { startResolve = resolve })
const runs = []
let finishRun
const notices = []
const runner = {
  inspect: () => ({ available: true, models: [{id:'gpt-5-codex'}] }),
  agentEnabled: () => true,
  notices: () => true,
  run(options) {
    runs.push(options); startResolve(options)
    return new Promise(resolve => {
      finishRun = resolve
      if (options.signal.aborted) resolve({ status: 'cancelled' })
      else options.signal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true })
    })
  },
}
const deliveryCalls = []
const taskDelivery = async input => {
  deliveryCalls.push(input)
  if (input.mode === 'preflight') return { matchesRemote: true }
  if (input.mode === 'capture') return { baseline: 'local-test-baseline' }
  if (input.mode === 'read') return { commits: [], base: 'main' }
  return { changed: false, waiting: false, summary: '' }
}
const adapter = {
  id: 'github', capabilities: { pullRequest: true, closeTask: true },
  async detectFromProject() { return { remoteHost: 'github.com', remoteRef: 'owner/repo' } },
  async testConnection() { return { authenticatedUser: 'task-test', defaultBranch: 'main' } },
  async listChanges() { return { changes: [], cursor: Date.now() } },
  async createTask() { return { externalId: 'issue-142', number: '142', url: 'https://example.invalid/142', createdAt: Date.now(), author:'task-test' } },
  async postComment(_config,_number,body) {
    if (body.includes('Same-turn')) return {externalCommentId:'same-turn-comment',createdAt:Date.now(),url:'https://example.invalid/comment'}
    throw new Error('test must not post a remote comment')
  },
}
const workspace = openWorkspace({
  directory: join(workHome, DESKTOP.dataDir), protectedRoots: [], runner,
  tasksEnabled: () => true, taskAdapters: [adapter], taskDelivery,
})
workspace.subscribe(event => { if (event?.kind) notices.push(event.kind) })
assert.equal(workspace.handle({ type: 'setNotice', requestId: 'enable-task-notice', level: 'attention' }).ok, true)
const rpc = async (input, requestId) => workspace.handle({ type: 'tasks', requestId, input })
try {
  const project = workspace.handle({ type: 'openProject', requestId: 'open-task-test-project', path: repo })
  assert.equal(project.ok, true)
  const projectId = project.projectId
  const configured = await rpc({ action: 'configure', projectId, config: {
    adapter: 'github', remoteHost: 'github.com', remoteRef: 'owner/repo', assignee: 'task-test', defaultBranch: 'main', autoDispatch: false,
  } }, 'configure-task-test-project')
  assert.equal(configured.ok, true, configured.error)
  const created = await rpc({ action: 'create', projectId, title: 'Isolated task dispatch', body: 'Run the default dispatcher.', dispatch: true,
    provider:'codex',model:'gpt-5-codex',effort:'high' }, 'create-task-test')
  assert.equal(created.ok, true, created.error)
  assert.equal(created.data.task.status, 'inbox')

  const run = await Promise.race([
    started,
    new Promise((_, reject) => setTimeout(() => reject(new Error('default dispatcher never reached runner.run')), 8000)),
  ])
  const read = await rpc({ action: 'read', projectId, taskId: created.data.task.id }, 'read-task-test')
  assert.equal(read.ok, true, read.error)
  const task = read.data.task
  assert.equal(task.status, 'running')
  assert.ok(task.threadId)
  assert.ok(task.branch.startsWith('issue-142-'), task.branch)
  assert.ok(task.worktreePath && task.worktreePath !== repo)
  assert.ok(relative(join(root, DESKTOP.files.worktrees), task.worktreePath).length < 200)
  assert.equal(command(task.worktreePath, 'branch', '--show-current'), task.branch)
  assert.equal(run.threadId, task.threadId)
  assert.deepEqual([run.provider,run.model,run.effort],['codex','gpt-5-codex','high'],
    'create with dispatch preserves its one-time execution override in the new thread')
  assert.equal(run.project.path, task.worktreePath, 'CLI runner must receive the managed checkout as its cwd project')
  assert.match(run.taskInstructions,/Bound task: #142 \(Isolated task dispatch\) \| id=/)
  assert.match(run.taskInstructions,/dispatchLocked=true/)
  assert.equal(workspace.handle({type:'snapshot',requestId:'snapshot-task-memory'}).state.threads.find(item=>item.id===task.threadId).memoryMode,'disabled')
  const inspectDb = new DatabaseSync(join(workHome,DESKTOP.dataDir,DESKTOP.files.workDirectory,DESKTOP.files.workStore),{readOnly:true})
  assert.equal(inspectDb.prepare('SELECT memoryEligible FROM turn WHERE id=?').get(task.activeTurnId)?.memoryEligible,0)
  inspectDb.close()
  assert.ok(runs.length >= 1)
  assert.ok(deliveryCalls.some(item => item.mode === 'preflight'))
  assert.ok(deliveryCalls.some(item => item.mode === 'capture' && item.path === task.worktreePath))
  assert.equal(command(repo, 'branch', '--show-current'), 'main')
  run.onEvent({type:'delta',id:'answer',text:'first assistant segment. '})
  run.onEvent({type:'delta',id:'commentary',phase:'commentary',text:'private progress text.'.repeat(Math.ceil(DESKTOP.work.maxMessageChars / 22))})
  run.onEvent({type:'delta',id:'answer',text:'second assistant segment.'})
  run.onEvent({type:'delta',id:'final-answer',phase:'final',text:'The final response '})
  run.onEvent({type:'delta',id:'final-answer',phase:'final',text:'is complete.'})
  finishRun({status:'completed'})
  for (let i=0;i<300;i++) {
    const settled = await rpc({action:'read',projectId,taskId:task.id},'read-settled-task')
    if (settled.ok && settled.data.task.status === 'needs_human') {
      const summary = settled.data.comments.at(-1)
      assert.equal(summary.syncState,'failed','failed remote fallback remains locally retryable')
      assert.equal(settled.data.task.lastError,'评论回写失败，可重试','failed fallback surfaces visible lastError without ReferenceError')
      assert.equal(summary.body,'The final response is complete.','fallback picks the final non-commentary reply, including all continuation segments')
      assert.doesNotMatch(summary.body,/private progress text/)
      for (let w=0;w<50 && !notices.includes('needs_attention');w++) await new Promise(resolve=>setTimeout(resolve,10))
      assert.ok(notices.includes('needs_attention'),'settlement still emits needs_attention even when remote comment fails')
      break
    }
    if (i === 299) assert.fail('task settlement did not finish')
    await new Promise(resolve=>setTimeout(resolve,10))
  }
  console.log('PASS default Git task dispatch creates a managed isolated branch and starts the runner in its checkout')

  const plainPath = join(root,'plain-project')
  mkdirSync(plainPath)
  const plain = workspace.handle({type:'openProject',requestId:'open-plain-task-project',path:plainPath})
  assert.equal(plain.ok,true,plain.error)
  const configuredPlain = await rpc({action:'configure',projectId:plain.projectId,config:{adapter:'github',remoteHost:'github.com',remoteRef:'owner/repo',assignee:'task-test'}},'configure-plain-task-project')
  assert.equal(configuredPlain.ok,true,configuredPlain.error)
  const plainTask = await rpc({action:'create',projectId:plain.projectId,title:'Bind in current turn',body:'Test bridge context propagation.'},'create-plain-task')
  assert.equal(plainTask.ok,true,plainTask.error)
  const plainThread = workspace.handle({type:'createThread',requestId:'create-plain-thread',projectId:plain.projectId,provider:'codex'})
  assert.equal(plainThread.ok,true,plainThread.error)
  const savedDraft = workspace.handle({type:'saveDraft',requestId:'save-plain-draft',threadId:plainThread.threadId,draft:'Bind and report this task.'})
  assert.equal(savedDraft.ok,true,savedDraft.error)
  const startedPlain = workspace.handle({type:'startTurn',requestId:'start-plain-turn',threadId:plainThread.threadId,inputId:'plain-input',draft:'Bind and report this task.'})
  assert.equal(startedPlain.ok,true,startedPlain.error)
  for (let i=0;i<200 && runs.length<2;i++) await new Promise(resolve=>setTimeout(resolve,5))
  const plainRun = runs.at(-1)
  assert.equal(plainRun.threadId,plainThread.threadId)
  const turnContext = {...plainRun.taskContext,threadId:plainRun.threadId,turnId:plainRun.turnId,projectId:plain.projectId,signal:plainRun.signal}
  assert.equal((await plainRun.taskCommand('bind',{id:plainTask.data.task.id},turnContext)).bound,true)
  assert.ok(turnContext.dispatchLocked && turnContext.taskId===plainTask.data.task.id)
  await plainRun.taskCommand('comment',{body:'Same-turn comment after bind.'},turnContext)
  assert.equal((await plainRun.taskCommand('current',{},turnContext)).bound,true,
    'timeline wrapper shares the tightened bind context across calls')
  await plainRun.taskCommand('report',{status:'in_review',summary:'Same-turn report after bind.'},turnContext)
  await plainRun.taskCommand('unbind',{},turnContext)
  assert.deepEqual({taskId:turnContext.taskId,dispatchLocked:turnContext.dispatchLocked,unboundInTurn:turnContext.unboundInTurn},
    {taskId:null,dispatchLocked:true,unboundInTurn:true})
  assert.equal((await plainRun.taskCommand('current',{},turnContext)).bound,false)
  assert.equal((await plainRun.taskCommand('read',{id:plainTask.data.task.id},turnContext)).task.id,plainTask.data.task.id)
  await assert.rejects(()=>plainRun.taskCommand('report',{status:'needs_human',summary:'must be rejected'},turnContext),/本轮解绑后仅允许只读任务命令/)
  await assert.rejects(()=>plainRun.taskCommand('dispatch',{id:plainTask.data.task.id},turnContext),/本轮解绑后仅允许只读任务命令/)
  finishRun({status:'completed'})
  for (let i=0;i<200 && workspace.handle({type:'snapshot',requestId:'plain-settled-'+i}).state.threads.find(item=>item.id===plainThread.threadId)?.status==='running';i++) {
    await new Promise(resolve=>setTimeout(resolve,5))
  }
  console.log('PASS timeline wrapper preserves same-turn bind tightening and unbind tombstones')
} finally {
  await workspace.close()
  rmSync(root, { recursive: true, force: true })
}
