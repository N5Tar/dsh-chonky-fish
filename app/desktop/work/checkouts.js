import { draftSummary } from './algorithms/composer.js'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { locked, now, reject, WorkError } from './database.js'
import { bindProject, checkDestinationPath, projectsOverlap } from './project.js'
import { checkWorktree, createWorktree, gitWorktrees, removeWorktree, renameWorktreeBranch, restoreWorktree, switchBranch } from './git-worktrees.js'
import { worktreeManager } from './worktree-manager.js'

const unavailable = '工作树已移动、被替换或不再属于当前项目。'
const changed = '工作区已变化，请核对当前会话。'
const pendingTree = row => row?.mode === 'worktree' && !row.path
const directoryOf = (project, row) => row?.path
  ? { ...project, name: basename(row.path), path: row.path, device: row.device, inode: row.inode }
  : project
const inside = (path, root) => path === root || path.startsWith(root + '/')

// Project ownership stays fixed. The selected checkout, not the sidebar's
// project id, determines both the CLI cwd and which other turns conflict.
export function checkouts({ db, transaction, directory, policy, available, push, runner, generators }) {
  const root = join(dirname(realpathSync.native(directory)), DESKTOP.files.worktrees)
  const project = db.prepare('SELECT * FROM project WHERE id=?')
  const thread = db.prepare('SELECT * FROM thread WHERE id=?')
  const checkout = db.prepare('SELECT * FROM checkout WHERE threadId=?')
  const running = db.prepare(`SELECT DISTINCT h.projectId,h.id,t.status FROM thread h JOIN turn t ON h.id=t.threadId WHERE t.status IN ${locked}`)
  const busy = new Map(), reads = new Map()
  const manager = worktreeManager({ db, transaction, root, available, bind, checkFree, withProject, release: runner?.release })
  function resolve(id) {
    const item = project.get(id)
    if (!item || !available(item)) reject('项目目录已变化，无法发送。')
    return item
  }
  function bind(path) {
    try { return bindProject(path, policy) } catch { reject(unavailable) }
  }
  function checkFree(target, except) {
    for (const active of running.all()) {
      if (active.id === except) continue
      const row = checkout.get(active.id)
      if (pendingTree(row) || row?.cleaned) continue
      const other = directoryOf(project.get(active.projectId), row)
      if (!available(other) || projectsOverlap(target, other)) reject('此目录或关联目录仍有工作在进行或待核实。')
    }
  }

  function save(id, plan, binding) {
    if (binding) manager.assertOutsideRemoval(binding.path)
    const previous = checkout.get(id)
    if ((previous?.path ?? null) !== (binding?.path ?? null)) {
      // Never resume a process pinned to a different cwd. Keep the account
      // check and pass the visible conversation through the normal handoff.
      db.prepare("UPDATE providerSession SET sessionId='',seenSeq=0 WHERE threadId=?").run(id)
      db.prepare('DELETE FROM contextUsage WHERE threadId=?').run(id)
    }
    db.prepare(`INSERT OR REPLACE INTO checkout(threadId,id,mode,branch,isRemote,startFromOrigin,path,device,inode)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, randomUUID(), plan.envMode, plan.branch || '', Number(!!plan.isRemote),
      Number(!!plan.startFromOrigin), binding?.path ?? null, binding?.device ?? null, binding?.inode ?? null)
    db.prepare('UPDATE thread SET updatedAt=? WHERE id=?').run(now(), id)
  }

  const shared = db.prepare(`SELECT path FROM checkout WHERE threadId<>? AND path IS NOT NULL
    UNION ALL SELECT path FROM project`)
  const all = db.prepare('SELECT * FROM checkout')

  function projectThreads(projects) {
    // A streamed turn produces many snapshots. Read checkout ownership once
    // per snapshot and validate a shared directory only once per identity.
    const rows = all.all()
    const byThread = new Map(rows.map(row => [row.threadId, row]))
    const paths = [...projects, ...rows.filter(row => row.path)]
    const valid = new Map()
    return item => {
      const row = byThread.get(item.id)
      if (!row) return {}
      const key = JSON.stringify([row.path, row.device, row.inode])
      if (row.path && !row.cleaned && !valid.has(key)) valid.set(key, available(directoryOf({}, row)))
      const missing = !!row.path && !row.cleaned && !valid.get(key)
      return { workspaceId: row.id, envMode: row.mode, branch: row.branch, isRemote: !!row.isRemote,
        startFromOrigin: !pendingTree(row) || !!row.startFromOrigin, worktreePath: row.path, worktreeUnavailable: missing,
        worktreeCleaned: !!row.cleaned,
        preparingWorktree: (pendingTree(row) || !!row.cleaned) && item.status === 'starting',
        canDeleteWorktree: !!row.path && !row.cleaned && !missing && !paths.some(other => other !== row && inside(other.path, row.path)) }
    }
  }

  function assertReady(id) {
    if (busy.has(id)) reject('项目正在更新工作区，请稍后重试。')
  }

  function plan(item, expected) {
    assertReady(item.projectId)
    const base = resolve(item.projectId)
    const row = checkout.get(item.id)
    if (expected !== undefined && expected !== row?.id) reject(changed)
    if (running.all().some(t => t.id === item.id && t.status !== 'background')) reject('此会话仍有工作在进行或待核实。')
    const target = directoryOf(base, row)
    manager.assertOutsideRemoval(target.path)
    if (row?.path && !row.cleaned && !available(target)) reject(unavailable)
    if (!pendingTree(row) && !row?.cleaned) checkFree(target, item.id)
    return { base, target, row, first: !item.turnId }
  }

  async function provision(task, signal) {
    const { base, row, first } = task.plan
    const stop = new AbortController()
    let proposed
    try {
      const created = row.cleaned ? await restoreWorktree(base.path, row.path, row.branch, root, {
        signal,
        beforeCreate(path) {
          if (!available(base) || checkout.get(task.threadId)?.id !== row.id) reject(changed)
          try { checkDestinationPath(path, policy) } catch { reject(unavailable) }
        },
      }) : await createWorktree(base.path, {
        baseRef: row.branch, isRemote: !!row.isRemote, startFromOrigin: !!row.startFromOrigin, signal,
        beforeCreate(path) {
          try { checkDestinationPath(path, policy) } catch { reject('工作树存放目录不可用。') }
          if (first && (generators?.hasWriter() || task.provider === 'codex' && runner.branchName)) {
            const generate = generators?.branch || runner.branchName
            proposed = generate({ projectId: task.projectId, instanceId: task.instanceId, cwd: base.path, text: draftSummary(task.text),
              signal: AbortSignal.any([stop.signal, signal]) }).catch(() => null)
          }
        },
      }, root)
      const binding = bind(created.path)
      const name = await proposed
      if (name && !signal.aborted && available(base) && available(binding)) {
        try {
          const renamed = await renameWorktreeBranch(base.path, created.path, created.branch, name)
          created.branch = renamed.branch
        } catch { task.branchWarning = true }
      } else if (proposed && !signal.aborted) task.branchWarning = true
      const actual = await checkWorktree(base.path, created.path)
      if (actual.branch !== created.branch) reject(changed)
      // Keep a successfully created tree bound even if the user cancelled
      // while the branch name was being generated. Retry must not fork again.
      transaction(() => {
        if (checkout.get(task.threadId)?.id !== row.id || !available(base) || !available(binding)) reject(changed)
        save(task.threadId, { envMode: 'local', branch: created.branch }, binding)
        const notice = text => db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
          VALUES(?,?,?,'notice','',?,'')`).run(randomUUID(), task.threadId, task.turnId, text)
        if (task.branchWarning) notice('工作树分支未能自动命名，保留了临时名称。')
        if (created.submoduleWarning) notice('工作树的子模块未能全部检出，请检查子模块状态。')
      })
      task.project = directoryOf(base, binding)
      push()
    } finally {
      stop.abort()
      await proposed
    }
  }

  // Called after accepting the first message. Git I/O never holds the SQLite
  // write transaction. A failed or interrupted checkout cannot launch a CLI.
  async function prepare(task) {
    const { base, row } = task.plan
    const signal = task.controller.signal
    signal.throwIfAborted()
    if (!available(base)) reject('项目目录已变化，未启动执行器。')
    if (pendingTree(row) || row?.cleaned) {
      await provision(task, signal)
    } else if (row?.path) {
      const actual = await checkWorktree(base.path, row.path)
      if (actual.branch !== row.branch) {
        transaction(() => db.prepare('UPDATE checkout SET branch=? WHERE path=? AND cleaned=0').run(actual.branch || '', row.path))
        push()
      }
    }
    signal.throwIfAborted()
    if (!available(base) || !available(task.project)) reject(unavailable)
    checkFree(task.project, task.threadId)
  }

  async function refs(projectId) {
    const base = resolve(projectId)
    if (!reads.has(projectId)) {
      reads.set(projectId, gitWorktrees(base.path).finally(() => reads.delete(projectId)))
    }
    const git = await reads.get(projectId)
    if (!available(base)) reject(changed)
    if (Buffer.byteLength(JSON.stringify(git)) > DESKTOP.work.maxResponseBytes - DESKTOP.work.maxRequestBytes) {
      reject('仓库分支过多，无法加载列表。')
    }
    return { git }
  }

  async function change(request) {
    const { threadId: id, type, branch, projectId } = request
    const item = thread.get(id)
    if (!item || item.projectId !== projectId || running.all().some(t => t.id === id)) reject(changed)
    const base = resolve(projectId)
    const previous = checkout.get(id)
    let next, binding, source
    if (type === 'setWorkspace') {
      if (item.turnId) reject('首条消息发送后，工作区选择已锁定。')
      if (request.envMode === 'worktree') {
        if (request.previousThreadId) reject(changed)
        const git = await gitWorktrees(base.path)
        const ref = git.refs.find(r => r.name === branch && r.isRemote === request.isRemote)
        if (!ref) reject('找不到工作树的起始分支。')
        next = request
      } else if (request.previousThreadId) {
        const previousThread = thread.get(request.previousThreadId)
        source = checkout.get(request.previousThreadId)
        if (previousThread?.projectId !== projectId || !source?.path || source.cleaned || !available(directoryOf(base, source))) reject(unavailable)
        const actual = await checkWorktree(base.path, source.path)
        binding = directoryOf(base, source)
        next = { envMode: 'local', branch: actual.branch }
      } else next = { envMode: 'local' }
    } else if (previous?.path && (previous.cleaned || !available(directoryOf(base, previous)))) {
      // Only the user can select another registered checkout. Never run a
      // switch in a vanished directory or in its replacement.
      if (request.create || request.isRemote || !branch) reject(unavailable)
      const git = await gitWorktrees(base.path)
      const target = git.worktrees.find(tree => tree.branch === branch && tree.path !== previous.path)
      if (!target || (await checkWorktree(base.path, target.path)).branch !== branch) reject(unavailable)
      if (target.path !== base.path) binding = bind(target.path)
      next = { envMode: 'local', branch }
    } else {
      if ((pendingTree(previous) && !item.turnId) || !branch) reject('请先选择工作树的起始分支。')
      const actual = await switchBranch(base.path, previous?.path, {
        branch, create: request.create, isRemote: request.isRemote,
        beforeSwitch(path) {
          manager.assertOutsideRemoval(path)
          if (!available(base) || (path !== base.path && (path !== previous?.path || !available(directoryOf(base, previous))))) reject(changed)
          checkFree(bind(path))
        },
      })
      if (actual.path !== base.path) binding = bind(actual.path)
      next = { envMode: 'local', branch: actual.branch }
    }
    transaction(() => {
      if (!available(base) || (binding && !available(binding)) || thread.get(id)?.projectId !== projectId ||
          checkout.get(id)?.id !== previous?.id || (source && checkout.get(source.threadId)?.id !== source.id)) reject(changed)
      save(id, next, binding)
      if (type === 'switchBranch') {
        db.prepare(`UPDATE checkout SET branch=? WHERE path IS ? AND mode='local' AND cleaned=0
          AND threadId IN (SELECT id FROM thread WHERE projectId=?)`).run(next.branch || '', binding?.path ?? null, projectId)
      }
    })
    return { threadId: id }
  }

  async function remove(request) {
    const { threadId: id, expectedWorkspaceId } = request
    const item = thread.get(id), row = checkout.get(id)
    if (!item || !row?.path || row.cleaned || row.id !== expectedWorkspaceId || shared.all(id).some(other => inside(other.path, row.path))) reject(changed)
    const base = resolve(item.projectId)
    const target = directoryOf(base, row)
    if (!available(target)) reject(unavailable)
    checkFree(target)
    let warning
    try {
      await removeWorktree(base.path, row.path, () => {
        if (!available(base) || !available(target) || shared.all(id).some(other => inside(other.path, row.path))) reject(changed)
        checkFree(target)
      })
    }
    catch (error) { warning = error instanceof WorkError ? error.message : '无法移除工作树，已保留目录。' }
    transaction(() => db.prepare('DELETE FROM thread WHERE id=?').run(id))
    return { warning }
  }

  function withProject(id, run) {
    if (!id) reject(changed)
    assertReady(id)
    const done = run().finally(() => busy.delete(id))
    busy.set(id, done)
    return done
  }

  function update(request) {
    const id = request.projectId ?? thread.get(request.threadId)?.projectId
    return withProject(id, () => request.type === 'deleteThread' ? remove(request) : change(request))
  }

  // Bind every details request to a host-owned directory. Unsaved drafts
  // have no database row and may only target their selected project root.
  function detailsContext({ projectId, threadId, workspaceId }, write = false) {
    const base = resolve(projectId)
    const item = thread.get(threadId)
    const row = checkout.get(threadId)
    if ((item && item.projectId !== projectId) || (row?.id || '') !== workspaceId || row?.cleaned) reject(changed)
    const target = directoryOf(base, row)
    if (!available(target)) reject(unavailable)
    manager.assertOutsideRemoval(target.path)
    if (write) {
      assertReady(projectId)
      if (pendingTree(row)) reject('请先创建工作树，或在当前工作副本中操作。')
      checkFree(target)
    }
    return { projectId, threadId, base: base.path, cwd: target.path, tree: !!row?.path, item }
  }

  return { plan, prepare, projectThreads, refs, update, assertReady, manager, detailsContext, withProject,
    close: () => Promise.allSettled([manager.close(), ...busy.values(), ...reads.values()]) }
}
