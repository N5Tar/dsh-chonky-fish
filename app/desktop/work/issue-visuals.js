// A tool-published page is a separate timeline row, not part of the Markdown.
// Associate it with the next answer in this user segment. The CLI may also
// flush a final page just after the last answer when the turn completes.
export function issueVisuals(db, messageId) {
  const rows = db.prepare(`SELECT id,role,CASE WHEN role='visual' THEN text END AS html
    FROM message WHERE turnId=(SELECT turnId FROM message WHERE id=?)
      AND (role IN ('visual','user') OR
        (role='assistant' AND status!='continuation' AND coalesce(phase,'') NOT IN ('commentary','async')))
    ORDER BY seq`).all(messageId)
  const index = rows.findIndex(row => row.id === messageId)
  if (index < 0) return null
  let start = index, end = index + 1
  while (rows[start - 1]?.role === 'visual') start--
  while (rows[end]?.role === 'visual') end++
  const before = rows.slice(start, index).map(row => row.html)
  const after = rows[end]?.role === 'assistant' ? [] : rows.slice(index + 1, end).map(row => row.html)
  return before.length || after.length ? { before, after } : null
}
