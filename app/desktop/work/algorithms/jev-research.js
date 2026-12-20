import { navigationRank, navigationTarget } from './jev-navigation.js'

const norm=x=>String(x || '').normalize('NFKC').trim().toLowerCase()
const words=x=>norm(x).match(/[\p{L}\p{N}]+/gu) || []
const plain=x=>typeof x==='string' && x.trim() && !/[\x00-\x1f<>]/.test(x)
const privateText=/(?:password|secret|api[_ -]?key|authorization|token=|验证码|密码|口令|密钥|https?:\/\/|@)/i
const dangerous=/(?:^|[\/_.?&= -])(?:sign(?:in|out|up)|login|logout|oauth|pay|buy|cart|delete|create|settings|subscribe|account|password|invite|confirm|token|session|upload|download|send)(?:[\/_.?&= -]|$)|\.(?:zip|exe|msi|pdf|dmg|pkg|gz|rar|bin)(?:$|[?#])/i

export function publicAddress(raw) {
  try {
    const u=new URL(raw)
    if (u.protocol!=='https:' || u.username || u.password || u.port ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) ||
        /\.(?:lan|local|internal|localhost|home|arpa)$/.test(u.hostname) ||
        dangerous.test(decodeURIComponent(u.pathname+u.search))) return
    u.hash=''
    return u
  } catch {}
}

// Inputs describe information needs, never a program. The executable surface
// is limited to public links observed in this tab and read-only search inputs.
export function researchGoals(raw,supplied) {
  if (supplied==null) {
    // Clients with the older open schema can still delegate a sequence of
    // explicit named sections. Do not invent missing filters or destinations.
    const sections=raw.split(/[\n。;；]+/).map(s=>s.trim()).filter(Boolean)
    const goals=[]
    for (const s of sections) {
      const m=s.match(/(?:^|[，,]\s*|\d+[.、]\s*)(?:进入|切换到|转到|go to |visit )(.+)/i)
      if (m && plain(m[1])) {
        const name=navigationTarget(m[1])
        if (name && !privateText.test(name)) goals.push({path:[name],focus:s})
      }
    }
    return goals.length>1?goals:[]
  }
  if (!Array.isArray(supplied)) throw Error('Expected a list of evidence goals')
  return supplied.map(input=>{
    if (!input || typeof input!=='object' || !plain(input.focus) ||
        Object.keys(input).some(k=>!['path','focus','count','filter','search','distinctSources'].includes(k)))
      throw Error('Expected a public information goal')
    const {path=[],focus,count,filter,search,distinctSources}=input
    if (!Array.isArray(path) || path.some(p=>!plain(p)||privateText.test(p)) ||
        [filter,search].some(s=>s!=null && (!plain(s)||privateText.test(s))) ||
        (count!=null && (!Number.isSafeInteger(count)||count<1)) ||
        (distinctSources!=null && typeof distinctSources!=='boolean')) throw Error('Invalid research scope')
    return {focus:focus.trim(),path:path.map(p=>p.trim()),count,filter:filter?.trim(),
      search:search?.trim(),distinctSources:!!distinctSources}
  })
}

// Collapse equivalent entry queries before allocating tabs. A destination
// name appended to the original subject is already covered by discovery.
// Never equate two different secondary queries merely because they share words.
export function researchGroups(goals,request) {
  const compact=s=>norm(s).replace(/[^\p{L}\p{N}]+/gu,'')
  const subject=compact(request.query)
  const domain=(request.domain||'').replace(/^www\./,'')
  const aliases=new Set([...(request.forms || []),request.query].map(s=>norm(s).trim()))
  const destinations=new Set()
  if(domain && subject) for(const name of [domain,domain.split('.')[0]]) {
    destinations.add(subject+compact(name))
    destinations.add(compact(name)+subject)
  }
  const groups=new Map()
  const normalized=goals.map((goal,i)=>{
    const search=norm(goal.search).trim().replace(/\s+/gu,' ')
    const primary=!search || aliases.has(search) || destinations.has(compact(search))
    const key=primary?'':search
    if(!groups.has(key))groups.set(key,[])
    groups.get(key).push(i)
    if(primary && goal.search && request.domain)return {...goal,search:undefined}
    return goal
  })
  const indices=[...groups.values()]
  if(groups.has('') && indices[0]!==groups.get('')) {
    indices.splice(indices.indexOf(groups.get('')),1)
    indices.unshift(groups.get(''))
  }
  return {goals:normalized,groups:indices,primary:groups.has('')}
}

const hostKey=u=>u.hostname.replace(/^www\./,'')
export function observedLinks(frame) {
  const origin=publicAddress(frame.url)
  if (!origin) return []
  const entries=new Map()
  for (const c of frame.controls || []) {
    if (c.kind!=='link'||!c.name||!c.ref||dangerous.test(c.name)) continue
    const u=publicAddress(c.href)
    if (!u || u.href===origin.href) continue
    const row={...c,url:u.href,host:hostKey(u),sameSite:u.origin===origin.origin}
    const prior=entries.get(row.url)
    if(!prior || !prior.featured && row.featured) entries.set(row.url,row)
  }
  return [...entries.values()].sort((a,b)=>(a.ordinal??0)-(b.ordinal??0))
}

export function sectionCandidates(frame,part) {
  const names=part.split('|').map(navigationTarget).filter(Boolean)
  const matches=observedLinks(frame).map(row=>{
    const rank=Math.max(0,...names.map(name=>navigationRank(name,row,new URL(row.url),frame)))
    return {...row,rank}
  }).filter(row=>row.rank>=2 && (row.sameSite || row.rank>=4))
    .sort((a,b)=>Number(b.sameSite)-Number(a.sameSite) || b.rank-a.rank)
  return matches.filter(row=>row.sameSite===matches[0].sameSite && row.rank===matches[0].rank)
}

// Use repeated document structure, not application routes. Keep the display
// order for ordered lists, including any sort applied via a search field.
function family(row) {
  const u=new URL(row.url)
  const path=u.pathname.split('/').filter(Boolean)
  return path.length>=2 ? u.origin+'/'+path.slice(0,-1).join('/') : u.origin
}
function relevant(row,terms) {
  const sample=norm(row.name+' '+(row.context||''))
  return terms.reduce((n,t)=>n+(sample.includes(t)?1:0),0)
}

export function detailCandidates(frame,goal) {
  const terms=[...new Set(words((goal.search||'')+' '+goal.focus).filter(w=>w.length>2))]
  let links=observedLinks(frame)
  if(goal.distinctSources || goal.search) {
    const group=links.filter(r=>r.citation || !r.sameSite || r.featured && relevant(r,terms)>0)
    return group.map(r=>({...r,score:relevant(r,terms)+Number(!!r.featured)+Number(!!r.citation)}))
      .filter(r=>r.featured || r.citation || r.score>0)
      .sort((a,b)=>b.score-a.score)
  }
  links=links.filter(r=>r.sameSite)
  const sets=new Map()
  for(const row of links) {
    const id=family(row)
    if(!sets.has(id))sets.set(id,[])
    sets.get(id).push(row)
  }
  const scored=[...sets.values()].map(rows=>{
    const featured=rows.filter(r=>r.featured)
    const members=featured.length?featured:rows
    const context=members.filter(r=>r.context).length
    const match=members.reduce((n,r)=>n+relevant(r,terms),0)/members.length
    const repeated=members.length>=Math.min(2,goal.count||1)
    const score=(featured.length?6:0)+(repeated?4:0)+(context?2:0)+Math.min(4,match)+
      Math.min(1,members.length/(goal.count||1))
    return {members,score}
  }).sort((a,b)=>b.score-a.score)
  return scored[0]?.members || []
}

export function boxFor(frame) {
  const forms=(frame.controls||[]).filter(c=>c.kind==='search' && c.ref)
  const active=forms.filter(f=>f.value?.trim())
  if(active.length===1)return active[0]
  return forms.find(f=>/search|filter|find|查询|筛选|搜索/i.test(f.name)) || (forms.length===1?forms[0]:undefined)
}

export const plainLabel = (row,i) => 'Open '+(i+1)+'. '+String(row.name).replace(/\s+/g,' ').slice(0,85)+' ('+row.host+')'
export const publisher = url => publicAddress(url)?.hostname.replace(/^www\./,'')
export const accessCheck = frame => /异常流量|人机验证|验证您是真人|安全验证|验证码登录|unusual traffic|verify (you are|that you are) human|not a robot|before you continue to/i.test(
  (frame.title||'')+' '+(frame.text||'').slice(0,800)) || /\/(?:sorry|challenge|captcha)(?:[/?]|$)/i.test(frame.url)
