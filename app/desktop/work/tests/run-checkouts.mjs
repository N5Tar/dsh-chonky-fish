import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { openWorkspace } from '../store.js'

async function fixture(t, protectTrees = false) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'fish-checkouts-')))
  const directory = join(root, 'store'), repo = join(root, '主仓库'), trees = join(root, DESKTOP.files.worktrees)
  mkdirSync(directory)
  mkdirSync(repo)
  const git = (...args) => execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
    '-c', 'user.email=test@example.invalid', ...args], { cwd: repo, encoding: 'utf8', env: { HOME: root, PATH: '/usr/bin:/bin' } }).trim()
  git('init','-qb','main')
  writeFileSync(join(repo, 'file'), 'committed')
  git('add','file')
  git('commit','-qm','initial')
  git('branch','dev')
  writeFileSync(join(repo, 'file'), 'uncommitted')
  const calls = []
  const runner = {
    inspect: () => ({ available: true }), notices: () => false,
    run(options) {
      const response = Promise.withResolvers()
      const call = { ...options, finish(status = 'completed') { response.resolve({ status }) } }
      calls.push(call)
      options.signal.addEventListener('abort', () => call.finish('cancelled'))
      options.onEvent({ type: 'session', sessionId: options.sessionId || randomUUID() })
      return response.promise
    },
  }
  const open = () => openWorkspace({ directory, runner, protectedRoots: protectTrees ? [trees] : [] })
  let workspace = open()
  t.after(async () => { await workspace.close(); rmSync(root, { recursive: true, force: true }) })
  const request = async (type, body = {}, ok = true) => {
    const reply = await workspace.handle({ requestId: randomUUID(), type, ...body })
    assert.equal(reply.ok, ok, type + ' ' + (reply.error || ''))
    return reply
  }
  const { projectId } = await request('openProject', { path: repo })
  const get = async id => (await request('snapshot')).state.threads.find(t => t.id === id)
  const create = async (provider = 'codex') => (await request('createThread', { projectId, provider })).threadId
  const scope = (threadId, fields = {}, ok = true) => request('setWorkspace', { projectId, threadId, envMode: 'worktree',
    branch: 'main', isRemote: false, startFromOrigin: false, previousThreadId: '', ...fields }, ok)
  const select = (threadId, branch, ok = true) => request('switchBranch', { projectId, threadId, branch, isRemote: false, create: false }, ok)
  const start = async (threadId, ok = true, expected) => {
    const draft = 'request-' + randomUUID()
    await request('saveDraft', { threadId, draft })
    const token = expected || (await get(threadId)).workspaceId
    return request('startTurn', { threadId, inputId: randomUUID(), draft, ...(token && { expectedWorkspaceId: token }) }, ok)
  }
  const wait = async (id, check) => {
    const until = Date.now() + 8000
    for (;;) {
      const current = await get(id)
      if (check(current)) return current
      if (Date.now() > until) assert.fail(JSON.stringify([current.status,current.error]))
      await setTimeout(20)
    }
  }
  const launched = async id => {
    await wait(id, item => item.status === 'running' || item.status === 'failed')
    const call = calls.findLast(c => c.threadId === id)
    assert(call, (await get(id)).error)
    return call
  }
  const finish = async call => { call.finish(); await wait(call.threadId, item => item.status === 'completed') }
  const remove = async (threadId, ok = true) => request('deleteThread', {
    threadId, expectedWorkspaceId: (await get(threadId)).workspaceId, deleteWorktree: true,
  }, ok)
  const restart = async change => {
    await workspace.close()
    if (change) {
      const db = new DatabaseSync(join(directory, DESKTOP.files.workDirectory, DESKTOP.files.workStore))
      try { change(db) } finally { db.close() }
    }
    workspace = open()
  }
  return { request, root, repo, trees, git, get, create, scope, select, start, wait, launched, finish, remove, restart, projectId, calls, runner }
}

