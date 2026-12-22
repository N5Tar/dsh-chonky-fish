import { splitVisualBlocks } from '../markdown/algorithms/visual-blocks.js'
import { findTerminalTurnFoldAssistantIndex, selectRetainedTurnFoldAssistantIds } from './turn-fold-replies.ts'

const exploratory = new Set(['read', 'search', 'list'])

// T3's orchestrationTimingCopy.formatDuration, with Chinese units.
export function duration(ms) {
  if (ms < 1000) return Math.max(1, ms) + ' 毫秒'
  if (ms < 10000) return Math.round(ms / 100) / 10 + ' 秒'
  const total = Math.round(ms / 1000)
  if (total < 60) return total + ' 秒'
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  if (!hours) return minutes + ' 分 ' + seconds + ' 秒'
  if (minutes) return hours + ' 小时 ' + minutes + ' 分 ' + seconds + ' 秒'
  return hours + ' 小时' + (seconds ? ' ' + seconds + ' 秒' : '')
}

function foldLabel(turn, steer, next) {
  // The first label covers the entire run, including later steers.
  const start = steer ? steer.steeredAt : turn.startedAt
  const end = steer && next ? next.steeredAt : turn.completedAt
  const elapsed = Date.parse(end) - Date.parse(start)
  if (!Number.isFinite(elapsed) || elapsed < 0) return steer ? '继续工作' : '工作过程'
  return (steer ? '继续工作了 ' : '工作了 ') + duration(elapsed)
}

function replyEntries(row) {
  if (row.role === 'assistant') {
    return { kind: 'assistant', id: row.id, text: row.text, phase: row.phase,
      delivery: row.phase === 'async' ? 'async' : undefined }
  }
  if (row.role === 'user') return { kind: 'steer' }
  if (row.role !== 'activity') return { kind: 'work' }
  return row.steps.map(step => {
    if (!step.kind) return { kind: 'interactive-pause' }
    if (step.kind === 'reasoning') return { kind: 'reasoning' }
    return { kind: 'work', toolName: ['tool', 'mcp'].includes(step.kind) ? step.summary : undefined }
  })
}

function hiddenRows(rows) {
  const entries = rows.flatMap(replyEntries)
  const terminal = entries[findTerminalTurnFoldAssistantIndex(entries)]
  const retained = selectRetainedTurnFoldAssistantIds(entries)
  return new Set(rows.filter(row => {
    if (row.role === 'assistant') {
      return row.id !== terminal?.id && !retained.has(row.id) && !splitVisualBlocks(row.text)
    }
    if (row.role === 'activity') return row.steps.every(step =>
      step.kind && step.status !== 'running' && (step.status !== 'failed' || exploratory.has(step.kind)))
    if (row.role === 'agents') return row.agents.every(agent => agent.status === 'completed')
    return row.role === 'diff'
  }))
}

// As in T3's deriveTurnFolds, decide which replies survive across the whole
// turn, then give each segment following a steer its own disclosure.
function appendTurn(result, rows, turn, open) {
  const hidden = hiddenRows(rows)
  let index = 0
  while (index < rows.length) {
    let steer
    if (rows[index].role === 'user') {
      if (index > 0 || rows[index].steeredAt) steer = rows[index]
      result.push(rows[index++])
    }
    const start = index
    while (index < rows.length && rows[index].role !== 'user') index++
    const segment = rows.slice(start, index)
    if (!segment.some(row => hidden.has(row))) {
      result.push(...segment)
      continue
    }
    const id = 'turn-fold/' + rows[0].turnId + (steer ? '/' + steer.id : '')
    const expanded = open.get(id) === true
    result.push({ role: 'turn-fold', id, expanded, text: foldLabel(turn, steer, rows[index]) })
    for (const row of segment) if (expanded || !hidden.has(row)) result.push(row)
  }
}

export function foldTurns(rows, completedTurns, open) {
  if (!completedTurns) return rows
  const result = []
  for (let index = 0; index < rows.length;) {
    const start = index
    const { turnId } = rows[index++]
    const turn = completedTurns[turnId]
    if (!turn) {
      result.push(rows[start])
      continue
    }
    while (index < rows.length && rows[index].turnId === turnId) index++
    appendTurn(result, rows.slice(start, index), turn, open)
  }
  return result
}
