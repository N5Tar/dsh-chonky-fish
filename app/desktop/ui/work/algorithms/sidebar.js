// T3 Code projectIdentity / projectMonogram. Project case and Unicode width
// don't change the color. A CJK character fills the tile on its own.
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const glyphs = word => Array.from(segmenter.segment(word), item => item.segment)
const initial = glyph => glyphs(glyph.toUpperCase())[0]
const fold = text => text.normalize('NFKC').toLocaleLowerCase('en-US').trim()
const colors = ['gray','red','orange','amber','yellow','lime','green','emerald','teal','cyan','sky','blue','indigo','violet','purple','fuchsia','pink','rose']

export function projectIdentity(name) {
  let index = 0
  for (const c of fold(name) || 'project') index = (index * 31 + c.codePointAt(0)) % colors.length
  const color = colors[index]
  const words = name.normalize('NFKC').match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)
  if (!words) return { color, text: 'PR' }
  const letters = glyphs(words[0]), first = letters[0]
  if (/^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u.test(first)) return { color, text: first }
  const second = letters.slice(1).find(c => /\p{N}/u.test(c)) ||
    (words.length > 1 ? glyphs(words.at(-1))[0] : letters.at(-1))
  return { color, text: initial(first) + initial(second) }
}

export function sidebarTime(timestamp, running, now) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(timestamp)) / 1000))
  if (!Number.isFinite(seconds)) return ''
  if (seconds < 60) return running ? seconds + ' 秒' : '刚刚'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes + ' 分钟'
  const hours = Math.floor(minutes / 60)
  if (running) return hours + ' 小时' + (minutes % 60 ? ' ' + minutes % 60 + ' 分' : '')
  if (hours < 24) return hours + ' 小时'
  return Math.floor(hours / 24) + ' 天'
}

export function sidebarFilter(query) {
  const terms = Array.from(fold(query).matchAll(/"([^"]+)"|(\S+)/g), match => match[1] || match[2])
  return parts => {
    if (!terms.length) return true
    const haystack = fold(parts.filter(Boolean).join('\n'))
    return terms.every(term => haystack.includes(term))
  }
}

// Prioritize time-sensitive work above idle history:
// drafts -> attention (waiting / unread / failed / unknown) -> running -> active -> settled.
export function sidebarSections(view, scope, query) {
  const { state, drafts } = view
  const projects = new Map(state.projects.map(p => [p.id, p]))
  const match = sidebarFilter(query)
  const sections = { drafts: [], attention: [], running: [], active: [], settled: [] }
  const add = (item, section) => {
    const project = projects.get(item.projectId)
    if (!project || (scope.size && !scope.has(project.id))) return
    if (!match([item.title, project.name, project.path, state.deviceName, item.branch, item.worktreePath, item.provider])) return
    const time = section === 'running' ? (item.startedAt || item.updatedAt) : section === 'settled' ? item.settledAt : item.updatedAt
    sections[section].push({ item, project, time, section })
  }
  for (const draft of drafts) add(draft, 'drafts')
  for (const thread of state.threads) {
    if (thread.isDraft) continue
    const working = ['starting', 'running', 'cancelling'].includes(thread.status) || (thread.status !== 'waiting' && !!thread.backgroundWaiting)
    const needsAttention = thread.status === 'waiting' || (thread.status === 'completed' && !!thread.unread) ||
      ['failed', 'unknown'].includes(thread.status)
    const section = working ? 'running' : thread.settledAt ? 'settled' : needsAttention ? 'attention' : 'active'
    add(thread, section)
  }
  for (const list of [sections.running, sections.settled]) {
    list.sort((a,b) => (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0))
  }
  return sections
}
