const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/
const markerPattern = /<!--[ \t]*chonkyfish:v1 role=(agent|human) task=([A-Za-z0-9][A-Za-z0-9_.:-]{0,255}) cid=([A-Za-z0-9][A-Za-z0-9_.:-]{0,255})[ \t]*-->[ \t\r\n]*$/
const agentPrefix = /^\*\*\[ChonkyFish Agent\]\*\*[ \t]*\r?\n?/

export function formatTaskComment({ role, taskId, commentId, body }) {
  if (!['agent', 'human'].includes(role) || !idPattern.test(taskId || '') || !idPattern.test(commentId || '') || typeof body !== 'string') {
    throw new TypeError('Invalid task comment')
  }
  const visible = role === 'agent' ? `**[ChonkyFish Agent]**\n${body}` : body
  return `${visible}\n\n<!-- chonkyfish:v1 role=${role} task=${taskId} cid=${commentId} -->`
}

export function parseTaskComment(value) {
  if (typeof value !== 'string') return null
  const match = markerPattern.exec(value)
  if (!match) return null
  const [, role, taskId, commentId] = match
  const body = value.slice(0, match.index).replace(/\s+$/, '').replace(agentPrefix, '')
  return { role, taskId, commentId, body }
}

export function stripTaskComment(value) {
  if (typeof value !== 'string') return ''
  return parseTaskComment(value) ? value.replace(markerPattern, '').replace(agentPrefix, '').replace(/\s+$/, '') : value
}
