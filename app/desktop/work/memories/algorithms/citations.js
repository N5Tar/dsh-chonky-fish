const tag = 'fish-mem-citation'
const opening = '<' + tag + '>'
const closing = '</' + tag + '>'
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function fencedLines(lines) {
  const fenced = new Array(lines.length).fill(false)
  let fence = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (!fence) {
      const openingFence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      if (openingFence && !(openingFence[1][0] === '`' && openingFence[2].includes('`'))) {
        fence = { character: openingFence[1][0], length: openingFence[1].length }
        fenced[index] = true
      }
      continue
    }
    fenced[index] = true
    const close = new RegExp('^ {0,3}' + (fence.character === '`' ? '`' : '~') +
      '{' + fence.length + ',}[ \\t]*$')
    if (close.test(line)) fence = null
  }
  return fenced
}

export function isMemoryThreadId(value) {
  return typeof value === 'string' && uuid.test(value)
}

export function isRolloutFileName(name) {
  return /^[a-z0-9][a-z0-9-]*\.md$/.test(name)
}

export function isMemoryMarkdown(path, files) {
  if (typeof path !== 'string') return false
  if ([files.index, files.summary, files.raw].includes(path)) return true
  const [directory, name, ...rest] = path.split('/')
  return directory === files.rollouts && rest.length === 0 && isRolloutFileName(name)
}

export function parseMemoryCitations(text, files, { maxCitations, maxCitationNoteChars }, { streaming = false } = {}) {
  const lines = text.trimEnd().split(/\r?\n/)
  const fenced = fencedLines(lines)
  const start = lines.findLastIndex((line, index) => !fenced[index] && line.trim() === opening)
  if (start < 0) {
    const last = lines.at(-1).trim()
    if (!fenced.at(-1) && streaming && last.startsWith('<fish-mem-') && opening.startsWith(last)) {
      return { text: lines.slice(0, -1).join('\n').trimEnd(), entries: [], threadIds: [] }
    }
    return { text, entries: [], threadIds: [] }
  }

  const end = lines.findIndex((line, index) => index > start && !fenced[index] && line.trim() === closing)
  if (end !== lines.length - 1 && !(streaming && end < 0)) return { text, entries: [], threadIds: [] }
  const result = { text: lines.slice(0, start).join('\n').trimEnd(), entries: [], threadIds: [] }
  if (end < 0) return result

  const body = lines.slice(start + 1, end).join('\n').trim()
  const sections = /^<citation_entries>\s*\n?([\s\S]*?)<\/citation_entries>\s*<thread_ids>\s*\n?([\s\S]*?)<\/thread_ids>$/.exec(body)
  if (!sections) return result
  const locations = new Set()
  for (const line of sections[1].split('\n')) {
    const entry = /^([^:|]+):([1-9]\d*)-([1-9]\d*)\|note=(.+)$/.exec(line.trim())
    if (!entry || !isMemoryMarkdown(entry[1], files)) continue
    const [, path, first, last, rawNote] = entry
    const startLine = Number(first), endLine = Number(last)
    if (!Number.isSafeInteger(endLine) || startLine > endLine) continue
    const location = path + ':' + first + '-' + last
    if (locations.has(location)) continue
    const note = rawNote.trim().replace(/^\[|\]$/g, '').slice(0, maxCitationNoteChars)
    result.entries.push({ path, startLine, endLine, note })
    if (result.entries.length >= maxCitations) break
    locations.add(location)
  }
  if (result.entries.length) {
    const ids = sections[2].split('\n').map(line => line.trim().toLowerCase()).filter(isMemoryThreadId)
    result.threadIds = [...new Set(ids)].slice(0, maxCitations)
  }
  return result
}
