// T3 Code sidebarProjectGrouping, newThreadNoProjectIndex and CommandPaletteProjectItems.
import { sidebarFilter } from './sidebar.js'

const scratch = { id: 'scratch', name: '无项目', scratch: true }

export function newThreadProjects({ projects, threads }, currentId) {
  const recent = new Map()
  for (const thread of threads) {
    if (!recent.has(thread.projectId)) recent.set(thread.projectId, recent.size)
  }
  const rank = project => project.id === currentId ? 0 : project.pinned ? 1 : 2
  const rows = projects.filter(p => !p.unavailable).sort((a, b) =>
    rank(a) - rank(b) || (recent.get(a.id) ?? recent.size) - (recent.get(b.id) ?? recent.size))
  const existing = projects.find(p => p.scratch)
  if (existing && (existing.unavailable || existing.pinned || existing.id === currentId)) return rows
  const regular = rows.filter(p => !p.scratch)
  const pinned = regular.filter(p => p.pinned).length
  regular.splice(Math.min(regular.length, pinned + 1), 0, existing || scratch)
  return regular
}

export function filterProjectRows(projects, currentId, query) {
  const matches = sidebarFilter(query)
  let number = 0
  return projects.flatMap(project => {
    const current = project.id === currentId
    const detail = project.scratch ? '' : [current && '当前', '本地', project.path].filter(Boolean).join(' · ')
    if (!matches([project.name, detail, project.scratch ? 'no project without project none' : 'local'])) return []
    const shortcut = project.scratch ? '⌥⌘N' : ++number <= 9 ? '⌘' + number : ''
    return [{ id: project.id, name: project.name, detail, project, shortcut }]
  })
}
