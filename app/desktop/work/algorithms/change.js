// Trim only whole, unchanged lines so that the review shows the exact replacement.
export function changePreview(path, before, after, creating) {
  const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) || []
  const a = lines(before), b = lines(after)
  let start = 0, left = a.length, right = b.length
  while (start < left && start < right && a[start] === b[start]) start++
  while (left > start && right > start && a[left - 1] === b[right - 1]) { left--; right-- }
  function hunk(end) { return (start + (end > start ? 1 : 0)) + ',' + (end - start) }
  function render(sign, lines) {
    return lines.map(line => sign + (line.endsWith('\n') ? line : line + '\n\\ No newline at end of file\n')).join('')
  }
  return '--- ' + (creating ? '/dev/null' : 'a/' + path) + '\n+++ b/' + path +
    '\n@@ -' + hunk(left) + ' +' + hunk(right) + ' @@\n' +
    render('-', a.slice(start, left)) + render('+', b.slice(start, right))
}
