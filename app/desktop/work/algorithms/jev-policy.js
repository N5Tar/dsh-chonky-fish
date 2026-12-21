// Pure safety boundaries and structured goal validation for JEV.
// No URL clustering, no site-specific rules, no business ranking heuristics:
// the local model selects directly from safe accessibilityTree nodes via merge-tournament.
const norm = x => String(x || '').normalize('NFKC').trim().toLowerCase()
const clean = (x, n = 100) => String(x || '').replace(/[\s\x00-\x1f]+/g, ' ').replace(/[<>]/g, '').trim().slice(0, n)
const plain = x => typeof x === 'string' && x.trim() && !/[\x00-\x1f<>]/.test(x)

const sensitive = /验证码|密码|口令|密钥|password|secret|api[_ -]?key|authorization|token=|https?:\/\/[^\s/]*@/i
const mutating = /(?:^|[\s/_.?&=-])(?:sign(?:in|out|up)|login|logout|oauth|auth|pay|buy|cart|checkout|delete|remove|create|settings|subscribe|account|password|invite|confirm|token|session|upload|download|send|submit)(?:$|[\s/_.?&=-])|登录|注册|退出|上传|下载|付款|下单|购买|删除|发送|提交表单|\.(?:zip|exe|msi|pdf|dmg|pkg|gz|rar|bin)(?:$|[?#])/i
const verification = /异常流量|人机验证|验证您是真人|安全验证|验证码登录|unusual traffic|verify (you are|that you are) human|not a robot|before you continue to/i

export function isSafePrompt(raw) {
  return typeof raw === 'string' && !!raw.trim() && !raw.includes('\0') && !sensitive.test(raw) && !mutating.test(raw)
}

export function publicAddress(raw) {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' || u.username || u.password || u.port ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) ||
        /\.(?:lan|local|internal|localhost|home|arpa)$/.test(u.hostname) ||
        mutating.test(decodeURIComponent(u.pathname + u.search))) return
    u.hash = ''
    return u
  } catch {}
}

export function validDomain(value) {
  if (typeof value !== 'string') return ''
  const host = norm(value).replace(/^www\./, '')
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) || /\.(?:lan|local|internal|localhost|home|arpa)$/.test(host)) return ''
  return host
}

export function matchesDomain(rawUrl, domain) {
  const target = validDomain(domain)
  const u = publicAddress(rawUrl)
  if (!target || !u) return false
  const host = u.hostname.toLowerCase()
  return host === target || host.endsWith('.' + target)
}

export const publisher = url => publicAddress(url)?.hostname.replace(/^www\./, '')

export const accessCheck = frame => verification.test(
  (frame.title || '') + ' ' + String(frame.text || '').slice(0, 800)) ||
  /\/(?:sorry|challenge|captcha)(?:[/?]|$)/i.test(frame.url || '')

