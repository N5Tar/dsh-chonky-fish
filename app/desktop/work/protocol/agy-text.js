import { DESKTOP } from '../../../../core/contracts/spec.js'
import { isToken } from './rpc.js'
import { isAgyModelWarning } from '../algorithms/agy-outcome.js'

// ACP sends two independent client-facing text streams. A chunk appends,
// a full message replaces the current segment, and tools separate segments.
// Only consume text blocks. Never project tool kind=think, signatures or _meta.
const { maxStepChars, pushDelayMs } = DESKTOP.work
const text = block => block?.type === 'text' && typeof block.text === 'string' ? block.text : ''

export function agyText(rpc) {
  let current, sequence = 0
  let answerId, candidate = ''
  function publish(status) {
    const { id, detail } = current
    if (!detail.trim()) return
    const summary = detail.trim().split('\n', 1)[0].replace(/^\*\*(.+)\*\*$/, '$1')
    rpc.emit({ type: 'step', kind: 'reasoning', id, title: '分析', status, summary, detail })
    current.last = Date.now()
    current.pending = false
  }
  function close() {
    if (current?.reasoning) publish('completed')
    current = null
  }
  function receive(event) {
    const reasoning = event.sessionUpdate.startsWith('agent_thought')
    const chunk = event.sessionUpdate.endsWith('_chunk')
    const value = chunk ? text(event.content) : Array.isArray(event.content)
      ? event.content.map(text).filter(Boolean).join('\n') : ''
    if (!value) return
    const source = isToken(event.messageId) ? event.messageId : null
    if (current && (current.reasoning !== reasoning || (source && current.source && current.source !== source))) close()
    if (!current) current = { reasoning, source, id: ++sequence, detail: '' }
    current.source ??= source
    if (!reasoning) {
      if (rpc.options.provider === 'agy') {
        answerId ??= current.id
        if (current.id !== answerId) candidate = null
        else if (!chunk || candidate !== null) {
          const next = chunk ? candidate + value : value
          candidate = next.length <= DESKTOP.work.maxStepSummaryChars ? next : null
        }
      }
      rpc.emit({ type: 'delta', id: current.id, text: value, ...(!chunk && { replace: true }) })
      return
    }
    // Bound transient state too. stepContent masks credentials and marks omissions before storage.
    const next = chunk ? current.detail + value : value
    current.detail = next.length > 2 * maxStepChars ? next.slice(0, maxStepChars) + next.slice(-maxStepChars) : next
    if (!chunk || current.last == null || Date.now() - current.last >= pushDelayMs) publish('running')
    else current.pending = true
  }
  // Flush the end of a burst even if the CLI pauses before its next tool.
  // Keep writes in the turn loop so errors still abort the turn normally.
  async function next(timeout) {
    const frame = rpc.next(timeout)
    if (!current?.pending) return frame
    let timer
    try {
      const idle = new Promise(resolve => {
        timer = setTimeout(resolve, Math.max(0, current.last + pushDelayMs - Date.now()))
      })
      if (await Promise.race([frame, idle]) === undefined) publish('running')
    } finally { clearTimeout(timer) }
    return frame
  }
  return { receive, close, next, suggestRetry: () => candidate && isAgyModelWarning(candidate) && !rpc.options.text.includes(candidate.trim()) }
}
