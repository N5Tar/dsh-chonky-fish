import { decodeDraft, fileName } from './composer.js'

const kinds = new Set(['read', 'search', 'command', 'list', 'edit', 'web', 'computer', 'mcp', 'tool'])
const identifier = /^[\w.-]+(?: · [\w.-]+)?$/u

export function measuredDuration(duration, start, end, status) {
  if (duration != null || start == null || !['completed', 'failed', 'cancelled'].includes(status)) return duration
  return end >= start ? end - start : null
}

function toolName({ kind, title, summary }) {
  if (!kinds.has(kind)) return
  if (kind === 'mcp') return identifier.test(summary) ? 'MCP · ' + summary : 'MCP'
  if (kind !== 'tool') return kind
  if (title.startsWith('JEV ·')) return 'JEV'
  if (title === '生成图片') return 'imageGeneration'
  if (title === '调用工具') return identifier.test(summary) ? summary : kind
}

// Accept a file read or a simple shell reader, never arbitrary mentions in output.
function skillReads({ kind, summary, status }) {
  if (status !== 'completed' || !summary || !/SKILL\.md/i.test(summary)) return []
  if (kind === 'read') return summary.split('、')
  if (kind !== 'command') return []
  const paths = []
  for (const match of summary.matchAll(/(?:^|[;&|\n"'])\s*(?:Get-Content|cat|type)\s+(?:(?:-Raw|-LiteralPath|-Path|-Encoding\s+\w+)\s+)*["']?([^"';|\r\n]*?[\\/]SKILL\.md)(?=["'\s;&|]|$)/gi)) paths.push(match[1])
  return paths
}

export function monitorCalls(steps, drafts) {
  const tools = new Map(), skills = new Map()
  function use(name, turnId) {
    if (!name || name === '.' || name === '..') return
    if (!skills.has(name)) skills.set(name, new Set())
    skills.get(name).add(turnId)
  }
  for (const step of steps) {
    const name = toolName(step)
    if (!name) continue
    if (!tools.has(name)) tools.set(name, { name, count: 0, timed: 0, total: 0 })
    const row = tools.get(name)
    row.count++
    if (step.durationMs != null) {
      row.total += step.durationMs
      row.timed++
    }
    for (const path of skillReads(step)) {
      const match = /(?:^|[\\/])([^\\/]+)[\\/]SKILL\.md$/i.exec(path.trim())
      if (match) use(match[1], step.turnId)
    }
  }
  for (const { turnId, text } of drafts) {
    for (const file of decodeDraft(text).files) if (file.kind === 'skill') use(fileName(file), turnId)
  }
  return {
    tools: Array.from(tools.values(), row => ({ ...row, total: row.timed ? row.total : null,
      average: row.timed ? row.total / row.timed : null })),
    skills: Array.from(skills, ([name, turns]) => ({ name, count: turns.size })),
  }
}
