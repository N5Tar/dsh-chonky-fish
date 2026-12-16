// T3 Code v0.1.13: deriveTerminalAssistantMessageIds, readResponseSubagents,
// captureAssistantMessageOpening and assistantCitationLabel. See ../T3-LICENSE.txt.
const limit = __WORK_COMPOSER__
const active = new Set(['starting', 'running', 'waiting', 'cancelling', 'unknown'])

export function responseRows(rows, thread, forking) {
  const terminal = new Map()
  let unkeyed = 0
  for (const row of rows) {
    if (row.role === 'user') unkeyed++
    if (row.role === 'assistant') terminal.set(row.turnId ?? unkeyed, row)
  }
  const last = new Set(terminal.values())
  return rows.map(row => {
    if (row.role !== 'assistant') return row
    const current = !row.turnId || row.turnId === thread.turnId
    if (!last.has(row) || (current && active.has(thread.status))) return { ...row, hideMeta: true }
    const completed = thread.completedTurns?.[row.turnId]
    return { ...row, completedAt: completed?.completedAt ?? row.updatedAt,
      forkable: !!row.turnId && row.status !== 'continuation' && (!!completed || current && thread.status === 'completed'),
      forking: row.id === forking }
  })
}

const excluded = 'button,input,textarea,select,[role=button],[contenteditable],[hidden],[aria-hidden=true],svg,script,style,template,noscript,.chat-markdown-codeblock-header'
const block = 'address,article,aside,blockquote,br,dd,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,td,th,tr,ul'
const clip = (text, length) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '')

// Read the rendered opening and its range together. A real text selection
// belongs to the user, even when a quote is being revealed.
export function responseOpening(root) {
  let text = '', separator = false
  const range = document.createRange()
  function visit(node) {
    if (text.length >= limit.replyPreviewChars) return
    if (node.nodeType === Node.TEXT_NODE) {
      const start = text ? 0 : node.length - node.data.trimStart().length
      if (start >= node.length) return
      if (!text) range.setStart(node, start)
      const prefix = separator && text ? '\n' : ''
      const part = clip(node.data.slice(start), limit.replyPreviewChars - text.length - prefix.length)
      if (!part) return
      text += prefix + part
      separator = false
      range.setEnd(node, start + part.length)
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches(excluded)) return
    const boundary = node.matches(block)
    if (boundary) separator = true
    for (const child of node.childNodes) visit(child)
    if (boundary) separator = true
  }
  visit(root)
  return { text: text.trim().replace(/\s+/g, ' '), range }
}

export function responseReference(root, message, messages) {
  const agents = new Set()
  for (let i = messages.findIndex(row => row.id === message.id) - 1; i >= 0; i--) {
    const row = messages[i]
    if (row.role === 'user' || row.turnId !== message.turnId) break
    if (row.role === 'agent') agents.add(row.agentHistory ? row.summary || '子智能体' : row.title || '子智能体')
  }
  const text = responseOpening(root).text || clip(message.text.trim(), limit.replyPreviewChars).replace(/\s+/g, ' ')
  return { messageId: message.id, text, agents: [...agents].reverse().slice(0, limit.replyAgents) }
}

export function responseLabel({ text }) {
  return text.length > limit.replyLabelChars ? clip(text, limit.replyLabelChars) + '…' : text
}

export function responseTime(value) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return
  const now = new Date()
  const day = now.toDateString() !== date.toDateString()
  return {
    text: date.toLocaleString(undefined, {
      ...(day && { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit',
    }),
    title: date.toLocaleString(),
  }
}

export function responseOpacity(elapsed, reduced) {
  if (elapsed >= 3000) return
  const intensity = !reduced && elapsed < 975 ? .7 + .3 * Math.sin(elapsed / 650 * 2 * Math.PI) : 1
  return (45 * intensity * Math.min(1, (3000 - elapsed) / 450)) + '%'
}
