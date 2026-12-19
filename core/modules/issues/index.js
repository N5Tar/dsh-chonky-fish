import { DESKTOP } from '../../contracts/spec.js'

const { maxTitleChars, issues, composer } = DESKTOP.work

export function issueTitle(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)) return null
  const title = value.trim()
  return title && Array.from(title).length <= maxTitleChars ? title : null
}

export function publicationError({ linkedId, issueId, completed }) {
  if (!linkedId || linkedId !== issueId) return '议题关联已变化，请重新选择发布内容。'
  if (!completed) return '只能发布当前会话中已完成的回答。'
}

export function canAppendNote(count) {
  return count < issues.maxNotes
}

// The editor measures rendered text in UTF-16 units after folding whitespace.
// Context locates the selection. Only the selection itself can be published.
export function validIssueSelection(selection) {
  if (!selection || typeof selection !== 'object') return false
  const { text, start, end, prefix, suffix } = selection
  return [text, prefix, suffix].every(value => typeof value === 'string' && value.isWellFormed() && !value.includes('\0')) &&
    !!text.trim() && text.length <= composer.citationTextChars &&
    prefix.length <= composer.citationContextChars && suffix.length <= composer.citationContextChars &&
    Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) &&
    end - start === text.replace(/\s+/g, ' ').length
}
