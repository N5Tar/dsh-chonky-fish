/**
 * 谷歌 MCP 的 OAuth。授权服务器是 accounts.google.com，没有动态客户端注册。
 * 桌面用本机回环地址收回授权码，并带 PKCE 和 offline，以便拿到刷新令牌。
 */
import { once } from 'node:events'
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

export async function exchangeCode({ clientId, clientSecret, code, redirectUri, codeVerifier, fetchImpl = fetch, signal }) {
  signal?.throwIfAborted()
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
    ...(signal ? { signal } : {}),
  })
  const payload = await response.json()
  signal?.throwIfAborted()
  if (!response.ok) throw new Error(payload.error_description || payload.error || 'Google 登录失败')
  return payload
}

export async function refreshAccess({ clientId, clientSecret, refreshToken, fetchImpl = fetch, signal }) {
  signal?.throwIfAborted()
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
    ...(signal ? { signal } : {}),
  })
  const payload = await response.json()
  signal?.throwIfAborted()
  if (!response.ok) throw new Error(payload.error_description || payload.error || 'Google 登录已失效')
  return payload
}

export async function revokeToken({ token, fetchImpl = fetch, signal }) {
  signal?.throwIfAborted()
  if (!token) return false
  try {
    const body = new URLSearchParams({ token })
    const response = await fetchImpl(REVOKE, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      ...(signal ? { signal } : {}),
    })
    signal?.throwIfAborted()
    return Boolean(response?.ok)
  } catch {
    signal?.throwIfAborted()
    return false
  }
}

function openSystemBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
  spawn(command, [url], { stdio: 'ignore', detached: true }).unref()
}

export async function beginGoogleLogin({ clientId, clientSecret, scopes, fetchImpl, openImpl = openSystemBrowser, timeoutMs = 180000, signal }) {
  signal?.throwIfAborted()
  const verifier = base64url(randomBytes(32))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  const state = base64url(randomBytes(16))
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const redirectUri = `http://127.0.0.1:${server.address().port}/callback`
  let url
  try {
    // 绑定端口期间也可能被取消，此时不要再打开系统浏览器。
    signal?.throwIfAborted()
    url = authorizationUrl({ clientId, redirectUri, scopes, state, codeChallenge: challenge })
  } catch (error) {
    server.close()
    throw error
  }
  const callback = new Promise((resolve, reject) => {
    const timer = setTimeout(() => cancel(new Error('Google 登录超时')), timeoutMs)
    timer.unref?.()
    const onAbort = () => cancel(signal.reason)
    function close() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      server.close()
    }
    function cancel(reason) {
      close()
      server.closeAllConnections?.()
      reject(reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    server.once('error', cancel)
    server.on('request', (request, response) => {
      const callbackUrl = new URL(request.url || '/', 'http://127.0.0.1')
      if (callbackUrl.pathname !== '/callback') {
        response.writeHead(404)
        response.end()
        return
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' })
      response.end('<!doctype html><meta charset="utf-8"><title>大肥鱼</title><p>Google 登录完成，可以回到大肥鱼。</p>',
        () => server.closeAllConnections?.())
      close()
      if (callbackUrl.searchParams.get('state') !== state) {
        reject(new Error('Google 登录状态不一致'))
        return
      }
      const error = callbackUrl.searchParams.get('error')
      if (error) {
        reject(new Error(callbackUrl.searchParams.get('error_description') || error))
        return
      }
      resolve(callbackUrl.searchParams.get('code'))
    })
    try { openImpl(url) } catch (error) { cancel(error) }
  })
  const done = callback.then(code => exchangeCode({ clientId, clientSecret, code, redirectUri, codeVerifier: verifier, fetchImpl, signal }))
  return { url, redirectUri, done }
}
