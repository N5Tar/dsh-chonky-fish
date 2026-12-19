/**
 * 模型厂商和外部 MCP 的本地接口。DSH Host 和桌面页面宿主都调用这一份。
 */
import { ROUTES, DESKTOP } from '../../../core/contracts/spec.js'
import { listProviders, maskApiKey, publicProvider, readModelsState, saveModelsState } from '../models/store.js'
import { listRemoteModels, streamChat } from '../models/openai-stream.js'
import { deleteSession, listServers, publicServer, serverEnabled, readGoogleClient, readSession, saveGoogleClient, saveServers, saveSession, signedInIds } from '../mcp/store.js'
import { scopedServer, changeServers } from '../mcp/management.js'
import { resolveServerWithAuth } from '../mcp/auth.js'
import { listMcpTools } from '../mcp/client.js'
import { beginGoogleLogin, revokeToken } from '../mcp/google-oauth.js'
import { GOOGLE_MCP } from './presets.js'
import { connectionPage, connectionPageParts } from './pages.js'

function send(response, status, body, type = 'application/json; charset=utf-8') {
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
  response.end(typeof body === 'string' ? body : JSON.stringify(body))
}

function readJson(request, limit, signal) {
  let onAbort
  return new Promise((resolve, reject) => {
    onAbort = () => reject(signal.reason)
    signal?.addEventListener('abort', onAbort, { once: true })
    const chunks = []
    let size = 0
    request.on('data', chunk => {
      if (signal?.aborted) return
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('请求太大'), { status: 413 }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (signal?.aborted) return
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch { reject(Object.assign(new Error('请求不是 JSON'), { status: 400 })) }
    })
    request.on('error', reject)
  }).finally(() => signal?.removeEventListener('abort', onAbort))
}

function sentWith(baseUrl, apiKey) {
  return `\n本次发送：${baseUrl}，密钥 ${apiKey ? maskApiKey(apiKey) + '（' + apiKey.length + ' 位）' : '（空）'}`
}

