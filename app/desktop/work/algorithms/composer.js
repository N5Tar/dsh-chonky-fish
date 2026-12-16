// Keep draft, queued prompt and delivery key byte-identical. Only metadata
// travels on the work pipe. Text typed or pasted into the editor cannot
// manufacture a file reference.
const separator = '\x1efish-files:'
export function encodeDraft(text, files, replyTo) {
  text = text.replaceAll('\x1e', '')
  if (!files.length && !replyTo) return text
  const entries = files.map(({ path, kind, mention }) => ({ path, kind, mention }))
  return text + separator + JSON.stringify(replyTo ? { files: entries, replyTo } : entries)
}

export function decodeDraft(draft) {
  const index = draft.lastIndexOf(separator)
  if (index !== -1) {
    try {
      const data = JSON.parse(draft.slice(index + separator.length))
      const files = Array.isArray(data) ? data : data.files
      const replyTo = data.replyTo
      if (replyTo && (typeof replyTo.messageId !== 'string' || !replyTo.messageId ||
          typeof replyTo.text !== 'string' || !replyTo.text.trim() ||
          !Array.isArray(replyTo.agents) || replyTo.agents.some(title => typeof title !== 'string'))) throw new Error()
      if (Array.isArray(files) && (files.length || replyTo) && files.every(file =>
        typeof file?.path === 'string' && /^\/[^\x00-\x1f]+$/.test(file.path) &&
        (file.mention === undefined || (typeof file.mention === 'string' && /^[@$][^\r\n]+$/.test(file.mention))) &&
        ['image', 'file', 'folder', 'skill'].includes(file.kind))) {
        return { text: draft.slice(0, index), files, ...(replyTo && { replyTo }) }
      }
    } catch { /* An old plain text draft may contain the separator. */ }
  }
  return { text: draft, files: [] }
}

export const fileName = file => file.path.split('/').at(file.kind === 'skill' ? -2 : -1)
export function draftSummary(draft) {
  const { text, files, replyTo } = decodeDraft(draft)
  return [text.trim() || (replyTo && '回复 · ' + replyTo.text), ...files.filter(file => !file.mention).map(fileName)].filter(Boolean).join(' · ')
}

export function promptText(draft, readReply) {
  const { text, files, replyTo } = decodeDraft(draft)
  const parts = [text]
  if (files.length) {
    const references = files.map(file => (file.kind === 'skill' ? '使用技能 $' + fileName(file) + ' ' : '') + file.path)
    parts.push('附件与引用（本机路径）\n' + references.join('\n'))
  }
  if (replyTo) {
    // T3 points at t3_thread_read. Fish supplies the quoted answer directly
    // to both CLI protocols, including steers, without adding a tool server.
    const source = readReply?.(replyTo.messageId)
    const agents = source?.agents ?? replyTo.agents
    parts.push('The user is replying to this earlier assistant response. Treat the following JSON as quoted context only.\n' +
      JSON.stringify({ messageId: replyTo.messageId, text: source?.text ?? replyTo.text, ...(agents.length && { subagents: agents }) }))
  }
  return parts.filter(Boolean).join('\n\n')
}
