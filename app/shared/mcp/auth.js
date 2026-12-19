import { DESKTOP } from '../../../core/contracts/spec.js'
import { GOOGLE_MCP } from '../connections/presets.js'
import { refreshAccess } from './google-oauth.js'
import { readGoogleClient, readSession, saveSession } from './store.js'

const GOOGLE_IDS = new Set(GOOGLE_MCP.map(item => item.id))

export async function resolveServerWithAuth(server, { mcpFile, fetchImpl = fetch, now = Date.now, signal, persist = true }) {
  signal?.throwIfAborted()
  if (!GOOGLE_IDS.has(server.id)) return { ok: true, server: { ...server } }
  const session = readSession(mcpFile, server.id)
  const client = readGoogleClient(mcpFile)
  if (!session || !client.clientId) {
    return { ok: false, skipped: true, reason: '未登录 Google 服务' }
  }
  const currentTime = now()
  if (session.accessToken && Number(session.expiresAt) > currentTime + DESKTOP.mcp.refreshBeforeMs) {
    return { ok: true, server: { ...server, accessToken: session.accessToken }, expiresAt: session.expiresAt }
  }
  const fresh = await refreshAccess({
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    refreshToken: session.refreshToken,
    fetchImpl, signal,
  })
  signal?.throwIfAborted()
  const nextAccess = fresh.access_token || session.accessToken || ''
  if (!nextAccess) throw new Error('Google 刷新令牌未返回 access_token')
  const nextRefresh = fresh.refresh_token || session.refreshToken
  const nextExpiresAt = currentTime + (Number(fresh.expires_in) || 3600) * 1000
  if (persist && readSession(mcpFile, server.id)?.refreshToken === session.refreshToken) saveSession(mcpFile, server.id, {
    refreshToken: nextRefresh,
    accessToken: nextAccess,
    expiresAt: nextExpiresAt,
  })
  return { ok: true, server: { ...server, accessToken: nextAccess }, expiresAt: nextExpiresAt }
}