export function createConnectionHandler({ modelsFile, mcpFile, readOnly = false, signal, fetchImpl, spawnImpl, openImpl, back = '', wrapPage = null, desktopMcp }) {
  const renderPage = kind => (typeof wrapPage === 'function' ? wrapPage(connectionPageParts({ kind, back })) : connectionPage({ kind, back }))
  // 宿主可在等待请求体、远端响应或 OAuth 回调时停用插件。每次写盘前再次检查。
  function assertWritable() {
    if (readOnly) throw Object.assign(new Error('READ_ONLY'), { status: 409 })
    signal?.throwIfAborted()
  }
  return async function handle(request, response) {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    const scope = desktopMcp && url.searchParams.get('scope') === 'work' ? 'work' : 'pet'
    try {
      if (scope === 'work' && !desktopMcp.workActive()) return send(response, 403, { ok: false, error: '工作台 MCP 插件未开启' })
      signal?.throwIfAborted()
      if (!['GET', 'HEAD'].includes(request.method)) assertWritable()
      if (url.pathname === ROUTES.modelsPage && request.method === 'GET') {
        send(response, 200, renderPage('models'), 'text/html; charset=utf-8')
        return
      }
      if (url.pathname === ROUTES.mcpPage && request.method === 'GET') {
        send(response, 200, renderPage('mcp'), 'text/html; charset=utf-8')
        return
      }
      if (url.pathname === ROUTES.models && request.method === 'GET') {
        const state = readModelsState(modelsFile)
        send(response, 200, {
          ok: true,
          activeId: state.activeId,
          providers: state.providers.map(publicProvider),
        })
        return
      }
      if (url.pathname === ROUTES.models && request.method === 'PUT') {
        const body = await readJson(request, 64 * 1024, signal)
        assertWritable()
        const state = saveModelsState(modelsFile, {
          providers: body.providers,
          activeId: body.activeId,
        })
        send(response, 200, {
          ok: true,
          activeId: state.activeId,
          providers: state.providers.map(publicProvider),
        })
        return
      }
      if (url.pathname === ROUTES.modelsCatalog && request.method === 'POST') {
        const body = await readJson(request, 8192, signal)
        signal?.throwIfAborted()
        const saved = body.id ? listProviders(modelsFile).find(item => item.id === body.id) : null
        const baseUrl = (typeof body.baseUrl === 'string' && body.baseUrl.trim()) || saved?.baseUrl || ''
        const apiKey = (typeof body.apiKey === 'string' && body.apiKey.trim()) || saved?.apiKey || ''
        if (!baseUrl) {
          send(response, 400, { ok: false, error: '请先填写 API 根地址' })
          return
        }
        const models = await listRemoteModels({ baseUrl, apiKey, fetchImpl, signal }).catch(error => {
          throw new Error(error.message + sentWith(baseUrl, apiKey))
        })
        assertWritable()
        if (saved && models.length) {
          const all = listProviders(modelsFile).map(item => item.id === saved.id ? { ...item, models } : item)
          saveModelsState(modelsFile, { providers: all })
        }
        send(response, 200, { ok: true, models })
        return
      }
      if (url.pathname === ROUTES.modelsProbe && request.method === 'POST') {
        const body = await readJson(request, 4096, signal)
        signal?.throwIfAborted()
        const provider = listProviders(modelsFile).find(item => item.id === body.id)
        if (!provider) {
          send(response, 404, { ok: false, error: '没有这个模型厂商' })
          return
        }
        const baseUrl = (typeof body.baseUrl === 'string' && body.baseUrl.trim()) || provider.baseUrl
        const model = (typeof body.model === 'string' && body.model.trim()) || provider.model
        const apiKey = (typeof body.apiKey === 'string' && body.apiKey.trim()) || provider.apiKey
        const text = await streamChat({
          baseUrl,
          apiKey,
          model,
          messages: [{ role: 'user', content: '只回复一个字：好' }],
          fetchImpl, signal,
        }).catch(error => {
          throw new Error(error.message + sentWith(baseUrl, apiKey))
        })
        signal?.throwIfAborted()
        send(response, 200, { ok: true, text, model })
        return
      }
      if (url.pathname === ROUTES.mcp && request.method === 'GET') {
        const client = readGoogleClient(mcpFile)
        send(response, 200, {
          ok: true,
          servers: listServers(mcpFile).map(row => desktopMcp ? scopedServer(row, scope) : publicServer(row)),
          ...(desktopMcp && { readOnly, scope, presets: GOOGLE_MCP.map(({ id, name }) => ({ id, name })),
            native: scope === 'work' ? await desktopMcp.native() : [] }),
          google: { clientId: client.clientId, hasSecret: Boolean(client.clientSecret), signedIn: signedInIds(mcpFile) },
        })
        return
      }
      if (desktopMcp && url.pathname === ROUTES.mcp && request.method === 'POST') {
        const body = await readJson(request, DESKTOP.mcp.requestBytes, signal)
        assertWritable()
        changeServers(mcpFile, scope, body)
        desktopMcp.changed(scope)
        send(response, 200, { ok: true })
        return
      }
      if (url.pathname === ROUTES.mcpGoogleClient && request.method === 'PUT') {
        const body = await readJson(request, 16 * 1024, signal)
        assertWritable()
        saveGoogleClient(mcpFile, { clientId: body.clientId, clientSecret: body.clientSecret })
        const client = readGoogleClient(mcpFile)
        send(response, 200, { ok: true, google: { clientId: client.clientId, hasSecret: Boolean(client.clientSecret) } })
        return
      }
      if (url.pathname === ROUTES.mcpGoogleAuth && request.method === 'POST') {
        const body = await readJson(request, 4096, signal)
        const service = GOOGLE_MCP.find(item => item.id === body.id)
        const client = readGoogleClient(mcpFile)
        if (!service) {
          send(response, 404, { ok: false, error: '没有这个谷歌服务' })
          return
        }
        if (!client.clientId || !client.clientSecret) {
          send(response, 400, { ok: false, error: '先保存 Google OAuth 客户端' })
          return
        }
        const login = await beginGoogleLogin({
          clientId: client.clientId,
          clientSecret: client.clientSecret,
          scopes: service.scopes,
          fetchImpl,
          openImpl, signal,
        })
        const token = await login.done
        assertWritable()
        if (!token.refresh_token) throw new Error('Google 没有返回刷新令牌，请重新同意授权')
        saveSession(mcpFile, service.id, {
          refreshToken: token.refresh_token,
          accessToken: token.access_token,
          expiresAt: Date.now() + (Number(token.expires_in) || 3600) * 1000,
        })
        const servers = listServers(mcpFile)
        const row = servers.find(item => item.id === service.id)
        if (!row) servers.push({ ...service, enabled: scope === 'pet', workEnabled: scope === 'work' })
        else if (desktopMcp) row[scope === 'work' ? 'workEnabled' : 'enabled'] = true
        saveServers(mcpFile, servers)
        desktopMcp?.changed()
        send(response, 200, { ok: true, id: service.id })
        return
      }
      if (url.pathname === ROUTES.mcpGoogleAuth && request.method === 'DELETE') {
        const body = await readJson(request, 4096, signal)
        const targetId = (typeof body.id === 'string' && body.id.trim()) || url.searchParams.get('id') || ''
        const service = GOOGLE_MCP.find(item => item.id === targetId)
        if (!service) {
          send(response, 404, { ok: false, error: '没有这个谷歌服务' })
          return
        }
        const current = listServers(mcpFile).find(item => item.id === service.id)
        if (serverEnabled(current, scope === 'work' ? 'pet' : 'work')) {
          return send(response, 409, { ok: false, error: '另一端仍在使用该授权，可在这里停用' })
        }
        const session = readSession(mcpFile, service.id)
        const revoked = session
          ? await revokeToken({ token: session.refreshToken || session.accessToken, fetchImpl, signal })
          : false
        assertWritable()
        deleteSession(mcpFile, service.id)
        saveServers(mcpFile, listServers(mcpFile).filter(item => item.id !== service.id))
        desktopMcp?.changed()
        send(response, 200, { ok: true, id: service.id, revoked })
        return
      }
      if (url.pathname === ROUTES.mcp && request.method === 'PUT') {
        const body = await readJson(request, 64 * 1024, signal)
        assertWritable()
        // Legacy connection pages edit the pet list only. They cannot grant
        // work access or accidentally delete a workbench server.
        const existing = listServers(mcpFile)
        const rows = (Array.isArray(body.servers) ? body.servers : []).map(row => {
          const previous = existing.find(s => s.id === row?.id)
          if (previous?.workEnabled) return { ...previous, enabled: row.enabled }
          return { ...row, workEnabled: false, workDisabledTools: undefined,
            env: previous?.command === row?.command && JSON.stringify(previous?.args) === JSON.stringify(row?.args) ? previous?.env : undefined,
            headers: previous?.url === row?.url ? previous?.headers : undefined }
        })
        for (const row of existing) if (row.workEnabled && !rows.some(s => s.id === row.id)) rows.push({ ...row, enabled: false })
        send(response, 200, { ok: true, servers: saveServers(mcpFile, rows).map(publicServer) })
        desktopMcp?.changed()
        return
      }
      if (url.pathname === ROUTES.mcpTools && request.method === 'POST') {
        const body = await readJson(request, 4096, signal)
        const server = listServers(mcpFile).find(item => item.id === body.id)
        if (!server) {
          send(response, 404, { ok: false, error: '没有这个 MCP' })
          return
        }
        if (!serverEnabled(server, scope)) {
          send(response, 400, { ok: false, error: '该 MCP 已断开，请先重新连接' })
          return
        }
        const deadline = AbortSignal.timeout(DESKTOP.mcp.probeMs)
        const probe = signal ? (desktopMcp ? AbortSignal.any([signal, deadline]) : signal) : deadline
        const auth = await resolveServerWithAuth(server, { mcpFile, fetchImpl, signal: probe })
        if (!auth.ok) return send(response, 401, { ok: false, error: '先用 Google 登录这个服务' })
        const tools = await listMcpTools(auth.server, { fetchImpl, spawnImpl, signal: probe })
        probe.throwIfAborted()
        send(response, 200, { ok: true, tools })
        return
      }
      send(response, 404, { ok: false, error: '没有这个接口' })
    } catch (error) {
      if (response.headersSent || response.destroyed) return
      if (signal?.aborted) return send(response, 503, { ok: false, error: 'CONNECTION_STOPPED' })
      send(response, error.status || 502, { ok: false, error: error.message || '连接失败' })
    }
  }
}
