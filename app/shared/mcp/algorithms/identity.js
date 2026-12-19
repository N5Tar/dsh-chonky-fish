import { createHash } from 'node:crypto'
import { basename } from 'node:path'

function digest(input) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

// A work bridge is valid for exactly this tool policy and destination.
// Pet-only changes must not restart warm work sessions.
export function workIdentity({ id, name, command, args, env, url, headers, workDisabledTools }) {
  return digest([id, name, command, args, env, url, headers, workDisabledTools])
}

export function petIdentity(servers) {
  return digest(servers.filter(server => server.enabled !== false)
    .map(({ workEnabled, workDisabledTools, ...server }) => server))
}

export function serverKey({ id, name }) {
  const slug = name.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 16)
  return 'fish_' + (slug || 'mcp') + '_' + digest(id).slice(0, 10)
}

export function endpoint(server) {
  const url = server.url || server.serverUrl
  const entries = values => Object.entries(values ?? {}).sort(([a], [b]) => a.localeCompare(b))
  if (url) {
    try {
      return digest([new URL(url).href, entries(server.headers ?? server.http_headers),
        server.bearer_token_env_var, entries(server.env_http_headers)])
    } catch { return null }
  }
  if (typeof server.command !== 'string') return null
  return digest([server.command, server.args ?? [], entries(server.env), server.cwd, server.env_vars])
}

export function workDeclarations(servers, native) {
  const names = new Set(native.map(row => row.name))
  const used = new Set(native.map(row => row.endpoint).filter(Boolean))
  const declarations = []
  for (const server of servers) {
    const key = serverKey(server)
    const dest = endpoint(server)
    if (names.has(key) || used.has(dest)) continue
    if (server.command && basename(server.command) === 'cua-driver' && server.args?.includes('mcp') &&
      native.some(row => row.computer && row.enabled)) continue
    names.add(key)
    used.add(dest)
    declarations.push({ key, identity: workIdentity(server) })
  }
  return declarations
}
