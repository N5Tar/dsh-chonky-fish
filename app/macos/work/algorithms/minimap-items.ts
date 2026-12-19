// Adapted from T3 Code v0.1.13, timelineMinimapItems.ts (MIT). See ../T3-LICENSE.txt.
import type { Nodes } from 'hast'
import { wordsHast } from '../markdown/algorithms/t3/wordsHast.ts'
import { decodeDraft } from '../../../desktop/work/algorithms/composer.js'
import { plainDraftText } from '../../../desktop/work/algorithms/citations.js'

declare const __MINIMAP_PREVIEW_CHARS__: number

type Preview = { id: string, user: string, assistant: string }

export function minimapItems(rows: Array<{ id: string, text?: string, role: string }>, earlier: Preview[]) {
  const items = earlier.map((item, i) => ({ ...item, rowIndex: i - earlier.length }))
  for (const [rowIndex, row] of rows.entries()) {
    if (row.role === 'user') {
      items.push({ id: row.id, rowIndex, user: row.text ?? '', assistant: '' })
    } else if (row.role === 'assistant' && items.length) {
      items[items.length - 1]!.assistant = row.text ?? ''
    }
  }
  return items
}

// Elements whose children run together; every other element is separated by a space.
// A tight list item holds its text bare, without the paragraph a loose one wraps it in.
const INLINE_PARENTS = new Set([
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "td",
  "th",
  "em",
  "strong",
  "del",
  "a",
  "code",
  "span",
  "sup",
  "sub",
]);

function markdownNodeText(node: Nodes): string {
  if (node.type === "text") return node.value;
  if (node.type === "element" && node.tagName === "br") return " ";
  if (node.type === "element" && node.tagName === "img") return String(node.properties.alt ?? "");
  if (node.type !== "element" && node.type !== "root") return "";
  const separator = node.type === "element" && INLINE_PARENTS.has(node.tagName) ? "" : " ";
  return node.children.map(markdownNodeText).join(separator);
}

export function minimapPreview(input: string, user = false) {
  const draft = user ? decodeDraft(input) : undefined
  const markdown = draft ? plainDraftText(draft) || draft.replyTo?.text : input
  if (!markdown) return ''
  const text = markdown.slice(0, __MINIMAP_PREVIEW_CHARS__).replace(/[\uD800-\uDBFF]$/, '')
  const tree = wordsHast(text, { math: false, breaks: true, escapeHtml: false, insights: false, extensions: {} })
  return markdownNodeText(tree).replace(/\s+/g, ' ').trim()
}
