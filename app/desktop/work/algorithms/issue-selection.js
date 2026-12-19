import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const normalize = value => value.replace(/\s+/g, ' ')

// Markdown markers and link destinations are not part of the DOM selection.
// Use the workbench Markdown engine only when a selection needs verification.
// We never substitute a substring of the raw Markdown for the selected text.
export function matchesIssueSelection(source, selection) {
  const { renderToHtml } = require('@pierre/words')
  const { decodeHTML } = require('entities')
  const html = new TextDecoder().decode(renderToHtml(source, {
    cjk: true, autolinkBoundaries: true, singleTilde: true, windowsPaths: true,
  }))
  const plain = normalize(decodeHTML(html
    .replace(/<\/?(?:br|p|li|tr|td|th|div|blockquote|pre|h[1-6])\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, ''))).trim()
  // Lists, code blocks and formulas can change the offsets. Require an
  // unambiguous match instead of guessing between repeated passages.
  const needle = normalize(selection.text).trim()
  const first = plain.indexOf(needle)
  if (first < 0) return false
  if (plain.indexOf(needle, first + 1) < 0) return true
  const context = normalize(selection.prefix + selection.text + selection.suffix).trim()
  return plain.includes(context) && plain.indexOf(context) === plain.lastIndexOf(context)
}
