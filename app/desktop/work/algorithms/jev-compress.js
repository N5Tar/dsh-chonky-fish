import { DESKTOP } from '../../../../core/contracts/spec.js'

const defaults = DESKTOP.work.browserControl.jev
const regionPriority = { modal: 0, drawer: 1, main: 2, nav: 3, sidebar: 4, footer: 5 }
const clean = (x, n = 100) => String(x || '').replace(/[\s\x00-\x1f]+/g, ' ').replace(/[<>]/g, '').trim().slice(0, n)

// Extract lightweight bilingual lexical tokens + quoted phrases for deterministic relevance scoring.
export function extractQueryTerms(text) {
  const raw = String(text || '')
  const phrases = []
  for (const match of raw.matchAll(/["“「『']([^"”」』'\n]{2,60})["”」』']/g)) {
    const phrase = match[1].trim().toLowerCase()
    if (phrase) phrases.push(phrase)
  }
  const words = new Set()
  for (const match of raw.toLowerCase().matchAll(/[a-z0-9][a-z0-9._/-]{1,31}/g)) {
    if (match[0].length >= 2) words.add(match[0])
  }
  const cjkRuns = raw.match(/[\u4e00-\u9fff]{2,}/g) || []
  for (const run of cjkRuns) {
    if (run.length <= 6) words.add(run)
    for (let i = 0; i <= run.length - 2; i++) words.add(run.slice(i, i + 2))
    for (let i = 0; i <= run.length - 3; i++) words.add(run.slice(i, i + 3))
  }
  return { phrases: [...new Set(phrases)], terms: [...words] }
}

export function relevanceScore(node, query) {
  if (!query || (!query.phrases.length && !query.terms.length)) return 0
  const hay = [node.name, node.value, node.href, ...(Array.isArray(node.options) ? node.options : [])]
    .filter(Boolean).join(' ').toLowerCase()
  if (!hay) return 0
  let score = 0
  for (const phrase of query.phrases) {
    if (hay.includes(phrase)) score += 12 + Math.min(8, phrase.length)
  }
  for (const term of query.terms) {
    if (hay.includes(term)) score += term.length >= 3 ? 3 : 1.5
  }
  return score
}

function regionMentioned(text, region) {
  const lower = String(text || '').toLowerCase()
  if (region === 'sidebar') return /sidebar|侧边栏|侧栏|历史|会话列表|目录/.test(lower)
  if (region === 'nav') return /nav|导航|顶部|菜单|header|标签页/.test(lower)
  if (region === 'footer') return /footer|页脚|底部/.test(lower)
  return false
}

function normalizeRegion(node) {
  return node?.region || 'main'
}

