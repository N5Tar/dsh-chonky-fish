/**
 * 桌面版外部 MCP 工具装配：从 resources.paths.mcp 读取用户已配置的 HTTP / stdio 服务，
 * 清洗工具名并注册给鱼鱼（mcp__<server>__<tool>）。Google 服务自动带 OAuth 令牌并在过期时刷新。
 */
import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { callMcpTool, listMcpTools } from '../../shared/mcp/client.js'
import { refreshAccess } from '../../shared/mcp/google-oauth.js'
import { listServers, readGoogleClient, readSession, saveSession } from '../../shared/mcp/store.js'
import { GOOGLE_MCP } from '../../shared/connections/presets.js'

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_SERVER_TIMEOUT_MS = 10_000
const GOOGLE_IDS = new Set(GOOGLE_MCP.map(item => item.id))

function cleanSegment(value) {
  return String(value || '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export function sanitizeMcpToolName(server, toolName, usedNames = new Set()) {
  const rawSeed = `${server?.id || server?.name || 'server'}:${toolName || 'tool'}`
  const hash = createHash('sha256').update(rawSeed).digest('hex').slice(0, 6)
  const serverPart = cleanSegment(server?.name) || cleanSegment(server?.id) || `s_${hash}`
  const toolPart = cleanSegment(toolName) || `t_${hash}`
  let base = `mcp__${serverPart}__${toolPart}`.replace(/[^a-zA-Z0-9_-]/g, '_')
  if (base.length > 64) {
    base = `${base.slice(0, 57)}_${hash}`
  }
  let candidate = base
  let counter = 2
  while (usedNames.has(candidate)) {
    const suffix = `_${counter}`
    candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`
    counter += 1
  }
  usedNames.add(candidate)
  return candidate
}

function readMtimeMs(file) {
  if (!file) return null
  try {
    return statSync(file).mtimeMs
  } catch {
    return null
  }
}

function formatMcpCallResult(result) {
  if (result == null) return ''
  if (typeof result === 'string') return result
  const parts = []
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      } else if (block.type === 'resource' && block.resource?.text) {
        parts.push(String(block.resource.text))
      } else {
        try { parts.push(JSON.stringify(block)) } catch { /* ignore */ }
      }
    }
  }
  if (!parts.length && result.structuredContent !== undefined) {
    try { parts.push(JSON.stringify(result.structuredContent, null, 2)) } catch { /* ignore */ }
  }
  const body = parts.length ? parts.join('\n') : JSON.stringify(result)
  return result.isError ? `MCP 工具返回错误：\n${body}` : body
}

function withTimeoutSignal(externalSignal, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('MCP 请求超时')), timeoutMs)
  timer.unref?.()
  const onAbort = () => controller.abort(externalSignal.reason)
  if (externalSignal) {
    if (externalSignal.aborted) onAbort()
    else externalSignal.addEventListener('abort', onAbort, { once: true })
  }
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer)
      if (externalSignal) externalSignal.removeEventListener('abort', onAbort)
    },
  }
}

async function resolveServerWithAuth(server, { mcpFile, fetchImpl, now, signal }) {
  signal.throwIfAborted()
  if (!GOOGLE_IDS.has(server.id)) return { ok: true, server: { ...server } }
  const session = readSession(mcpFile, server.id)
  const client = readGoogleClient(mcpFile)
  if (!session || !client.clientId) {
    return { ok: false, skipped: true, reason: '未登录 Google 服务' }
  }
  const currentTime = now()
  if (session.accessToken && Number(session.expiresAt) > currentTime + 30_000) {
    return { ok: true, server: { ...server, accessToken: session.accessToken } }
  }
  const fresh = await refreshAccess({
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    refreshToken: session.refreshToken,
    fetchImpl: (url, options) => fetchImpl(url, { ...options, signal }),
  })
  signal.throwIfAborted()
  const nextAccess = fresh.access_token || session.accessToken || ''
  if (!nextAccess) throw new Error('Google 刷新令牌未返回 access_token')
  const nextRefresh = fresh.refresh_token || session.refreshToken
  const nextExpiresAt = currentTime + (Number(fresh.expires_in) || 3600) * 1000
  saveSession(mcpFile, server.id, {
    refreshToken: nextRefresh,
    accessToken: nextAccess,
    expiresAt: nextExpiresAt,
  })
  return { ok: true, server: { ...server, accessToken: nextAccess } }
}

export async function install(runtime, context = {}) {
  const readOnly = Boolean(context.hostMode?.readOnly || runtime.readOnly)
  if (readOnly) {
    return {
      refresh: async () => [],
      listRegistered: () => [],
      close() {},
    }
  }

  const mcpFile = context.resources?.paths?.mcp
  const fetchImpl = context.fetchImpl || fetch
  const spawnImpl = context.spawnImpl
  const now = context.now || Date.now
  const cacheTtlMs = Number.isFinite(context.mcpCacheTtlMs) && context.mcpCacheTtlMs > 0
    ? context.mcpCacheTtlMs
    : DEFAULT_CACHE_TTL_MS
  const serverTimeoutMs = Number.isFinite(context.mcpServerTimeoutMs) && context.mcpServerTimeoutMs > 0
    ? context.mcpServerTimeoutMs
    : DEFAULT_SERVER_TIMEOUT_MS
  const warn = (...args) => {
    try { context.logger?.warn?.(...args) } catch { /* ignore */ }
  }

  const registered = []
  const listRegistered = () => registered.map(entry => entry.def.name)
  let lastRefreshAt = 0
  let lastMtimeMs = null
  let refreshing = null
  let closed = false
  const lifetime = new AbortController()

  function disposeCurrent() {
    while (registered.length) {
      const { dispose } = registered.pop()
      try { dispose() } catch { /* ignore */ }
    }
  }

  function registerBatch(defs) {
    try {
      for (const def of defs) registered.push({ def, dispose: runtime.tools.register(def) })
    } catch (error) {
      disposeCurrent()
      throw error
    }
  }

  function replaceTools(defs) {
    // 同步交换，不在半批工具可见时让出事件循环。冲突只撤销本插件的登记。
    const previous = registered.map(entry => entry.def)
    disposeCurrent()
    try {
      registerBatch(defs)
    } catch (error) {
      registerBatch(previous)
      throw error
    }
  }

  function buildToolDefinition(serverMeta, mcpTool, registeredName) {
    const parameters = mcpTool.inputSchema && typeof mcpTool.inputSchema === 'object'
      ? mcpTool.inputSchema
      : { type: 'object', properties: {} }
    return {
      name: registeredName,
      description: [
        `[MCP:${serverMeta.name}] ${mcpTool.description || mcpTool.name}`.trim(),
        `原始工具名：${mcpTool.name}`,
      ].join('\n'),
      parameters,
      output: {
        render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : formatMcpCallResult(value) }],
      },
      async execute(args = {}, exec = {}) {
        const currentServers = mcpFile ? listServers(mcpFile) : []
        const latest = currentServers.find(item => item.id === serverMeta.id)
        if (!latest || latest.enabled === false) return `MCP 服务 ${serverMeta.name} 已断开，无法调用`
        const signal = exec?.signal ? AbortSignal.any([lifetime.signal, exec.signal]) : lifetime.signal
        const timeout = withTimeoutSignal(signal, serverTimeoutMs)
        try {
          const auth = await resolveServerWithAuth(latest, { mcpFile, fetchImpl, now, signal: timeout.signal })
          if (!auth.ok) return `MCP 服务 ${serverMeta.name} 尚未登录，无法调用`
          timeout.signal.throwIfAborted()
          const result = await callMcpTool(auth.server, mcpTool.name, args, {
            fetchImpl,
            ...(spawnImpl ? { spawnImpl } : {}),
            signal: timeout.signal,
          })
          return formatMcpCallResult(result)
        } finally {
          timeout.cleanup()
        }
      },
    }
  }

  async function refresh() {
    if (closed) return []
    if (refreshing) return refreshing
    refreshing = (async () => {
      const startedAt = now()
      const currentMtime = readMtimeMs(mcpFile)
      const servers = mcpFile ? listServers(mcpFile) : []
      if (!servers.length) {
        disposeCurrent()
        lastRefreshAt = startedAt
        lastMtimeMs = currentMtime
        return []
      }

      const settled = await Promise.allSettled(servers.map(async server => {
        if (server.enabled === false) return { server, tools: [], skipped: true }
        const timeout = withTimeoutSignal(lifetime.signal, serverTimeoutMs)
        try {
          const auth = await resolveServerWithAuth(server, { mcpFile, fetchImpl, now, signal: timeout.signal })
          if (!auth.ok) return { server, tools: [], skipped: true }
          timeout.signal.throwIfAborted()
          const tools = await listMcpTools(auth.server, {
            fetchImpl,
            ...(spawnImpl ? { spawnImpl } : {}),
            signal: timeout.signal,
          })
          return { server, tools }
        } finally {
          timeout.cleanup()
        }
      }))

      if (closed) return []

      const usedNames = new Set()
      const nextDefs = []
      settled.forEach((entry, index) => {
        const server = servers[index]
        if (entry.status === 'rejected') {
          warn(`[desktop/mcp] 服务 ${server.name || server.id} 工具刷新失败`, entry.reason)
          return
        }
        const { tools } = entry.value
        for (const tool of tools) {
          const registeredName = sanitizeMcpToolName(server, tool.name, usedNames)
          nextDefs.push(buildToolDefinition(server, tool, registeredName))
        }
      })

      replaceTools(nextDefs)
      lastRefreshAt = startedAt
      lastMtimeMs = currentMtime
      return listRegistered()
    })().finally(() => {
      refreshing = null
    })
    return refreshing
  }

  function isStale() {
    if (!lastRefreshAt) return true
    if (now() - lastRefreshAt >= cacheTtlMs) return true
    return readMtimeMs(mcpFile) !== lastMtimeMs
  }

  const unsubscribeTurnStart = runtime.on('turn/start', () => {
    if (closed) return
    if (isStale()) void refresh().catch(error => warn('[desktop/mcp] 刷新失败', error))
  })

  await refresh().catch(error => warn('[desktop/mcp] 初始化刷新失败', error))

  return {
    refresh,
    listRegistered,
    close() {
      closed = true
      lifetime.abort()
      try { unsubscribeTurnStart?.() } catch { /* ignore */ }
      disposeCurrent()
      return refreshing
    },
  }
}
