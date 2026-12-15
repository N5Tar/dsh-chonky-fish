// Keep draft, queued prompt and delivery key byte-identical. Only metadata
// travels on the work pipe. Text typed or pasted into the editor cannot
// manufacture a file reference.
const separator = '\x1efish-files:'
export function encodeDraft(text, files) {
  text = text.replaceAll('\x1e', '')
  return files.length ? text + separator + JSON.stringify(files.map(({ path, kind, mention }) => ({ path, kind, mention }))) : text
}

export function decodeDraft(draft) {
  const index = draft.lastIndexOf(separator)
  if (index !== -1) {
    try {
      const files = JSON.parse(draft.slice(index + separator.length))
      if (Array.isArray(files) && files.length && files.every(file =>
        typeof file?.path === 'string' && /^\/[^\x00-\x1f]+$/.test(file.path) &&
        (file.mention === undefined || (typeof file.mention === 'string' && /^[@$][^\r\n]+$/.test(file.mention))) &&
        ['image', 'file', 'folder', 'skill'].includes(file.kind))) {
        return { text: draft.slice(0, index), files }
      }
    } catch { /* An old plain text draft may contain the separator. */ }
  }
  return { text: draft, files: [] }
}

export const fileName = file => file.path.split('/').at(file.kind === 'skill' ? -2 : -1)
export function draftSummary(draft) {
  const { text, files } = decodeDraft(draft)
  return [text.trim(), ...files.filter(file => !file.mention).map(fileName)].filter(Boolean).join(' · ')
}

export function promptText(draft) {
  const { text, files } = decodeDraft(draft)
  if (!files.length) return text
  const references = files.map(file => (file.kind === 'skill' ? '使用技能 $' + fileName(file) + ' ' : '') + file.path)
  return [text, '附件与引用（本机路径）\n' + references.join('\n')].filter(Boolean).join('\n\n')
}