test('首发才检出，主目录与两棵树并行，跨 CLI 和重启沿用各自 cwd 与原生会话', async t => {
  const f = await fixture(t)
  const local = await f.create(), a = await f.create(), b = await f.create('agy')
  assert.equal((await f.request('loadRefs', { projectId: f.projectId })).git.currentBranch, 'main')
  await f.scope(a)
  const old = (await f.get(a)).workspaceId
  await f.scope(a, { branch: 'dev' })
  await f.start(a, false, old)
  await f.scope(b)
  await f.restart()
  assert.equal((await f.get(a)).branch, 'dev')
  assert(!existsSync(f.trees))
  await f.start(local)
  await f.start(a)
  await f.start(b)
  const main = await f.launched(local), first = await f.launched(a), second = await f.launched(b)
  assert.equal(main.project.path, f.repo)
  assert.equal(new Set([main,first,second].map(c => c.project.path)).size, 3)
  for (const call of [first,second]) {
    const state = await f.get(call.threadId)
    assert.equal(state.worktreePath, call.project.path)
    assert.match(state.branch, /^t3\//)
    assert.equal(readFileSync(join(call.project.path, 'file'), 'utf8'), 'committed')
  }
  assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'uncommitted')
  await f.select(a, 'main', false)
  for (const call of [main,first,second]) await f.finish(call)
  await f.restart()
  for (const provider of ['agy','codex']) {
    await f.request('saveDraft', { threadId: a, draft: '', provider, model: '' })
    await f.start(a)
    const resumed = await f.launched(a)
    assert.equal(resumed.project.path, first.project.path)
    assert.equal(!!resumed.sessionId, provider === 'codex')
    await f.finish(resumed)
  }
  await f.scope(a, { envMode: 'local', branch: '' })
  await f.start(a)
  const back = await f.launched(a)
  assert.equal(back.project.path, f.repo)
  assert(!back.sessionId)
  await f.finish(back)
})

test('前一个工作树和已检出分支复用目录，跨目录换分支重新绑定 CLI，同目录并行、共享禁止删除', async t => {
  const f = await fixture(t)
  const a = await f.create(), b = await f.create(), c = await f.create()
  await f.scope(a)
  await f.start(a)
  const initial = await f.launched(a)
  const { worktreePath, branch } = await f.get(a)
  await f.scope(b, { envMode: 'local', branch: '', previousThreadId: a })
  await f.start(b)
  const parallel = await f.launched(b)
  assert.equal(parallel.project.path, worktreePath)
  await f.finish(parallel)
  await f.select(c, branch)
  assert.equal((await f.get(c)).worktreePath, worktreePath)
  await f.finish(initial)
  await f.remove(a, false)
  assert.equal((await f.get(c)).canDeleteWorktree, false)
  await f.request('deleteThread', { threadId: c })
  await f.select(a, 'main')
  await f.start(a)
  const main = await f.launched(a)
  assert(!main.sessionId)
  assert.equal(main.project.path, f.repo)
  await f.start(b)
  const reused = await f.launched(b)
  assert.equal(reused.project.path, worktreePath)
  await f.finish(reused)
  await f.finish(main)
  assert((await f.get(b)).canDeleteWorktree)
  await f.remove(b)
  assert(!existsSync(worktreePath))
  assert(f.git('rev-parse', '--verify', 'refs/heads/' + branch))
})

test('来源分支丢失、受保护目录、替换工作树和伪造路径均不会让 CLI 落回主仓库', async t => {
  const f = await fixture(t)
  const a = await f.create()
  await f.scope(a, { worktreePath: f.root }, false)
  await f.scope(a, { branch: 'dev' })
  f.git('branch','-D','dev')
  await f.start(a)
  await f.wait(a, row => row.status === 'failed')
  assert.equal(f.calls.length, 0)
  await f.select(a, 'main')
  assert.equal((await f.get(a)).envMode, 'local')
  const b = await f.create()
  await f.scope(b)
  await f.start(b)
  await f.finish(await f.launched(b))
  const { worktreePath } = await f.get(b)
  renameSync(worktreePath, worktreePath + '-saved')
  mkdirSync(worktreePath)
  assert((await f.get(b)).worktreeUnavailable)
  await f.start(b, false)
  await f.remove(b, false)
  assert.equal(f.calls.length, 1)
  await f.select(b, (await f.get(b)).branch, false)
  await f.select(b, 'main')
  assert.equal((await f.get(b)).worktreePath, null)
  await f.start(b)
  const recovered = await f.launched(b)
  assert.equal(recovered.project.path, f.repo)
  assert(!recovered.sessionId)
  await f.finish(recovered)
  const protectedFixture = await fixture(t, true)
  const c = await protectedFixture.create()
  await protectedFixture.scope(c)
  await protectedFixture.start(c)
  await protectedFixture.wait(c, row => row.status === 'failed')
  assert.equal(protectedFixture.calls.length, 0)
  assert(!existsSync(protectedFixture.trees))
})

