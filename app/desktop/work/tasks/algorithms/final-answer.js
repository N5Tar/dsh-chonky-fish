export function finalAnswer(replies = []) {
  return [...replies].filter(reply => !['commentary','async'].includes(reply?.phase) && typeof reply?.body === 'string' && reply.body.trim()).at(-1)?.body || ''
}
