// Extract quoted material only. Page strings stay in JSON data fields, never
// in a tool instruction. No form values, hidden link destinations or actions.
const length = value => JSON.stringify(value).length
const list = value => Array.isArray(value) ? value : []
const key = value => value.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim()
const tokenizer = new Intl.Segmenter(undefined,{granularity:'word'})
const role = /<\|[^<>\n]{1,60}\|>|<\/?(?:system|developer|assistant|user|tool(?:_call|_result)?)(?:\s[^>\n]*)?>/gi
const credential = /(\b(?:password|passwd|secret|token|(?:access|refresh|auth)[_-]?token|api[_-]?key|session(?:id)?|authorization)\b["']?\s*[:=]\s*)(?:bearer\s+|basic\s+)?(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi

// Keep public document identifiers and section anchors. Discard opaque
// parameters by default, including signed links and tracking parameters.
function citation(raw) {
  try {
    const u = new URL(raw)
    if (!/^https?:$/.test(u.protocol)) return ''
    u.username = u.password = ''
    if (/\/(?:(?:access[_-]?)?token|session|auth|password|secret|api[_-]?key)[=:/]|;jsessionid=/i.test(decodeURIComponent(u.pathname))) return ''
    const params = new URLSearchParams()
    for (const [name,value] of u.searchParams) {
      if (/^(?:id|v|version|lang|locale|page|p|article|section|chapter|part|year)$/i.test(name) &&
          /^[\p{L}\p{N}_.-]{1,64}$/u.test(value)) params.append(name,value)
    }
    u.search = params.toString()
    if (!/^[\p{L}\p{N}_.:-]{1,96}$/u.test(decodeURIComponent(u.hash.slice(1)))) u.hash = ''
    return u.href
  } catch { return '' }
}

function plain(value) {
  if (typeof value !== 'string') return ''
  return value.toWellFormed().replace(/\r\n?/g,'\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u200b\u202a-\u202e\u2066-\u2069]/g,'')
    .replace(role,'').replace(/https?:\/\/[^\s<>"'，。；）]+/gi, raw => {
      const url = citation(raw)
      return url && url===new URL(raw).href ? raw : url || '[…]'
    })
    .replace(credential,'$1[…]').trim()
}

function clip(s,n) {
  if (s.length <= n) return s
  const end = /[\ud800-\udbff]/.test(s[n-2]) ? n-2 : n-1
  return n > 0 ? s.slice(0,end) + '…' : ''
}

const command = /^(?:[$%>]\s+\S|\.{1,2}\/\S)|\s--?\w|\s[|>]\s/
const detail = /^(?:[\p{L}][\p{L}\p{N} _.-]{0,35}[:：=]\s*\S)|\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}|\d{1,2}:\d{2}(?::\d{2})?/u

// Select passages by position and literal matches, then restore source order.
// Mark every gap, so unrelated fragments cannot look like adjacent prose.
function passages(body, words, links, space) {
  if (length(body)-2 <= space) return body
  if (space < 8) return ''
  const width = Math.max(16,Math.min(240,Math.floor(space/7)))
  const pieces = []
  for (const match of body.matchAll(/[^\n]+/gu)) {
    const line = match[0]
    const link = links.has(key(line))
    const cmd = command.test(line.trim())
    for (let i=0; i<line.length;) {
      let n = Math.min(line.length, i+width)
      if (n < line.length && /[\ud800-\udbff]/.test(line[n-1])) n--
      const start = match.index+i
      const excerpt = key(line.slice(i,n))
      const overlap = key(line.slice(i,n+width))
      const hits = words.reduce((count,w)=>count+(excerpt.includes(w) ? 2 : overlap.includes(w) ? 1 : 0),0)
      pieces.push({start,end:match.index+n, link, hits, cmd, detail:detail.test(excerpt), score:link ? -1 : 0})
      i=n
    }
  }
  const content = pieces.filter(p=>!p.link)
  const rows = content.length ? content : pieces
  if (!rows.length) return ''
  // A comparison may ask about multiple distinct entries. Keep the first
  // explanation following each specific match, even when the rest of the
  // document contains hundreds of occurrences of a common query word.
  const specific = new Map()
  for (const word of words) {
    if (word.length < 3) continue
    const matches = []
    for (const [i,p] of rows.entries()) {
      if (p.hits && key(body.slice(p.start,p.end)).includes(word)) matches.push(i)
      if (matches.length > 8) break
    }
    if (!matches.length || matches.length > 8) continue
    const i = matches[0]
    specific.set(i,Math.max(specific.get(i) || 0,word.length))
  }
  for (const [i,size] of specific) {
    const p=rows[i]
    p.score=Math.max(p.score,76+Math.min(12,size))
    const next=rows.slice(i+1,i+4).find(row=>/[\p{L}\p{N}]/u.test(body.slice(row.start,row.end)))
    if (next) next.score=Math.max(next.score,p.score-1)
  }
  rows[0].score = 100
  rows.at(-1).score = Math.max(rows.at(-1).score,85)
  const best = rows.reduce((a,b)=>a.hits>=b.hits?a:b)
  const lastDetail = rows.findLast(p=>p.detail)
  const lastCommand = rows.findLast(p=>p.cmd)
  for (const [i,p] of rows.entries()) {
    if (p.hits) p.score = Math.max(p.score,p===best ? 99 : 50+Math.min(p.hits,10))
    if (p.detail) p.score = Math.max(p.score,p===lastDetail ? 90 : 48)
    if (p.cmd) p.score = Math.max(p.score,p===lastCommand ? 95 : 55)
    if (p.hits || p.detail || p.cmd) {
      for (const near of [rows[i+1],rows[i-1]]) {
        if (near) near.score = Math.max(near.score,p===best ? 75 : 30)
      }
    }
  }
  let remaining = space
  const selected = []
  for (const p of pieces.sort((a,b)=>b.score-a.score)) {
    const cost = length(body.slice(p.start,p.end))-2 + 5
    if (cost <= remaining) { selected.push(p); remaining -= cost }
    if (remaining < 6) break
  }
  let result = '', end = 0
  for (const p of selected.sort((a,b)=>a.start-b.start)) {
    const gap = body.slice(end,p.start)
    if (gap) result += gap === '\n' ? gap : result ? '\n…\n' : '…'
    result += body.slice(p.start,p.end)
    end = p.end
  }
  if (result && end < body.length) result += '…'
  return result
}

export function evidenceFor(frame, focus, budget=3500) {
  const limit = Number.isFinite(budget) ? Math.max(0,Math.floor(budget)) : 3500
  const target = (Array.isArray(focus) ? focus : [focus]).filter(x=>typeof x==='string').map(key)
  const terms = new Set(target.filter(Boolean))
  for (const phrase of target) {
    for (const {segment,isWordLike} of tokenizer.segment(phrase)) {
      if (isWordLike && segment.length>1 && !/^(?:and|of|the|or|to|for|an|in|on|is|from)$/i.test(segment)) terms.add(segment)
    }
  }
  const words = [...terms]
  const links = new Set(list(frame.nodes ?? frame.controls).filter(c => c?.href || c?.kind === 'link').map(c => key(plain(c.name))))
  const seen = new Set()
  const body = plain(frame.text).split('\n').filter((line,i,lines)=>{
    const id = key(line)
    if (!id) return true
    if (!links.has(id)) return i===0 || lines[i-1]!==line || id.length>40 || command.test(line) || detail.test(line)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  }).join('\n')
  const page = {url:citation(frame.url),title:'',text:'',truncated:!!frame.truncated}
  if (length(page)>limit) { page.url=''; page.truncated=true }
  const title = plain(frame.title)
  page.title = clip(title, Math.min(Math.floor(limit/5),Math.floor((limit-length(page))/2)))
  if (page.title!==title) page.truncated=true

  const extra = []
  for (const item of list(frame.dates)) {
    const date = {value:plain(item?.value),label:plain(item?.label),context:plain(item?.context)}
    if (date.value || date.label) extra.push(['dates',date])
  }
  for (const h of list(frame.headings)) {
    const heading = plain(h)
    if (heading) extra.push(['headings',heading])
  }
  const remaining = limit-length(page)
  let allowance = Math.max(Math.floor(remaining/3), remaining-(length(body)-2))
  const unique = new Map()
  for (const [name,item] of extra) {
    const id = JSON.stringify(item)
    if (unique.has(id)) continue
    const label = key(typeof item==='string' ? item : Object.values(item).join(' '))
    const hits = words.filter(word=>label.includes(word)).length
    unique.set(id, {name,item,hits,index:unique.size,size:id.length})
  }
  // Preserve the source's own timestamp-to-caption pairing and original order.
  const selected = [], fields = new Set()
  for (const row of [...unique.values()].sort((a,b)=>b.hits-a.hits)) {
    const cost = row.size+(fields.has(row.name) ? 1 : row.name.length+6)
    if (cost>allowance) { page.truncated=true; continue }
    fields.add(row.name)
    selected.push(row)
    allowance -= cost
  }
  for (const {name,item} of selected.sort((a,b)=>a.index-b.index)) {
    page[name] ??= []
    page[name].push(item)
  }
  page.text=passages(body,words,links,limit-length(page))
  if (page.text!==body) page.truncated=true
  return page
}
