// T3 Code textPaste.ts checks bytes, including multibyte clipboard text.
export function pastedTextFile(text, names, remaining, { pasteThresholdBytes, pastedTextFile: file }) {
  if (!text || (text.length <= remaining && new TextEncoder().encode(text).length < pasteThresholdBytes)) return
  const existing = new Set(names.map(name => name.toLowerCase()))
  let name = file
  for (let index = 2; existing.has(name); index++) name = file.replace(/\.txt$/, '-' + index + '.txt')
  return name
}
