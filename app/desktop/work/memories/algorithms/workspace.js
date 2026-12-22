import { createHash } from 'node:crypto'
import { isMemoryThreadId } from './citations.js'

export function rolloutFiles(records, files, limits) {
  if (records.length > limits.phase2TopN) throw new Error('记忆整合条数超出上限。')
  const ordered = [...records].sort((a, b) => a.threadId < b.threadId ? -1 : Number(a.threadId > b.threadId))
  const counts = new Map()
  const ids = new Set()
  for (const row of ordered) {
    const threadId = typeof row.threadId === 'string' ? row.threadId.toLowerCase() : ''
    if (!isMemoryThreadId(threadId) || ids.has(threadId)) throw new Error('无效的记忆来源会话。')
    ids.add(threadId)
    const short = threadId.slice(0, limits.rolloutIdChars)
    counts.set(short, (counts.get(short) ?? 0) + 1)
  }

  const entries = {}
  const raw = []
  for (const row of ordered) {
    const threadId = row.threadId.toLowerCase()
    const date = typeof row.sourceUpdatedAt === 'string' && row.sourceUpdatedAt.slice(0, 10)
    const slug = row.rolloutSlug
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(row.sourceUpdatedAt)) ||
        typeof slug !== 'string' || slug.length > limits.maxSlugChars || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      throw new Error('无效的记忆摘要文件名。')
    }
    const short = threadId.slice(0, limits.rolloutIdChars)
    const id = counts.get(short) === 1 ? short : threadId
    const path = files.rollouts + '/' + [date, id.toLowerCase(), slug].join('-') + '.md'
    if (typeof row.rolloutSummary !== 'string' || typeof row.rawMemory !== 'string') throw new Error('无效的记忆内容。')
    const header = 'Thread: ' + threadId + '\nRollout: ' + path + '\n'
    entries[path] = header + '\n' + row.rolloutSummary + '\n'
    raw.push(header + '\n' + row.rawMemory + '\n')
  }
  if (raw.length) entries[files.raw] = raw.join('\n')
  return entries
}

export function memoryFingerprint(entries) {
  const ordered = Object.keys(entries).sort().map(path => [path, entries[path]])
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex')
}

export function memorySnapshotDiff(before, after) {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
  const sections = []
  for (const path of paths) {
    if (before[path] === after[path]) continue
    const lines = ['--- ' + (Object.hasOwn(before, path) ? 'a/' + path : '/dev/null'),
      '+++ ' + (Object.hasOwn(after, path) ? 'b/' + path : '/dev/null')]
    if (Object.hasOwn(before, path)) lines.push(...before[path].trimEnd().split('\n').map(line => '-' + line))
    if (Object.hasOwn(after, path)) lines.push(...after[path].trimEnd().split('\n').map(line => '+' + line))
    sections.push(lines.join('\n'))
  }
  return sections.join('\n\n')
}
