import { DESKTOP } from '../../../core/contracts/spec.js'
import { reject } from '../../desktop/work/database.js'
import { gitDetails } from './git.js'

// Use the desktop store's project and thread binding, including unsaved drafts.
// No project script hooks, editor commands, server scans or Git writes.
export function createDetails({ db, workspaces, enabled }) {
  const usage = new Map()
  const project = db.prepare('SELECT scratch, path FROM project WHERE id=?')
  let reads = 0, closed = false
  function check() {
    if (closed || !enabled()) reject('会话详情插件未启用。')
  }
  async function handle(request) {
    check()
    const { input, threadId, projectId } = request
    const { action } = input
    if (action === 'shortcuts') return { scripts: [] }
    if (action === 'runtime') return { jobs: [], servers: [] }
    if (!['info', 'patch'].includes(action) || input.repository != null ||
        (input.ref != null && input.ref !== 'HEAD')) reject('Windows 仅可查看当前项目的 Git 改动。')
    if (reads >= DESKTOP.work.maxParallelReads) reject('正在读取项目，请稍后再试。')
    const selected = project.get(projectId)
    const info = { scripts: [], usage: usage.get(threadId) }
    if (selected?.scratch && action === 'info' && !request.workspaceId) return { ...info, cwd: selected.path }
    const { cwd, tree } = workspaces.detailsContext(request)
    if (tree || selected?.scratch) {
      if (action === 'info') return { ...info, cwd }
      reject('仅项目主目录支持 Git 预览。')
    }
    reads++
    try {
      const result = await gitDetails(cwd, input)
      check()
      if (workspaces.detailsContext(request).cwd !== cwd) reject('项目目录已变化，请刷新。')
      if (action === 'patch') {
        if (result.gitError) reject('无法读取改动，请刷新项目后重试。')
        return result
      }
      return { ...result, cwd, ...info }
    } finally { reads-- }
  }
  return {
    handle, created() {}, settled() {},
    record(id, value) {
      if (!closed && enabled()) usage.set(id, { ...usage.get(id), ...value })
    },
    removed(ids) { for (const id of ids) usage.delete(id) },
    close() { closed = true; usage.clear() },
  }
}
