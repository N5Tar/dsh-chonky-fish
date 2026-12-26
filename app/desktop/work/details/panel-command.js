import { reject } from '../database.js'
import { redactSecrets } from '../memories/algorithms/redact.js'

const fields = ['name', 'command', 'icon', 'shortcut']
const summary = ({ id, name, finished, code }) => ({ id, name, finished, code })

export function panelCommand(scripts, ctx, command, args) {
  const keys = Object.keys(args)
  const editing = command === 'scripts.create' || command === 'scripts.update'
  const needsId = !['scripts.list', 'jobs.list', 'scripts.create'].includes(command)
  const allowed = editing ? [...fields] : []
  if (needsId) allowed.push('id')
  if (keys.some(key => !allowed.includes(key) || typeof args[key] !== 'string') ||
      (needsId && !args.id) || (editing && !keys.some(key => fields.includes(key)))) reject('面板参数无效，请查看 guide。')
  if (command === 'jobs.list') return scripts.scoped(ctx.threadId).map(summary)
  if (command === 'jobs.logs') {
    const job = scripts.scoped(ctx.threadId).find(item => item.id === args.id)
    if (!job) reject('本会话没有该任务。')
    return { ...summary(job), log: redactSecrets(job.log) }
  }
  if (command === 'jobs.stop') return scripts.handle(ctx, { action: 'stopJob', id: args.id })
  const items = scripts.list(ctx.projectId)
  if (command === 'scripts.list') return items.map(({ id, name, command, icon, shortcut, runOnWorktreeCreate, runOnSettle }) =>
    ({ id, name, command: redactSecrets(command), icon, shortcut, runOnWorktreeCreate, runOnSettle }))
  const existing = needsId ? items.find(script => script.id === args.id) : null
  if (needsId && !existing) reject('当前项目没有该脚本。')
  if (command === 'scripts.run') return scripts.handle(ctx, { action: 'run', id: args.id })
  if (command === 'scripts.delete') return scripts.handle(ctx, { action: 'deleteScript', id: args.id })
  if (!editing) reject('未知面板操作。')
  if (existing && (existing.runOnWorktreeCreate || existing.runOnSettle)) reject('请在面板中编辑自动执行脚本。')
  return scripts.handle(ctx, { action: 'saveScript', script: { ...existing, ...args } })
}
