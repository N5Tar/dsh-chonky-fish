function cleanLine(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

export function stripInlineMarkdown(raw) {
  return cleanLine(
    String(raw || '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/(\*|_)(.*?)\1/g, '$2')
      .replace(/~~(.*?)~~/g, '$1')
      .replace(/[*_`~]/g, ''),
  )
}

export function summarizeIssueNote(note, maxChars) {
  const slice = String(note?.text || '').slice(0, maxChars)
  if (note?.kind === 'selection') {
    return { isExcerpt: true, headline: '', summary: slice.trim() }
  }
  const blocks = []
  let fence = ''
  for (const rawLine of slice.split(/\r?\n/)) {
    const tick = rawLine.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (tick) {
      const marker = tick[1][0]
      if (!fence) fence = marker
      else if (fence === marker) fence = ''
      continue
    }
    if (fence) {
      const code = cleanLine(rawLine)
      if (code) blocks.push({ heading: false, text: code })
      continue
    }
    const line = rawLine.trim()
    if (!line || /^(?:[-*_]\s*){3,}$/.test(line)) continue
    if (/^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(line)) continue

    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      const text = stripInlineMarkdown(heading[2])
      if (text) blocks.push({ heading: true, text })
      continue
    }
    const unquoted = line
      .replace(/^(?:>\s*)+/, '')
      .replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    const cells = unquoted.includes('|')
      ? unquoted.replace(/^\||\|$/g, '').split('|').map(stripInlineMarkdown).filter(Boolean).join(' ')
      : stripInlineMarkdown(unquoted)
    if (cells) blocks.push({ heading: false, text: cells })
  }
  if (!blocks.length) return { isExcerpt: false, headline: '空白内容', summary: '' }

  const headingIndex = blocks.findIndex(block => block.heading)
  const primaryIndex = headingIndex >= 0 ? headingIndex : 0
  const headline = blocks[primaryIndex].text
  const summary = blocks
    .filter((_, index) => index !== primaryIndex)
    .map(block => block.text)
    .join(' · ')
  return { isExcerpt: false, headline, summary }
}

export function extractIssueHeadings(text, maxItems) {
  if (!text) return []
  const lines = String(text).split(/\r?\n/)
  const headings = []
  let fence = ''
  let index = 0
  for (const line of lines) {
    const tick = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (tick) {
      const marker = tick[1][0]
      if (!fence) fence = marker
      else if (fence === marker) fence = ''
      continue
    }
    if (fence) continue
    const match = line.match(/^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/)
    if (!match) continue
    const title = stripInlineMarkdown(match[2])
    if (!title) continue
    headings.push({ index, level: match[1].length, title })
    index++
    if (headings.length >= maxItems) break
  }
  return headings
}