test('仅在新建 Codex 工作树时生成一次分支名，agy 不会向 Codex 发送任务', async t => {
  const f = await fixture(t)
  const prompts = []
  f.runner.branchName = async ({ cwd, text }) => { prompts.push([cwd, text]); return 't3/real-test' }
  const a = await f.create(), b = await f.create('agy')
  for (const id of [a, b]) {
    await f.scope(id)
    await f.start(id)
    const call = await f.launched(id)
    if (id === a) {
      assert.deepEqual(prompts, [[f.repo, call.text]])
      assert.equal((await f.get(id)).branch, 't3/real-test')
      assert.equal(f.git('-C', call.project.path, 'branch', '--show-current'), 't3/real-test')
    }
    await f.finish(call)
    await f.start(id)
    await f.finish(await f.launched(id))
  }
  assert.equal(prompts.length, 1)
})

test('检出完成后取消命名会保留该树，不启动任务，重试不重复检出', { timeout: 12000 }, async t => {
  const f = await fixture(t)
  const a = await f.create()
  const naming = Promise.withResolvers()
  f.runner.branchName = ({ signal }) => new Promise(resolve => {
    naming.resolve()
    signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  await f.scope(a)
  await f.start(a)
  await naming.promise
  await f.wait(a, () => f.git('worktree', 'list', '--porcelain').includes('refs/heads/t3/'))
  const row = await f.get(a)
  assert(row.preparingWorktree)
  await f.request('cancel', { threadId: a, turnId: row.turnId })
  const cancelled = await f.wait(a, r => r.status === 'cancelled')
  assert(cancelled.worktreePath)
  assert.equal(f.calls.length, 0)
  await f.start(a)
  const retried = await f.launched(a)
  assert.equal(retried.project.path, cancelled.worktreePath)
  await f.finish(retried)
})

test('删除会话默认保留工作树，明确选择清理也保留脏目录并告知原因', async t => {
  const f = await fixture(t)
  const a = await f.create()
  await f.scope(a)
  await f.start(a)
  await f.finish(await f.launched(a))
  const { worktreePath, branch } = await f.get(a)
  await f.request('deleteThread', { threadId: a })
  assert(existsSync(worktreePath))
  const b = await f.create()
  await f.select(b, branch)
  writeFileSync(join(worktreePath, 'notes'), 'keep me')
  const result = await f.remove(b)
  assert.match(result.warning, /保留/)
  assert.equal(readFileSync(join(worktreePath, 'notes'), 'utf8'), 'keep me')
  assert.equal(await f.get(b), undefined)
})

async function createLinked(f, provider) {
  const id = await f.create(provider)
  await f.scope(id)
  await f.start(id)
  await f.finish(await f.launched(id))
  return f.get(id)
}

const listTrees = async f => (await f.request('listWorktrees')).worktrees
const clean = (f, ids, ok = true) => f.request('cleanWorktrees', { worktreeIds: ids }, ok)

test('v10 工作树绑定升级后保持原路径，外部移走的目录不会按已清理工作树自动重建', async t => {
  const f = await fixture(t)
  const a = await createLinked(f)
  await f.restart(db => db.exec('ALTER TABLE checkout DROP COLUMN cleaned; PRAGMA user_version=10'))
  assert.deepEqual(await f.get(a.id), a)
  f.git('worktree', 'remove', a.worktreePath)
  const missing = await f.get(a.id)
  assert(missing.worktreeUnavailable && !missing.worktreeCleaned)
  await f.start(a.id, false)
  assert(!existsSync(a.worktreePath))
  assert.equal(f.calls.length, 1)
})

test('清理单个空闲工作树保留分支、会话与历史，重启后在原目录恢复同一 CLI 会话', async t => {
  for (const provider of ['codex', 'agy']) {
    const f = await fixture(t)
    const thread = await createLinked(f, provider)
    const { worktreePath, branch } = thread
    assert.match(worktreePath, /\/fish-[^/]+$/)
    writeFileSync(join(worktreePath, 'file'), 'worktree commit')
    f.git('-C', worktreePath, 'commit', '-qam', 'change')
    const [entry] = await listTrees(f)
    assert.equal(entry.status, 'linked')
    assert.equal(entry.path, worktreePath)
    assert.equal(entry.branch, branch)
    assert.equal(entry.threadCount, 1)
    assert(entry.canClean)
    const report = await clean(f, [entry.id])
    assert.equal(report.removed, 1)
    assert.deepEqual(report.failures, [])
    assert(!existsSync(worktreePath))
    assert.equal(f.git('show', 'refs/heads/' + branch + ':file'), 'worktree commit')
    await f.restart()
    assert.deepEqual(await listTrees(f), [])
    const kept = await f.get(thread.id)
    assert(kept.worktreeCleaned && !kept.worktreeUnavailable && !kept.canDeleteWorktree)
    assert.notEqual(kept.workspaceId, thread.workspaceId)
    assert.deepEqual(kept.messages, thread.messages)
    await f.start(thread.id, false, thread.workspaceId)
    await f.start(thread.id)
    const resumed = await f.launched(thread.id)
    assert.equal(resumed.project.path, worktreePath)
    assert(resumed.sessionId)
    assert.equal(readFileSync(join(worktreePath, 'file'), 'utf8'), 'worktree commit')
    assert.equal(readFileSync(join(f.repo, 'file'), 'utf8'), 'uncommitted')
    await f.finish(resumed)
    assert.equal((await f.get(thread.id)).worktreeCleaned, false)
  }
})

test('管理页识别旧 t3 目录和无会话目录，批量清理遇到新增改动只跳过受影响的树', async t => {
  const f = await fixture(t)
  const { id, worktreePath, branch } = await createLinked(f)
  await f.request('deleteThread', { threadId: id })
  const old = join(f.trees, '主仓库', 't3-legacy')
  f.git('worktree', 'move', worktreePath, old)
  const other = await createLinked(f, 'agy')
  const rows = await listTrees(f)
  assert.equal(rows.length, 2)
  const legacy = rows.find(r => r.path === old)
  assert.equal(legacy.status, 'clean')
  assert.equal(legacy.threadCount, 0)
  assert(legacy.canClean)
  writeFileSync(join(other.worktreePath, 'new-file'), 'keep')
  const result = await clean(f, rows.map(r => r.id))
  assert.equal(result.removed, 1)
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0].id, rows.find(r => r.path === other.worktreePath).id)
  assert.match(result.failures[0].error, /保留/)
  assert(!existsSync(old))
  assert(f.git('rev-parse', '--verify', 'refs/heads/' + branch))
  assert.equal(readFileSync(join(other.worktreePath, 'new-file'), 'utf8'), 'keep')
  assert(!(await f.get(other.id)).worktreeCleaned)
  const [dirty] = await listTrees(f)
  assert(!dirty.canClean && dirty.status === 'dirty')
  await clean(f, [dirty.id], false)
})