export function researchGoals(supplied) {
  if (supplied == null) return []
  if (!Array.isArray(supplied)) throw Error('Expected a list of evidence goals')
  return supplied.map(input => {
    if (!input || typeof input !== 'object' || !plain(input.focus) ||
        Object.keys(input).some(k => !['path', 'focus', 'count', 'filter', 'search', 'domain', 'distinctSources'].includes(k))) {
      throw Error('Expected a public information goal')
    }
    const { path = [], focus, count, filter, search, domain, distinctSources } = input
    if (!Array.isArray(path) || path.some(p => !plain(p) || sensitive.test(p) || /https?:\/\//i.test(p)) ||
        [filter, search].some(s => s != null && (!plain(s) || sensitive.test(s) || /https?:\/\//i.test(s))) ||
        (domain != null && !validDomain(domain)) ||
        (count != null && (!Number.isSafeInteger(count) || count < 1)) ||
        (distinctSources != null && typeof distinctSources !== 'boolean')) {
      throw Error('Invalid research scope')
    }
    return {
      focus: focus.trim(),
      path: path.map(p => p.trim()),
      count,
      filter: filter?.trim(),
      search: search?.trim(),
      domain: domain ? validDomain(domain) : undefined,
      distinctSources: !!distinctSources,
    }
  })
}

// Group goals sharing the same entry (search, domain) so they execute discovery once
// before branching in parallel. Independent searches run concurrently.
export function researchGroups(goals) {
  const groups = new Map()
  for (const [i, goal] of goals.entries()) {
    const key = (goal.search ? norm(goal.search).replace(/\s+/gu, ' ') : '') + '\n' + (goal.domain || '')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(i)
  }
  const indices = [...groups.values()]
  const baseKey = '\n'
  if (groups.has(baseKey) && indices[0] !== groups.get(baseKey)) {
    indices.splice(indices.indexOf(groups.get(baseKey)), 1)
    indices.unshift(groups.get(baseKey))
  }
  return { goals, groups: indices }
}

function citedHost(node) {
  const sample = (node.citation || '')
  if (!sample) return ''
  const explicit = sample.match(/https:\/\/([a-z0-9.-]+)(?=[/ ›\s]|$)/i)?.[1]
  if (explicit) return validDomain(explicit)
  const bare = sample.match(/(?:^|[\s(])([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=[/ ›\s)]|$)/i)?.[1]
  return bare ? validDomain(bare) : ''
}

function citedMatchesDomain(node, domain) {
  const cited = citedHost(node)
  if (cited && matchesDomain('https://' + cited, domain)) return true
  const explicit = (node.name || '').match(/https:\/\/([a-z0-9.-]+)(?=[/ ›\s]|$)/i)?.[1]
  return Boolean(explicit && matchesDomain('https://' + explicit, domain))
}

function isFirstPartyRedirect(url, pageOrigin) {
  if (url.origin !== pageOrigin || !url.search) return false
  return !/^\/(?:search|s|images|videos|news|maps|shop|translate)(?:\/|$)/i.test(url.pathname)
}

function uniqueLabel(seen, base) {
  let label = base
  for (let n = 2; seen.has(label); n++) label = base + ' #' + n
  seen.add(label)
  return label
}

// Pure safety filter over the unified accessibilityTree nodes.
// Preserves original document order; lets JEV's merge-tournament make every choice.
export function safeActions(frame, {
  sameOrigin = true,
  allowExternal = false,
  domain = '',
  excludeNav = false,
  linksOnly = false,
  visited = new Set(),
  excludeHosts = new Set(),
} = {}) {
  const pageUrl = publicAddress(frame.url)
  if (!pageUrl) return []
  const pageHost = publisher(pageUrl.href)
  const targetHost = validDomain(domain)
  const seenLabels = new Set()
  const seenUrls = new Set()
  const actions = []
  for (const node of (frame.nodes || [])) {
    if (node.search || !node.ref) continue
    if (excludeNav && node.inNav) continue
    const name = clean(node.name, 90)
    if (!name || mutating.test(name) || sensitive.test(name)) continue
    if (node.href) {
      const u = publicAddress(node.href)
      if (!u || u.href === pageUrl.href || visited.has(u.href) || seenUrls.has(u.href)) continue
      const isSame = u.origin === pageUrl.origin
      let host = publisher(u.href)
      let opaque = false
      if (targetHost) {
        const direct = matchesDomain(u.href, targetHost)
        opaque = !direct && isFirstPartyRedirect(u, pageUrl.origin) && citedMatchesDomain(node, targetHost)
        if (!direct && !opaque) continue
        if (opaque) host = targetHost
      } else if (allowExternal) {
        if (isSame) {
          const cited = citedHost(node)
          if (!cited || cited === pageHost || excludeHosts.has(cited) ||
              /^\/(?:search|s|images|videos|news|maps|shop|translate)(?:\/|$)/i.test(u.pathname)) continue
          opaque = true
          host = cited
        } else if (excludeHosts.has(host)) {
          continue
        }
      } else if (sameOrigin && !isSame) {
        continue
      }
      seenUrls.add(u.href)
      const dest = opaque ? host : (isSame ? clean(u.pathname + u.search, 60) : u.hostname + clean(u.pathname, 40))
      const label = uniqueLabel(seenLabels, '[' + node.role + '] ' + name + (dest ? ' (' + dest + ')' : ''))
      actions.push({
        op: 'navigate',
        ref: node.ref,
        href: u.href,
        url: u.href,
        host,
        opaque,
        role: node.role,
        name,
        label,
      })
    } else if (!linksOnly && !targetHost && !allowExternal) {
      const label = uniqueLabel(seenLabels, '[' + node.role + '] ' + name)
      actions.push({
        op: 'click',
        ref: node.ref,
        role: node.role,
        name,
        label,
      })
    }
  }
  return actions
}

export function safeSearchInputs(frame) {
  return (frame.nodes || []).filter(n => n.search && n.ref && !mutating.test(n.name || ''))
}
