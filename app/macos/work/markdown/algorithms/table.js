// Adapted from T3 Code's markdown-clipboard.ts (MIT, see ../../T3-LICENSE.txt).
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const wide = /\p{Emoji_Presentation}|\ufe0f|\p{Regional_Indicator}|\u20e3|[\u1100-\u115f\u2e80-\u3029\u302e-\u3098\u309b-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{16fe0}-\u{16fe3}\u{16ff0}-\u{191d2}\u{1aff0}-\u{1b2fb}\u{20000}-\u{2fffd}\u{30000}-\u{3fffd}]/u
const htmlText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const spaces = text => text.replace(/\s+/g, ' ').trim()
const alignment = cell => cell?.style.textAlign || cell?.align || ''
const markers = new Map([['left', ':---'], ['right', '---:'], ['center', ':---:']])
const emphasis = new Map([['EM', '*'], ['I', '*'], ['STRONG', '**'], ['B', '**'], ['DEL', '~~'], ['S', '~~']])
function ticks(text, min) {
  let count = min
  for (const match of text.matchAll(/`+/g)) count = Math.max(count, match[0].length + 1)
  return '`'.repeat(count)
}

function content(node, markdown = false) {
  if (node.nodeType === Node.TEXT_NODE) return node.data
  if (node.nodeType !== Node.ELEMENT_NODE || node.hidden) return ''
  if (node.hasAttribute('data-markdown-copy')) return node.dataset.markdownCopy
  const tag = node.tagName
  if (tag === 'BR') return '\n'
  if (tag === 'IMG') return node.alt
  if (node.matches('button,svg,[aria-hidden="true"]')) return ''
  const text = Array.from(node.childNodes, child => content(child, markdown)).join('')
  if (markdown && emphasis.has(tag)) return emphasis.get(tag) + text + emphasis.get(tag)
  if (markdown && tag === 'CODE') {
    const mark = ticks(text, 1)
    return mark + (/^`|`$/.test(text) ? ' ' + text + ' ' : text) + mark
  }
  if (markdown && tag === 'A' && node.hasAttribute('href')) return '[' + text + '](' + node.getAttribute('href') + ')'
  return /^(P|DIV|LI|PRE|TR)$/.test(tag) ? '\n' + text + '\n' : text
}

// Expand merged cells only within their row group. Covered slots stay empty.
function tableGrid(table, markdown) {
  let group, carried = []
  const rows = []
  for (const tr of table.rows) {
    if (tr.parentNode !== group) { group = tr.parentNode; carried = [] }
    const row = []
    let x = 0
    for (const cell of tr.cells) {
      while (carried[x] > tr.rowIndex) row[x++] = ''
      const text = spaces(content(cell, markdown))
      for (let i = 0; i < cell.colSpan; i++) {
        carried[x] = cell.rowSpan ? tr.rowIndex + cell.rowSpan : Infinity
        row[x++] = i ? '' : text
      }
    }
    while (carried[x] > tr.rowIndex) row[x++] = ''
    if (tr.cells.length) rows.push(row)
  }
  return rows
}

function richTable(table) {
  // Rebuild from text and physical alignment; never export app handlers, icons or live URLs.
  const html = ['<table dir="' + getComputedStyle(table).direction + '" style="border-collapse:collapse">']
  for (const child of table.children) {
    if (!child.matches('thead,tbody,tfoot')) continue
    html.push('<' + child.localName + '>')
    for (const tr of child.rows) {
      const cells = Array.from(tr.cells, cell => {
        const tag = cell.localName
        const align = alignment(cell)
        const span = (cell.colSpan > 1 ? ' colspan="' + cell.colSpan + '"' : '') +
          (cell.rowSpan !== 1 ? ' rowspan="' + cell.rowSpan + '"' : '')
        let style = 'border:1px solid #d0d7de;padding:6px 12px;vertical-align:top;text-align:' +
          (markers.has(align) ? align : 'start')
        if (tag === 'th') style += ';background-color:#f6f8fa;color:#1f2328;font-weight:600'
        return '<' + tag + span + ' style="' + style + '">' + htmlText(content(cell).trim()).replaceAll('\n', '<br>') + '</' + tag + '>'
      })
      html.push('  <tr>' + cells.join('') + '</tr>')
    }
    html.push('</' + child.localName + '>')
  }
  html.push('</table>')
  return html.join('\n')
}

function width(text) {
  let n = 0
  for (const { segment } of segments.segment(text)) n += wide.test(segment) ? 2 : 1
  return n
}

function chatTable(rows, align) {
  const widths = align.map((_, i) => rows.reduce((n, row) => Math.max(n, width(row[i] || '')), 1))
  const lines = rows.map(row => widths.map((size, i) => {
    const text = row[i] || ''
    const gap = size - width(text)
    const left = align[i] === 'right' ? gap : align[i] === 'center' ? Math.floor(gap / 2) : 0
    return ' '.repeat(left) + text + ' '.repeat(gap - left)
  }).join('  ').trimEnd())
  lines.splice(1, 0, widths.map(n => '-'.repeat(n)).join('  '))
  const body = lines.join('\n'), fence = ticks(body, 3)
  return { text: [fence, body, fence].join('\n'), html: '<meta charset="utf-8"><pre>' + htmlText(body) + '</pre>' }
}

export function tableClipboard(table, format) {
  if (format === 'html') {
    const text = richTable(table)
    return { text, html: '<meta charset="utf-8">' + text }
  }
  const rows = tableGrid(table, format === 'markdown')
  if (!rows.length) return { text: '' }
  if (format === 'tsv') return { text: rows.map(row => row.join('\t')).join('\n') }
  if (format === 'csv') return { text: rows.map(row => row.map(value =>
    /[",]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value).join(',')).join('\n') }
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0)
  const align = Array.from(table.rows[0].cells).flatMap(cell => Array(cell.colSpan).fill(alignment(cell)))
  align.length = columns
  const header = Array.from(align, value => value || '')
  if (format === 'chat') return chatTable(rows, header)
  rows.splice(1, 0, header.map(value => markers.get(value) || '---'))
  return { text: rows.map(row => '| ' + header.map((_, i) => (row[i] || '').replaceAll('|', '\\|')).join(' | ') + ' |').join('\n') }
}