test('不可伪造清理路径、重放扫描或清理运行中、共享、有草稿、锁定和已作为项目打开的工作树', async t => {
  const f = await fixture(t)
  const a = await createLinked(f)
  const [old] = await listTrees(f)
  const [first] = await listTrees(f)
  assert.notEqual(old.id, first.id)
  await clean(f, [], false)
  await clean(f, [first.id, first.id], false)
  await clean(f, [a.worktreePath], false)
  await f.request('cleanWorktrees', { worktreeIds: [first.id], path: f.repo }, false)
  await clean(f, [old.id], false)
  const [eligible] = await listTrees(f)
  await f.start(a.id)
  const call = await f.launched(a.id)
  assert.equal((await clean(f, [eligible.id])).removed, 0)
  await clean(f, [eligible.id], false)
  const blocked = async expected => {
    const [row] = await listTrees(f)
    assert(!row.canClean)
    assert.equal(row.status, expected)
    await clean(f, [row.id], false)
    assert(existsSync(a.worktreePath))
  }
  await blocked('running')
  await f.finish(call)
  const b = await f.create()
  const [beforeShare] = await listTrees(f)
  await f.select(b, a.branch)
  assert.equal((await clean(f, [beforeShare.id])).removed, 0)
  await blocked('shared')
  await f.request('deleteThread', { threadId: b })
  await f.request('saveDraft', { threadId: a.id, draft: '未发送' })
  await blocked('draft')
  await f.request('saveDraft', { threadId: a.id, draft: '' })
  f.git('worktree', 'lock', a.worktreePath)
  await blocked('locked')
  f.git('worktree', 'unlock', a.worktreePath)
  await f.request('openProject', { path: a.worktreePath })
  await blocked('project')
})

