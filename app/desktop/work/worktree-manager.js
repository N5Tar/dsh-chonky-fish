import { sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { locked, reject, WorkError } from './database.js'
import { managedWorktrees, removeUnavailableWorktree, removeWorktree } from './git-worktrees.js'

const stale = '工作树或关联会话已变化，请刷新后重新选择。'
const within = (path, parent) => path === parent || path.startsWith(parent + sep)
const eligible = status => status === 'clean' || status === 'linked' || status === 'unavailable'

// The renderer can only select opaque IDs from the latest inspection. Paths,
// filesystem identities and the owning checkout stay in the work process.
export function worktreeManager({ db, transaction, root, available, bind, checkFree, withProject, release }) {
  const projects = db.prepare('SELECT * FROM project ORDER BY rowid')
  const owners = db.prepare(`SELECT c.*,h.projectId,h.turnId,h.draft <> '' AS hasDraft,
      EXISTS(SELECT 1 FROM turn t WHERE t.threadId=h.id AND t.status IN ${locked}) AS active
    FROM checkout c JOIN thread h ON h.id=c.threadId`)
  const checkoutState = db.prepare('SELECT cleaned FROM checkout WHERE id=?')
  const markCleaned = db.prepare(`UPDATE checkout SET id=?,cleaned=1,device=NULL,inode=NULL WHERE id=? AND cleaned=0`)
  const candidates = new Map()
  let operation, removing, closing = false

  function assertOutsideRemoval(path) {
    if (removing && within(path, removing)) reject('正在清理此工作树，请稍后重试。')
  }

  function inspect(tree, project, target, roots, rows) {
    const linked = rows.filter(row => row.path === tree.path)
    const owner = linked[0]
    const threadCount = linked.length
    let status
    if (roots.some(p => within(p.path, tree.path))) status = 'project'
    else if (linked.some(row => row.active) ||
      // Git can register a new directory before its first turn saves the binding.
      (!owner && rows.some(row => row.active && !row.path && row.mode === 'worktree' && row.projectId === project.id))) status = 'running'
    else if (tree.locked) status = 'locked'
    else if (threadCount > 1 || rows.some(row => row.path && row.path.startsWith(tree.path + sep))) status = 'shared'
    else if (owner && (!owner.turnId || owner.hasDraft)) status = 'draft'
    else if (!target || tree.unavailable) status = 'unavailable'
    else if (!tree.branch) status = 'detached'
    else if (owner && (owner.cleaned || owner.branch !== tree.branch || owner.projectId !== project.id ||
      owner.device !== target.device || owner.inode !== target.inode)) status = 'changed'
    else if (tree.dirty) status = 'dirty'
    else status = owner ? 'linked' : 'clean'
    return { status, threadCount, owner }
  }

  async function list() {
    candidates.clear()
    const found = new Map()
    let skippedProjects = 0
    // Run on demand only. Git bounds parallel status probes within a repository.
    for (const project of projects.all()) {
      if (project.scratch) continue
      if (closing) reject(stale)
      if (!available(project)) { skippedProjects++; continue }
      try {
        const trees = await managedWorktrees(project.path, root)
        if (!available(project)) { skippedProjects++; continue }
        for (const tree of trees) {
          if (!found.has(tree.path)) found.set(tree.path, { project, tree })
        }
      } catch { skippedProjects++ }
    }
    const roots = projects.all(), rows = owners.all(), worktrees = []
    for (const { project, tree } of found.values()) {
      if (!roots.some(p => p.id === project.id)) continue
      let target
      try { if (!tree.unavailable) target = bind(tree.path) } catch { /* Display protected or replaced entries as unavailable. */ }
      const { status, threadCount, owner } = inspect(tree, project, target, roots, rows)
      const id = randomUUID(), canClean = eligible(status)
      if (canClean) candidates.set(id, { project, tree, target, status, checkoutId: owner?.id, turnId: owner?.turnId })
      worktrees.push({ id, projectId: project.id, projectName: project.name, path: tree.path,
        branch: tree.branch, status, threadCount, canClean })
    }
    if (Buffer.byteLength(JSON.stringify(worktrees)) > DESKTOP.work.maxResponseBytes - DESKTOP.work.maxRequestBytes) {
      candidates.clear()
      reject('工作树列表过大，无法载入。')
    }
    return { worktrees, skippedProjects, maxSelection: DESKTOP.work.maxEntries }
  }

  async function cleanOne({ project, tree, target, status: initialStatus, checkoutId, turnId }) {
    const unavailable = initialStatus === 'unavailable'
    function verify(actual) {
      if (closing || actual.path !== tree.path || actual.branch !== tree.branch ||
          !available(project) || (!unavailable && !available(target))) reject(stale)
      const roots = projects.all()
      if (!roots.some(p => p.id === project.id)) reject(stale)
      const { status, owner } = inspect(tree, project, target, roots, owners.all())
      if ((unavailable ? status !== 'unavailable' : !eligible(status)) ||
          checkoutId !== owner?.id || turnId !== owner?.turnId) reject(stale)
      if (target && available(target)) checkFree(target)
      return owner
    }
    removing = tree.path
    try {
      const owner = verify(tree)
      if (owner) await release?.(owner.threadId)
      if (unavailable) await removeUnavailableWorktree(project.path, tree.path, root, verify)
      else await removeWorktree(project.path, tree.path, verify)
      if (checkoutId) transaction(() => {
        const row = checkoutState.get(checkoutId)
        if (!row) reject(stale)
        if (!row.cleaned && !markCleaned.run(randomUUID(), checkoutId).changes) reject(stale)
      })
    } finally { removing = null }
  }

  async function clean(ids) {
    const selected = ids.map(id => candidates.get(id))
    candidates.clear()
    if (!selected.every(Boolean)) reject(stale)
    let removed = 0
    const failures = []
    for (const [index, entry] of selected.entries()) {
      if (closing) break
      try {
        await withProject(entry.project.id, () => cleanOne(entry), { path: entry.tree.path, exclusive: true })
        removed++
      } catch (error) {
        failures.push({ id: ids[index], error: error instanceof WorkError ? error.message : '未能清理工作树，请检查 Git 状态。' })
      }
    }
    return { removed, failures }
  }

  function run(action) {
    if (operation || closing) reject('正在检查或清理工作树，请稍后重试。')
    operation = action().finally(() => { operation = null })
    return operation
  }

  return { list: () => run(list), clean: ids => run(() => clean(ids)), assertOutsideRemoval,
    close() { closing = true; return operation } }
}