function textHash(value) {
  let h = 2166136261
  const text = String(value || '')
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

// Stable page-state fingerprint excluding ephemeral per-snapshot ref prefixes.
export function frameSignature(frame) {
  if (!frame) return ''
  return JSON.stringify([
    frame.url,
    frame.title,
    Boolean(frame.hasModal),
    textHash(frame.text),
    (frame.nodes || []).map(n => [n.region || 'main', n.role, n.name, n.href, n.value, n.checked]),
  ])
}

function inferListGroup(nodes, foldThreshold = defaults.listFoldThreshold) {
  // Nodes from browser-page.js already carry listKey; if mock/synthetic nodes omit listKey,
  // group consecutive same-(region, role) runs of length >= foldThreshold automatically.
  const keys = new Array(nodes.length).fill('')
  let i = 0, synth = 0
  while (i < nodes.length) {
    if (nodes[i].listKey) { keys[i] = nodes[i].listKey; i++; continue }
    const region = normalizeRegion(nodes[i])
    const role = nodes[i].role || ''
    let j = i + 1
    while (j < nodes.length && !nodes[j].listKey && normalizeRegion(nodes[j]) === region && (nodes[j].role || '') === role) j++
    const key = (j - i) >= foldThreshold ? 'S' + (synth++) : ''
    for (let k = i; k < j; k++) keys[k] = key
    i = j
  }
  return keys
}

// Region-aware, query-guided accessibilityTree compression:
// 1. Groups nodes by semantic region ([modal], [drawer], [main], [nav], [sidebar], [footer]).
// 2. Folds long homogeneous lists (>= listFoldThreshold), preserving top-K keyword-matching
//    items plus head/tail context and an explicit folded-count summary line.
// 3. Elevates open modal/drawer controls and caps total candidate controls so JEV stays
//    within 1-2 inference batches.
export function compressAccessibilityTree(frame, {
  goal = '',
  doneWhen = '',
  constraints = [],
  target = '',
  limits = defaults,
} = {}) {
  const rawNodes = Array.isArray(frame?.nodes) ? frame.nodes : []
  const queryText = [target, goal, doneWhen, ...(Array.isArray(constraints) ? constraints : [])].filter(Boolean).join(' ')
  const query = extractQueryTerms(queryText)
  const foldThreshold = limits.listFoldThreshold ?? defaults.listFoldThreshold
  const listKeys = inferListGroup(rawNodes, foldThreshold)
  const hasModal = Boolean(frame?.hasModal) || rawNodes.some(n => normalizeRegion(n) === 'modal')

  // Count group sizes by (region, listKey, role) to identify long homogeneous lists.
  const groupMembers = new Map()
  for (let i = 0; i < rawNodes.length; i++) {
    const node = rawNodes[i]
    if (!node?.ref) continue
    const region = normalizeRegion(node)
    const listKey = listKeys[i]
    if (!listKey) continue
    const gKey = region + '|' + listKey + '|' + (node.role || '')
    let list = groupMembers.get(gKey)
    if (!list) { list = []; groupMembers.set(gKey, list) }
    list.push({ index: i, node, score: relevanceScore(node, query) })
  }

  const keptIndices = new Set()
  const foldedSummaries = []
  const keepRelevant = limits.listKeepRelevant ?? defaults.listKeepRelevant
  const keepHead = limits.listKeepHead ?? defaults.listKeepHead
  const keepTail = limits.listKeepTail ?? defaults.listKeepTail

  const foldedGroups = new Set()
  for (const [gKey, members] of groupMembers.entries()) {
    if (members.length < foldThreshold) {
      for (const m of members) keptIndices.add(m.index)
      continue
    }
    foldedGroups.add(gKey)
    const region = gKey.split('|')[0]
    const chosen = new Set()
    for (let k = 0; k < Math.min(keepHead, members.length); k++) chosen.add(members[k].index)
    for (let k = Math.max(0, members.length - keepTail); k < members.length; k++) chosen.add(members[k].index)
    const ranked = members.filter(m => m.score > 0).sort((a, b) => b.score - a.score || a.index - b.index)
    for (const m of ranked.slice(0, keepRelevant)) chosen.add(m.index)
    for (const idx of chosen) keptIndices.add(idx)
    const hiddenCount = members.length - chosen.size
    if (hiddenCount > 0) {
      foldedSummaries.push({
        region,
        afterIndex: members[Math.min(keepHead, members.length) - 1]?.index ?? members[0].index,
        hiddenCount,
        totalCount: members.length,
        summary: '... (' + hiddenCount + ' more items in [' + region + '])',
      })
    }
  }

  // Build scored entries for all non-folded + preserved list nodes.
  const sidebarExplicit = regionMentioned(queryText, 'sidebar')
  const navExplicit = regionMentioned(queryText, 'nav')
  const entries = []
  for (let i = 0; i < rawNodes.length; i++) {
    const node = rawNodes[i]
    if (!node?.ref) continue
    const region = normalizeRegion(node)
    const listKey = listKeys[i]
    const gKey = listKey ? region + '|' + listKey + '|' + (node.role || '') : ''
    if (gKey && foldedGroups.has(gKey) && !keptIndices.has(i)) continue
    let score = relevanceScore(node, query)
    // Elevate open modal/drawer controls; de-prioritize background regions while modal is open.
    if (hasModal) {
      if (region === 'modal' || region === 'drawer') score += 20
      else if (region === 'sidebar' && !sidebarExplicit) score -= 8
      else if (region === 'nav' && !navExplicit) score -= 4
    } else {
      if (region === 'sidebar' && !sidebarExplicit && score === 0) score -= 3
      if (region === 'footer' && score === 0) score -= 4
    }
    if (node.editable || node.selectable) score += 4
    entries.push({ index: i, node: { ...node, region }, region, score })
  }

  // Cap to maxCompressedControls so JEV stays within 1-2 batches.
  const maxControls = limits.maxCompressedControls ?? defaults.maxCompressedControls
  let selected = entries
  let droppedExtra = 0
  if (entries.length > maxControls) {
    const byRank = [...entries].sort((a, b) =>
      b.score - a.score ||
      (regionPriority[a.region] ?? 9) - (regionPriority[b.region] ?? 9) ||
      a.index - b.index,
    )
    const allowed = new Set(byRank.slice(0, maxControls).map(e => e.index))
    selected = entries.filter(e => allowed.has(e.index))
    droppedExtra = entries.length - selected.length
  }

  // Order regions: open [modal]/[drawer] first, then [main], [nav], [sidebar], [footer].
  selected.sort((a, b) =>
    (regionPriority[a.region] ?? 9) - (regionPriority[b.region] ?? 9) || a.index - b.index,
  )

  const lines = []
  const headings = Array.isArray(frame?.headings) ? frame.headings : []
  if (headings.length) {
    lines.push('Headings/Status: ' + headings.slice(0, 8).map(h => '[' + (h.region || 'main') + '] ' + clean(h.text, 80)).join(' | '))
  }
  let currentRegion = ''
  const emittedFolded = new Set()
  for (const entry of selected) {
    if (entry.region !== currentRegion) {
      currentRegion = entry.region
      lines.push('[' + currentRegion + ']')
    }
    const n = entry.node
    const parts = ['  ' + (n.role || 'control') + ' "' + clean(n.name, 70) + '"']
    if (n.editable && n.value) parts.push('value="' + clean(n.value, 36) + '"')
    if (n.checkable) parts.push(n.checked ? '(checked)' : '(unchecked)')
    if (n.selectable && Array.isArray(n.options) && n.options.length) {
      parts.push('[' + n.options.slice(0, 5).join('|') + ']')
    }
    parts.push('[ref=' + n.ref + ']')
    lines.push(parts.join(' '))
    for (const f of foldedSummaries) {
      if (f.region === currentRegion && !emittedFolded.has(f) && entry.index >= f.afterIndex) {
        emittedFolded.add(f)
        lines.push('  ' + f.summary)
      }
    }
  }
  for (const f of foldedSummaries) {
    if (!emittedFolded.has(f)) lines.push('[' + f.region + '] ' + f.summary)
  }
  if (droppedExtra > 0) lines.push('... (' + droppedExtra + ' lower-priority controls omitted)')

  return {
    nodes: selected.map(e => e.node),
    hasModal,
    foldedSummaries,
    compressedTree: lines.join('\n'),
    stats: {
      before: rawNodes.length,
      after: selected.length,
      foldedCount: foldedSummaries.reduce((sum, f) => sum + f.hiddenCount, 0) + droppedExtra,
    },
  }
}

// Compute a concise objective delta between two snapshots for micro-loop feedback.
export function computePageDiff(prevFrame, nextFrame) {
  if (!prevFrame || !nextFrame) return 'Initial page state.'
  const parts = []
  if (prevFrame.url !== nextFrame.url) {
    parts.push('URL changed: ' + clean(prevFrame.url, 80) + ' -> ' + clean(nextFrame.url, 80))
  }
  if (prevFrame.title !== nextFrame.title) {
    parts.push('Title changed: "' + clean(nextFrame.title, 60) + '"')
  }
  const prevModal = Boolean(prevFrame.hasModal) || (prevFrame.nodes || []).some(n => n.region === 'modal' || n.region === 'drawer')
  const nextModal = Boolean(nextFrame.hasModal) || (nextFrame.nodes || []).some(n => n.region === 'modal' || n.region === 'drawer')
  if (!prevModal && nextModal) parts.push('Modal/drawer opened')
  else if (prevModal && !nextModal) parts.push('Modal/drawer closed')

  const countByRegion = frame => {
    const map = new Map()
    for (const n of (frame.nodes || [])) {
      const r = normalizeRegion(n)
      map.set(r, (map.get(r) || 0) + 1)
    }
    return map
  }
  const prevCounts = countByRegion(prevFrame)
  const nextCounts = countByRegion(nextFrame)
  const regions = new Set([...prevCounts.keys(), ...nextCounts.keys()])
  const deltas = []
  for (const r of regions) {
    const diff = (nextCounts.get(r) || 0) - (prevCounts.get(r) || 0)
    if (diff !== 0) deltas.push((diff > 0 ? '+' : '') + diff + ' nodes in [' + r + ']')
  }
  if (deltas.length) parts.push(deltas.join(', '))

  const prevHeads = new Set((prevFrame.headings || []).map(h => clean(h.text, 80)))
  const addedHeads = (nextFrame.headings || []).map(h => clean(h.text, 80)).filter(t => t && !prevHeads.has(t))
  if (addedHeads.length) parts.push('New headings: ' + addedHeads.slice(0, 3).map(t => '"' + t + '"').join(', '))

  // Detect in-place form/checkbox state changes even when node count is unchanged.
  const valMap = frame => new Map((frame.nodes || []).map(n => [
    normalizeRegion(n) + '|' + (n.role || '') + '|' + clean(n.name, 50),
    String(n.value ?? '') + '|' + String(Boolean(n.checked)),
  ]))
  const prevVals = valMap(prevFrame)
  let valueChanges = 0
  for (const [key, val] of valMap(nextFrame).entries()) {
    if (prevVals.has(key) && prevVals.get(key) !== val) valueChanges++
  }
  if (valueChanges > 0) parts.push(valueChanges + ' field value(s) updated')

  if (!parts.length && prevFrame.text !== nextFrame.text) {
    parts.push('Page text updated')
  }
  return parts.length ? parts.join('; ') : 'No visible page change'
}
