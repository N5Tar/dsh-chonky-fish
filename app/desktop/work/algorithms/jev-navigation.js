// A browser destination is a label, not an instruction to interpret the
// contents of a document. Keep that distinction for both matching and arrival.
const clean = s => String(s || '').normalize('NFKC').trim().replace(/\s+/gu,' ')
const key = s => clean(s).toLowerCase().replace(/[^\p{N}\p{L}]+/gu,' ').trim()
const compact = s => key(s).replaceAll(' ','')
const counts = /(?:\s+(?:[0-9][\d,.]*[kmb万亿]?\+?)|\s*\(\s*[0-9][\d,.]*[kmb万亿]?\+?\s*\))+\s*$/i
const lead = /^(?:请(?:帮我)?\s*|(?:然后|接着|继续|再)\s*)?(?:(?:点击|打开|前往|转到|导航至|导航到|进入|跳转至|跳转到|访问|查找|找到|切换到|查看)\s*|(?:please\s+)?(?:go\s+to|navigate\s+to|open|visit|select|click(?:\s+on)?|follow|find|view)\s+(?:the\s+)?)/i

export function navigationTarget(value) {
  const raw=clean(value)
  const action=raw.replace(lead,'').trim()
  const quoted=action.match(/^["“「『'‘《【\x60]([^"”」』'’》】\x60]+)["”」』'’》】\x60]/u)
  if (quoted) return quoted[1].trim()
  const name=action.split(/[,，;；。！？]|(?:然后|以便|并且|并|后)(?=再|查看|获取|检查|提取|统计|总结|核对|记录|阅读|分析|找|选|打开|点击)|\s+(?:and\s+(?:then\s+)?|then\s+|to\s+)(?=read\b|view\b|check\b|inspect\b|compare\b|summari[zs]e\b|extract\b|find\b|list\b|report\b|open\b)/iu)[0].trim()
  if (raw===action) return name
  return name.replace(/(?:的)?(?:选项卡|标签页|栏目|页面|链接|入口)$|\s+(?:tab|link|section|page)$/iu,'').trim() || name
}

function segment(url) {
  const part=url.pathname.split('/').filter(Boolean).at(-1) || ''
  try { return decodeURIComponent(part).replace(/\.html?$/i,'') } catch { return '' }
}

function exact(label,target) {
  return compact(label)===target || compact(clean(label).replace(counts,''))===target
}

// Score only evidence about this destination. An unrelated same-origin URL
// is not a candidate. Explicit pagination remains available for deep searches.
export function navigationRank(query,control,url,frame) {
  const target=compact(query)
  if (!target) return 0
  const name=clean(control.name)
  const named=exact(name,target)
  const path=compact(segment(url))===target
  if (named && path) return 5
  if (named) return 4
  if (path) return 3
  if ((' '+key(name)+' ').includes(' '+key(query)+' ')) return 2
  if (/^(?:next(?: page| section| chapter)?|continue reading|下一页|下页|下一章|下一节)$/i.test(key(name))) return 1
  const section=segment(url).match(/^(.+?)[-_. ](\d+)$/)
  if (section) {
    const here=[segment(new URL(frame.url)),frame.title].map(v=>clean(v).match(/^(.+?)[-_. ](\d+)$/))
    if (here.some(m=>m && key(m[1])===key(section[1]) && Number(m[2])+1===Number(section[2]))) return 1
  }
  return 0
}

export function navigationArrived(frame,req,choice) {
  const target=compact(req.query)
  if (!target) return false
  const url=new URL(frame.url)
  const title=clean(frame.title)
  if (/^(?:40[0134]|50[0234]|page not found|access denied|无法访问|页面不存在)\b/i.test(title)) return false
  if (compact(segment(url))===target || title.split(/\s+[-–—:·•]\s+|[|｜]/).some(piece=>exact(piece,target))) return true
  // An exact label can legitimately open a page with an opaque path and
  // a different title. Require a confirmed navigation to that exact href.
  if (!choice || choice.rank<4 || !frame.text?.trim()) return false
  url.hash=''
  return url.href===choice.href && frame.url!==req.url
}
