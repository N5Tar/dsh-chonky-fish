/**
 * 谷歌 MCP 的 OAuth。授权服务器是 accounts.google.com，没有动态客户端注册。
 * 桌面用本机回环地址收回授权码，并带 PKCE 和 offline，以便拿到刷新令牌。
 */
import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'

const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN = 'https://oauth2.googleapis.com/token'
const REVOKE = 'https://oauth2.googleapis.com/revoke'

function base64url(buffer) {
  return Buffer.from(buffer).toString('base64url')
}

export function authorizationUrl({ clientId, redirectUri, scopes, state, codeChallenge }) {
  const url = new URL(AUTHORIZE)
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', scopes.join(' '))
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('access_type', 'offline')
  url.searchParams.set('prompt', 'consent')
  return url.toString()
}

export async function exchangeCode({ clientId, clientSecret, code, redirectUri, codeVerifier, fetchImpl = fetch }) {
  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  })
  const response = await fetchImpl(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error_description || payload.error || 'Google 登录失败')
  return payload
}

export async function refreshAccess({ clientId, clientSecret, refreshToken, fetchImpl = fetch }) {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  })
  const response = await fetchImpl(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error_description || payload.error || 'Google 登录已失效')
  return payload
}

export async function revokeToken({ token, fetchImpl = fetch }) {
  if (!token) return false
  try {
    const body = new URLSearchParams({ token })
    const response = await fetchImpl(REVOKE, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    })
    return Boolean(response?.ok)
  } catch {
    return false
  }
}

function openSystemBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
  spawn(command, [url], { stdio: 'ignore', detached: true }).unref()
}

export function beginGoogleLogin({ clientId, clientSecret, scopes, fetchImpl, openImpl = openSystemBrowser, timeoutMs = 180000 }) {
  const verifier = base64url(randomBytes(32))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  const state = base64url(randomBytes(16))
  const server = createServer()
  const closed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      server.close()
      reject(new Error('Google 登录超时'))
    }, timeoutMs)
    timer.unref?.()
    server.on('request', (request, response) => {
      const url = new URL(request.url || '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        response.writeHead(404)
        response.end()
        return
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end('<!doctype html><meta charset="utf-8"><title>大肥鱼</title><p>Google 登录完成，可以回到大肥鱼。</p>')
      clearTimeout(timer)
      server.close()
      if (url.searchParams.get('state') !== state) {
        reject(new Error('Google 登录状态不一致'))
        return
      }
      const error = url.searchParams.get('error')
      if (error) {
        reject(new Error(url.searchParams.get('error_description') || error))
        return
      }
      resolve(url.searchParams.get('code'))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      const redirectUri = `http://127.0.0.1:${port}/callback`
      const url = authorizationUrl({ clientId, redirectUri, scopes, state, codeChallenge: challenge })
      openImpl(url)
      resolve({
        url,
        redirectUri,
        done: closed.then(code => exchangeCode({ clientId, clientSecret, code, redirectUri, codeVerifier: verifier, fetchImpl })),
      })
    })
  })
}
