// T3 Code presentPendingBackgroundWork / backgroundWorkNowItem.
const names = { subagent: '子智能体', command: '命令', monitor: '监控任务', background_task: '后台任务' }
const kinds = Object.keys(names)
export function presentBackground(thread) {
  if (!thread?.background?.length) return null
  const rows = thread.background.toSorted((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind))
  const only = rows.length === 1 ? rows[0] : null
  const newest = rows.filter(t => t.progress).sort((a, b) => b.updatedAt - a.updatedAt)[0]
  const groups = kinds.map(kind => {
    const count = rows.filter(t => t.kind === kind).length
    return count ? count + (kind === 'command' ? ' 条' : ' 个') + names[kind] : ''
  }).filter(Boolean)
  const label = only ? only.label || names[only.kind] : groups.join('、')
  const title = (thread.backgroundWaiting ? '等待' : '运行中') + ' · ' + label
  const description = only ? only.progress : newest ? newest.label + ' · ' + newest.progress :
    rows.map(t => t.label).join('，')
  return { rows, title, description, startedAt: only?.startedAt,
    command: rows.every(task => task.kind !== 'subagent') }
}
