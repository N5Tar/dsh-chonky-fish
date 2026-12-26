export function monitorView(data, skills, search, key, direction) {
  const source = skills ? data.skills : data.tools
  const query = search.trim().toLowerCase()
  const rows = source.filter(row => row.name.toLowerCase().includes(query))
  rows.sort((a, b) => {
    if (a[key] == null || b[key] == null) return Number(a[key] == null) - Number(b[key] == null)
    return direction * (a[key] - b[key]) || a.name.localeCompare(b.name)
  })
  const max = source.reduce((n, row) => Math.max(n, row.count), 1)
  const count = items => items.reduce((n, row) => n + row.count, 0)
  return {
    calls: count(data.tools), uses: count(data.skills),
    time: data.tools.some(row => row.timed) ? data.tools.reduce((n, row) => n + row.total, 0) : null,
    rows: rows.map(row => ({ ...row, width: 100 * row.count / max + '%' })),
  }
}

export function formatDuration(ms, min, sec) {
  if (ms == null) return '—'
  if (ms >= 60000) return Math.floor(ms / 60000) + ' ' + min + ' ' + Math.floor(ms % 60000 / 1000) + ' ' + sec
  return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms'
}