test('清理前分支被外部切换时复核失败，清理后分支消失也不会在主目录执行', async t => {
  const f = await fixture(t)
  const a = await createLinked(f)
  const [stale] = await listTrees(f)
  f.git('-C', a.worktreePath, 'switch', '-q', 'dev')
  const failed = await clean(f, [stale.id])
  assert.equal(failed.removed, 0)
  assert.equal((await listTrees(f))[0].status, 'changed')
  f.git('-C', a.worktreePath, 'switch', '-q', a.branch)
  const [current] = await listTrees(f)
  assert.equal((await clean(f, [current.id])).removed, 1)
  f.git('branch', '-D', a.branch)
  await f.start(a.id)
  const state = await f.wait(a.id, row => row.status === 'failed')
  assert.match(state.error, /原本地分支/)
  assert(state.worktreeCleaned)
  assert.equal(f.calls.length, 1)
  assert(!existsSync(a.worktreePath))
  await f.select(a.id, 'main')
  await f.start(a.id)
  const recovered = await f.launched(a.id)
  assert.equal(recovered.project.path, f.repo)
  assert(!recovered.sessionId)
  await f.finish(recovered)
})

test('分叉沿用实际工作树，删除原会话不会删除共享目录', async t => {
  const f = await fixture(t)
  const source = await f.create()
  await f.scope(source)
  await f.start(source)
  const first = await f.launched(source)
  first.onEvent({ type: 'delta', text: '已就绪' })
  await f.finish(first)
  const original = await f.get(source)
  const { threadId } = await f.request('forkThread', { threadId: source, messageId: original.messages.at(-1).id })
  const fork = await f.get(threadId)
  assert.equal(fork.worktreePath, original.worktreePath)
  assert.equal(fork.branch, original.branch)
  assert.notEqual(fork.workspaceId, original.workspaceId)
  assert.equal((await f.get(source)).canDeleteWorktree, false)
  await f.remove(source, false)
  await f.request('deleteThread', { threadId: source })
  await f.start(threadId)
  const next = await f.launched(threadId)
  assert.equal(next.project.path, original.worktreePath)
  assert.match(next.handoff, /已就绪/)
  assert(!next.sessionId)
  await f.finish(next)
})

test('目录缺失或损坏的托管工作树允许在管理页直接清理，同时仍受运行中、锁定与草稿保护', async t => {
  const f = await fixture(t)
  const missingThread = await createLinked(f)
  const brokenThread = await createLinked(f, 'agy')
  const blockedThread = await createLinked(f)
  // 1) Directory deleted on disk (Git prunable)
  rmSync(missingThread.worktreePath, { recursive: true, force: true })
  // 2) Directory exists on disk but .git file deleted (broken checkout)
  rmSync(join(brokenThread.worktreePath, '.git'), { force: true })
  // 3) Missing directory on a locked worktree remains protected
  rmSync(blockedThread.worktreePath, { recursive: true, force: true })
  f.git('worktree', 'lock', blockedThread.worktreePath)

  const rows = await listTrees(f)
  const missingRow = rows.find(r => r.path === missingThread.worktreePath)
  const brokenRow = rows.find(r => r.path === brokenThread.worktreePath)
  const lockedRow = rows.find(r => r.path === blockedThread.worktreePath)
  assert.equal(missingRow.status, 'unavailable')
  assert.equal(missingRow.canClean, true)
  assert.equal(brokenRow.status, 'unavailable')
  assert.equal(brokenRow.canClean, true)
  assert.equal(lockedRow.status, 'locked')
  assert.equal(lockedRow.canClean, false)

  const report = await clean(f, [missingRow.id, brokenRow.id])
  assert.equal(report.removed, 2)
  assert.deepEqual(report.failures, [])
  assert(!existsSync(missingThread.worktreePath))
  assert(!existsSync(brokenThread.worktreePath))
  assert(f.git('rev-parse', '--verify', 'refs/heads/' + missingThread.branch))
  assert(f.git('rev-parse', '--verify', 'refs/heads/' + brokenThread.branch))

  const afterMissing = await f.get(missingThread.id)
  const afterBroken = await f.get(brokenThread.id)
  assert(afterMissing.worktreeCleaned && !afterMissing.worktreeUnavailable)
  assert(afterBroken.worktreeCleaned && !afterBroken.worktreeUnavailable)

  // Resuming the cleaned thread restores the worktree cleanly from the preserved branch.
  await f.start(missingThread.id)
  const resumed = await f.launched(missingThread.id)
  assert.equal(resumed.project.path, missingThread.worktreePath)
  assert(existsSync(missingThread.worktreePath))
  await f.finish(resumed)

  f.git('worktree', 'unlock', blockedThread.worktreePath)
  const [unlocked] = (await listTrees(f)).filter(r => r.path === blockedThread.worktreePath)
  assert.equal(unlocked.status, 'unavailable')
  assert.equal(unlocked.canClean, true)
  assert.equal((await clean(f, [unlocked.id])).removed, 1)
})
