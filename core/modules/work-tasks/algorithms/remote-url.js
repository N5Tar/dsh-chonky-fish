const hostPattern = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i
const partPattern = /^[A-Za-z0-9_.-]{1,100}$/

/** Parse only conventional HTTPS, SSH, or scp-style Git remotes. */
export function parseRemoteUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\u0000-\u001f]/.test(value)) return null
  let host, path
  try {
    const url = new URL(value)
    if (!['https:', 'ssh:'].includes(url.protocol) || url.password || url.port || url.search || url.hash
      || (url.protocol === 'https:' && url.username)
      || (url.protocol === 'ssh:' && url.username && decodeURIComponent(url.username) !== 'git')) return null
    host = url.hostname.toLowerCase()
    path = url.pathname.replace(/^\/+/, '')
  } catch {
    const match = /^(?:[^@/:]+@)?([^/:]+):([^?#]+)$/.exec(value)
    if (!match) return null
    host = match[1].toLowerCase()
    path = match[2]
  }
  if (!hostPattern.test(host) || host.includes('..')) return null
  const parts = path.replace(/\.git$/i, '').split('/')
  if (parts.length !== 2 || !parts.every(part => partPattern.test(part) && part !== '.' && part !== '..')) return null
  const [owner, repo] = parts
  return { host, owner, repo, remoteRef: `${owner}/${repo}` }
}
