/**
 * 外部 MCP 登记。传输只有 HTTP 和本机命令两种。
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { GOOGLE_MCP } from '../connections/presets.js'

function readDocument(file) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return {
      servers: Array.isArray(raw?.servers) ? raw.servers : [],
      google: raw?.google && typeof raw.google === 'object' ? raw.google : {},
      sessions: raw?.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
    }
  } catch {
    return { servers: [], google: {}, sessions: {} }
  }
}

function writeDocument(file, document) {
  mkdirSync(dirname(file), { recursive: true })
  // The CLI adapters may read while the settings owner is saving or refreshing OAuth.
  const tmp = file + '.' + randomUUID()
  try {
    writeFileSync(tmp, JSON.stringify(document, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    renameSync(tmp, file)
  } finally { rmSync(tmp, { force: true }) }
}

export function serverEnabled(server, target) {
  return !!server && (target === 'work' ? server.workEnabled === true : server.enabled !== false)
}

export function toolEnabled(server, name, target = 'pet') {
  return !(target === 'work' ? server.workDisabledTools : server.disabledTools)?.includes(name)
}

export function publicServer({ env, headers, ...server }) {
  const keys = Object.keys(env ?? headers ?? {})
  return keys.length ? { ...server, secretKeys: keys } : server
}

function variables(value, http) {
  if (value == null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) return null
  for (const [key, v] of Object.entries(value)) {
    if (typeof v !== 'string' || v.includes('\0') || (http
      ? !/^[a-zA-Z0-9_-]+$/.test(key) || /[\r\n]/.test(v) || /^(host|content-length|transfer-encoding|connection|mcp-session-id)$/i.test(key)
      : !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key))) return null
  }
  return value
}

export function cleanServer(row) {
  if (!row || typeof row !== 'object') return null
  const name = typeof row.name === 'string' ? row.name.trim() : ''
  const transport = row.transport === 'stdio' ? 'stdio' : row.transport === 'http' ? 'http' : ''
  if (!name || !transport) return null
  const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : randomUUID()
  // Rows predating desktop scopes belonged to the companion alone.
  const common = { id, name, transport, ...(row.enabled === false && { enabled: false }),
    ...(row.workEnabled === true && { workEnabled: true }) }
  for (const key of ['disabledTools', 'workDisabledTools']) {
    if (Array.isArray(row[key]) && row[key].length) common[key] = [...new Set(row[key].filter(x => typeof x === 'string'))]
  }
  const google = GOOGLE_MCP.find(item => item.id === id)
  if (google && (transport !== 'http' || row.url !== google.url)) return null
  if (transport === 'http') {
    const url = typeof row.url === 'string' ? row.url.trim() : ''
    let parsed
    try { parsed = new URL(url) } catch { return null }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const headers = variables(row.headers, true)
    if (headers === null || parsed.username || parsed.password) return null
    return { ...common, url, ...(headers && !google && { headers }) }
  }
  const command = typeof row.command === 'string' ? row.command.trim() : ''
  if (!command) return null
  const args = Array.isArray(row.args) ? row.args.filter(item => typeof item === 'string') : []
  const env = variables(row.env, false)
  if (env === null || command.includes('\0') || args.some(arg => arg.includes('\0'))) return null
  return { ...common, command, args, ...(env && { env }) }
}

export function listServers(file) {
  return readDocument(file).servers.map(cleanServer).filter(Boolean)
}

export function saveServers(file, servers) {
  const document = readDocument(file)
  const saved = (Array.isArray(servers) ? servers : []).map(cleanServer).filter(Boolean)
  writeDocument(file, { ...document, servers: saved })
  return saved
}

export function readGoogleClient(file) {
  const google = readDocument(file).google
  return {
    clientId: typeof google.clientId === 'string' ? google.clientId : '',
    clientSecret: typeof google.clientSecret === 'string' ? google.clientSecret : '',
  }
}

export function saveGoogleClient(file, { clientId, clientSecret }) {
  const document = readDocument(file)
  const previous = readGoogleClient(file)
  const nextSecret = typeof clientSecret === 'string' && clientSecret.trim() ? clientSecret.trim() : previous.clientSecret
  writeDocument(file, {
    ...document,
    google: { clientId: String(clientId || '').trim(), clientSecret: nextSecret },
  })
}

export function signedInIds(file) {
  const sessions = readDocument(file).sessions
  return Object.keys(sessions).filter(id => typeof sessions[id]?.refreshToken === 'string' && sessions[id].refreshToken)
}

export function readSession(file, id) {
  const session = readDocument(file).sessions[id]
  return session && typeof session.refreshToken === 'string' ? session : null
}

export function saveSession(file, id, session) {
  const document = readDocument(file)
  writeDocument(file, {
    ...document,
    sessions: {
      ...document.sessions,
      [id]: {
        refreshToken: session.refreshToken,
        accessToken: session.accessToken || '',
        expiresAt: session.expiresAt || 0,
      },
    },
  })
}

export function deleteSession(file, id) {
  const document = readDocument(file)
  const hadSession = Object.prototype.hasOwnProperty.call(document.sessions, id)
  if (!hadSession) return false
  const nextSessions = { ...document.sessions }
  delete nextSessions[id]
  writeDocument(file, { ...document, sessions: nextSessions })
  return true
}
