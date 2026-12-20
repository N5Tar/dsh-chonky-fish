import { DESKTOP } from '../../../core/contracts/spec.js'
import { ProtocolError } from '../../desktop/work/protocol/rpc.js'
import { quotedIssue } from './algorithms/issue.js'

// Read only the plain notes exposed by the desktop issue tool. Its reader
// revalidates the plugin on every page and never returns paths or visuals.
function snapshot(id, readIssue, budget) {
  const notes = []
  let cursor
  do {
    const page = readIssue(id, cursor)
    if (page.id !== id || !page.notes.length) return
    for (const note of page.notes) {
      const previous = notes.at(-1)
      if (previous?.id === note.id) previous.text += note.text
      else notes.push({ id: note.id, text: note.text })
    }
    const quote = quotedIssue(id, page.title, notes, budget)
    if (!quote || !page.next) return quote
    cursor = page.next
  } while (cursor)
}

export function issueBudget(id, readIssue, budget) {
  return snapshot(id, readIssue, budget)?.remaining ?? 0
}

// Do not save the quoted contents in a draft, history or a reusable CLI.
// Re-read through the live turn's scoped reader immediately before start/steer.
export function issueSnapshot({ canApprove, readIssue }) {
  return id => {
    let quote
    try {
      if (canApprove()) quote = snapshot(id, readIssue, DESKTOP.work.handoff.tokenCap)
    } catch { /* Do not expose store diagnostics. */ }
    if (!quote) throw new ProtocolError('议题已变化、超过上下文限制或授权已撤销，本次引用未发送。')
    return quote.text
  }
}
