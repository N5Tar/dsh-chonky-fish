/**
 * 外部 MCP 登记。传输只有 HTTP 和本机命令两种。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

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
  writeFileSync(file, JSON.stringify(document, null, 2) + '\n')
}

function clean(row) {
  if (!row || typeof row !== 'object') return null
  const name = typeof row.name === 'string' ? row.name.trim() : ''
  const transport = row.transport === 'stdio' ? 'stdio' : row.transport === 'http' ? 'http' : ''
  if (!name || !transport) return null
  const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : randomUUID()
  const disabled = row.enabled === false ? { enabled: false } : {}
  if (transport === 'http') {
    const url = typeof row.url === 'string' ? row.url.trim() : ''
    let parsed
    try { parsed = new URL(url) } catch { return null }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return { id, name, transport, url, ...disabled }
  }
  const command = typeof row.command === 'string' ? row.command.trim() : ''
  if (!command) return null
  const args = Array.isArray(row.args) ? row.args.filter(item => typeof item === 'string') : []
  return { id, name, transport, command, args, ...disabled }
}

export function listServers(file) {
  return readDocument(file).servers.map(clean).filter(Boolean)
}

export function saveServers(file, servers) {
  const document = readDocument(file)
  const saved = (Array.isArray(servers) ? servers : []).map(clean).filter(Boolean)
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
