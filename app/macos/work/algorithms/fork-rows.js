import { driverOf, providerNames } from '../../../desktop/work/algorithms/provider-settings.js'
import { selectedOption } from '../model-options.js'

function endpoint(state, selection) {
  const driver = driverOf(selection.provider)
  const info = state.providers?.[selection.provider]
  const name = info?.name || providerNames[driver] || selection.provider
  const label = selection.model ? selectedOption(state, selection).name : name
  return { driver, label, name }
}

// T3 ProjectionStore.buildVisibleTurnItems: inherited prefix, synthetic
// marker, then local rows. Keep the database cursor on real messages.
export function forkRows(rows, thread, state) {
  if (!thread?.forkedFrom || !rows.length) return rows
  const byId = new Map(state.threads.map(item => [item.id, item]))
  const boundaries = new Map()
  const seen = new Set()
  for (let child = thread; child?.forkedFrom && !seen.has(child.id);) {
    seen.add(child.id)
    const { threadId, turnId } = child.forkedFrom
    if (!boundaries.has(turnId)) boundaries.set(turnId, [])
    boundaries.get(turnId).push({ role: 'fork', id: 'fork/' + child.id, source: threadId })
    child = byId.get(threadId)
  }

  // Walk backwards so a folded or multi-part reply gets exactly one marker
  // after its last visible row. Earlier pages may not be loaded yet.
  const result = []
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]
    const markers = boundaries.get(row.turnId)
    if (markers) {
      result.push(...markers)
      boundaries.delete(row.turnId)
    }
    result.push(row)
    if (row.forkHandoff) {
      const from = endpoint(state, row.forkHandoff.from), to = endpoint(state, row.forkHandoff.to)
      result.push({ role: 'fork-handoff', id: 'handoff/' + row.id, from, to })
    }
  }
  return result.reverse()
}
