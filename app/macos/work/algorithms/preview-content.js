// Limit DOM size even for files consisting mostly of newline characters.
export function sourcePages(text, rows) {
  const starts = [0]
  let count = 1
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    if (i + 1 === text.length) break
    if (count++ % rows === 0) starts.push(i + 1)
  }
  return {
    count, pages: starts.length,
    locate(line) {
      const selected = Number.isSafeInteger(line) && line > 0 ? Math.min(line, count) : null
      return { selected, page: selected ? Math.ceil(selected / rows) : 1 }
    },
    read(page) {
      const part = text.slice(starts[page - 1], starts[page])
      return { first: (page - 1) * rows + 1, lines: part.replace(/\n$/, '').split('\n') }
    },
  }
}

// Parse delimited values as text only. Preserve escaped quotes, embedded
// newlines and empty cells. Malformed input can still be viewed as source.
export function delimitedRows(text, delimiter, { tableCells, tableRows }) {
  const rows = []
  let line = [], value = '', quoted = false, closed = false, cells = 0
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i <= text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === undefined) return null
      if (char !== '"') value += char
      else if (text[i + 1] === '"') { value += '"'; i++ }
      else { quoted = false; closed = true }
    } else if (char === delimiter || char === '\n' || char === undefined) {
      if (char === undefined && !line.length && !value && !closed) break
      if (++cells > tableCells || rows.length === tableRows) {
        return rows.length ? { rows, truncated: true } : null
      }
      line.push(value)
      if (char !== delimiter) {
        rows.push(line)
        line = []
      }
      value = ''
      closed = false
    } else if (closed) return null
    else if (!value && char === '"') quoted = true
    else value += char
  }
  return rows.length ? { rows, truncated: false } : null
}

export function childHref(path, name) {
  const url = new URL('file:///')
  url.pathname = path.replaceAll('%', '%25').replace(/\/$/, '') + '/' + encodeURIComponent(name)
  return url.href
}
