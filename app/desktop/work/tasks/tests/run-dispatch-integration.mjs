import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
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
const runner = {
  inspect: () => ({ available: true, models: [] }),
  agentEnabled: () => true,
  notices: () => false,
  run(options) {
    runs.push(options); startResolve(options)
    return new Promise(resolve => {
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
  async createTask() { return { externalId: 'issue-142', number: '142', url: 'https://example.invalid/142', createdAt: Date.now() } },
  async postComment() { throw new Error('test must not post a remote comment') },
}
const workspace = openWorkspace({
  directory: join(workHome, DESKTOP.dataDir), protectedRoots: [], runner,
  tasksEnabled: () => true, taskAdapters: [adapter], taskDelivery,
})
const rpc = async (input, requestId) => workspace.handle({ type: 'tasks', requestId, input })
try {
  const project = workspace.handle({ type: 'openProject', requestId: 'open-task-test-project', path: repo })
  assert.equal(project.ok, true)
  const projectId = project.projectId
  const configured = await rpc({ action: 'configure', projectId, config: {
    adapter: 'github', remoteHost: 'github.com', remoteRef: 'owner/repo', assignee: 'task-test', defaultBranch: 'main', autoDispatch: false,
  } }, 'configure-task-test-project')
  assert.equal(configured.ok, true, configured.error)
  const created = await rpc({ action: 'create', projectId, title: 'Isolated task dispatch', body: 'Run the default dispatcher.', dispatch: true }, 'create-task-test')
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
  assert.equal(run.project.path, task.worktreePath, 'CLI runner must receive the managed checkout as its cwd project')
  assert.ok(runs.length >= 1)
  assert.ok(deliveryCalls.some(item => item.mode === 'preflight'))
  assert.ok(deliveryCalls.some(item => item.mode === 'capture' && item.path === task.worktreePath))
  assert.equal(command(repo, 'branch', '--show-current'), 'main')
  console.log('PASS default Git task dispatch creates a managed isolated branch and starts the runner in its checkout')
} finally {
  await workspace.close()
  rmSync(root, { recursive: true, force: true })
}
