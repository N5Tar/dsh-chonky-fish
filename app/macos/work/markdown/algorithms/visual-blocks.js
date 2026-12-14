// Work on the CLI's original string. Passing a document through Markdown first
// would split CSS at blank lines and discard head, scripts and style elements.
import { decodeHTML } from 'entities'
import { extractFenceTitle } from './t3/codeFence.ts'

const pageStart = /^<(?:!doctype\s+html|html)(?=[\s>]|$)/i
const opaque = /^(?:script|style|title|textarea|xmp|iframe|pre|code)$/i

// Move past a whole tag, including any quoted '>' in attributes. Within a
// script, style, comment or example, a literal </html> is not a page boundary.
function readElement(source, token) {
  const name = token[0].slice(1).toLowerCase()
  let end = token.index + token[0].length
  if (name === '!--') {
    const close = source.indexOf('-->', end)
    return close < 0 ? null : { end: close + 3 }
  }
  while (end < source.length && source[end] !== '>') {
    const char = source[end++]
    if (char === '<') return opaque.test(name) ? null : { end: end - 1 }
    if (char === '"' || char === "'") {
      const close = source.indexOf(char, end)
      if (close < 0) return null
      end = close + 1
    }
  }
  if (end === source.length) return null
  end++
  if (!opaque.test(name)) return { end, name }
  const closing = new RegExp('</' + name + '\\s*>', 'ig')
  closing.lastIndex = end
  const close = closing.exec(source)
  if (!close) return null
  const title = name === 'title' ? decodeHTML(source.slice(end, close.index)).replace(/\s+/g, ' ').trim() : ''
  return { end: closing.lastIndex, title }
}

function scanPage(source, start, fragment) {
  const tags = /<!--|<(?:!doctype\s+html|\/?[a-z][\w:-]*)(?=[\s/>]|$)/gi
  tags.lastIndex = start
  let title, match, root = false, doctype = false
  while ((match = tags.exec(source))) {
    const element = readElement(source, match)
    if (!element) return { title }
    title ||= element.title
    tags.lastIndex = element.end
    if (element.name === 'html' || element.name?.startsWith('!doctype')) {
      // Avoid treating a mention of <html> in prose as the beginning of a
      // document that happens to occur later, possibly inside a code example.
      if (root || (doctype && element.name !== 'html')) return { mention: true }
      if (!fragment && !doctype && start && /[ \t]/.test(source[start - 1])) {
        const inlineProse = /\s+[^\s<]/y
        inlineProse.lastIndex = element.end
        if (inlineProse.test(source)) return { mention: true }
      }
      if (element.name === 'html') root = true
      else doctype = true
    }
    if (element.name === '/html' && (root || doctype)) return { title, end: element.end }
  }
  return { title, end: fragment && !root && !doctype ? source.length : undefined }
}

function fenceEnd(text, from, opening) {
  const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*(?=\r|\n|$)/gm
  closer.lastIndex = from
  let match
  while ((match = closer.exec(text))) {
    if (match[1][0] === opening[0] && match[1].length >= opening.length) return match
  }
}

function codeFallback(html) {
  // Keep a cancelled document readable as source, including any fences inside it.
  let count = 3
  for (const match of html.matchAll(/~+/g)) count = Math.max(count, match[0].length + 1)
  const fence = '~'.repeat(count)
  return '\n\n' + fence + 'html\n' + html + '\n' + fence
}

// Only called for assistant prose. A normal HTML snippet remains Markdown unless
// the CLI explicitly opted into visualization with a fish-html fence.
export function splitVisualBlocks(text, streaming = false) {
  if (!/<(?:!doctype|html)(?=[\s>]|$)|fish-html/i.test(text)) return null
  const parts = []
  let copied = 0, ticks = 0
  function append(start, end, html, title, pending) {
    if (start > copied) parts.push({ type: 'markdown', text: text.slice(copied, start) })
    parts.push({ type: 'visual', html, title: title || 'HTML 预览', streaming: pending })
    copied = end
  }

  const tokens = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)|^(?: {4}|[ \t]*\t| {0,3}>)[^\r\n]*|^[ \t]*(?:\r\n?|\n)|`+|~{3,}|<!--|<(?:!doctype\s+html|[a-z][\w:-]*)(?=[\s/>]|$)/gim
  const attachedInfo = /[ \t]*(?:fish-html|html)(?=[ \t\r\n]|$)[^\r\n]*/iy
  let match
  while ((match = tokens.exec(text))) {
    let [token, opening, info] = match
    const start = match.index
    // Adjacent assistant items can arrive without a newline between the
    // explanation and the opening fence. Only take an explicit HTML marker.
    if (!opening && !ticks && token.length >= 3 && /^[`~]/.test(token) && text[start - 1] !== '\\') {
      attachedInfo.lastIndex = tokens.lastIndex
      info = attachedInfo.exec(text)?.[0]
      if (info) {
        opening = token
        tokens.lastIndex = attachedInfo.lastIndex
      }
    }
    if (opening) {
      if (opening[0] === '`' && info.includes('`')) continue
      ticks = 0
      const from = tokens.lastIndex + (text.startsWith('\r\n', tokens.lastIndex) ? 2 : 1)
      const close = fenceEnd(text, from, opening)
      tokens.lastIndex = close ? close.index + close[0].length : text.length
      const language = /^(fish-html|html)(?:\s|$)/i.exec(info.trim())?.[1]?.toLowerCase()
      if (!language || (!close && !streaming)) continue
      const html = text.slice(from, close?.index)
      const document = pageStart.test(html.trimStart())
      if (!document && language !== 'fish-html') continue
      const page = scanPage(html, 0, !document)
      if (close && (!page.end || !html.trim() || html.slice(page.end).trim())) continue
      append(start, tokens.lastIndex, html, extractFenceTitle(info) || page.title, !close)
      continue
    }
    if (token[0] === '~') continue
    if (token[0] !== '<' && token[0] !== '`') {
      ticks = 0
      continue
    }
    let before = start
    while (text[before - 1] === '\\') before--
    if ((start - before) % 2) continue
    if (token[0] === '`') {
      if (ticks === token.length) ticks = 0
      else if (!ticks) ticks = token.length
      continue
    }
    if (ticks || token[0] !== '<') continue
    if (!pageStart.test(token)) {
      const element = readElement(text, match)
      if (!element) break
      tokens.lastIndex = element.end
      continue
    }
    const page = scanPage(text, start, false)
    if (page.mention) continue
    if (!page.end && !streaming) {
      // A mention of the <html> tag alone is ordinary prose.
      if ((/^<!doctype/i.test(token) && (!start || /[\r\n]/.test(text[start - 1]))) ||
          /<(?:html|head|title|style|body|script)\b/i.test(text.slice(start + token.length))) {
        if (start > copied) parts.push({ type: 'markdown', text: text.slice(copied, start) })
        parts.push({ type: 'markdown', text: codeFallback(text.slice(start)) })
        copied = text.length
      }
      break
    }
    tokens.lastIndex = page.end ?? text.length
    append(start, tokens.lastIndex, text.slice(start, tokens.lastIndex), page.title, !page.end)
  }
  if (!parts.length) return null
  if (copied < text.length) parts.push({ type: 'markdown', text: text.slice(copied) })
  return parts
}
