/**
 * companion.cua-tools 插件装配：
 * 为大肥鱼陪伴对话注册 cua__* 桌面操控工具，复用按需拉起的长连接 stdio 会话，
 * 并在返回层通过 cuaRegistry.formatOutput 保护上下文不被原始截图 base64 撑爆。
 */
import { statSync } from 'node:fs'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { cuaRegistry } from '../../../core/modules/cua/registry.js'
import { readCuaConfig } from '../../shared/cua/store.js'
import { resolveCuaBinary } from '../../shared/cua/driver.js'
import { createCuaSession } from '../../shared/cua/session.js'

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000

function cleanSegment(value) {
  return String(value || '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export function sanitizeCuaToolName(rawName, usedNames = new Set()) {
  const prefix = DESKTOP.cua.toolPrefix
  const part = cleanSegment(rawName) || 'tool'
  let base = `${prefix}${part}`
  if (base.length > 64) base = base.slice(0, 64)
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

function petFingerprint(config) {
  return JSON.stringify({
    backend: config.backend,
    binaryPath: config.binaryPath,
    deliveryMode: config.deliveryMode,
    pet: config.scopes.pet,
  })
}

export async function install(runtime, context = {}) {
  const readOnly = Boolean(context.hostMode?.readOnly || runtime.readOnly)
  if (readOnly) {
    return {
      refresh: async () => [],
      changed: async () => [],
      listRegistered: () => [],
      close() {},
    }
  }

  const cuaFile = context.resources?.paths?.cua
  const now = context.now || Date.now
  const spawnImpl = context.spawnImpl
  const idleMs = Number.isFinite(context.cuaIdleMs) ? context.cuaIdleMs : DESKTOP.cua.idleSessionMs
  const requestTimeoutMs = Number.isFinite(context.cuaTimeoutMs) ? context.cuaTimeoutMs : DESKTOP.cua.toolTimeoutMs
  const cacheTtlMs = Number.isFinite(context.cuaCacheTtlMs) && context.cuaCacheTtlMs > 0
    ? context.cuaCacheTtlMs
    : DEFAULT_CACHE_TTL_MS
  const warn = (...args) => {
    try { context.logger?.warn?.(...args) } catch { /* ignore */ }
  }

  const registered = []
  const listRegistered = () => registered.map(entry => entry.def.name)
  const lifetime = new AbortController()
  let session = null
  let sessionBinaryPath = ''
  let lastRefreshAt = 0
  let lastMtimeMs = null
  let lastIdentity = ''
  let refreshing = null
  let closed = false

  function disposeSession() {
    if (session) {
      try { session.close() } catch { /* ignore */ }
      session = null
      sessionBinaryPath = ''
    }
  }

  function ensureSession(binaryPath) {
    if (session && sessionBinaryPath === binaryPath) return session
    disposeSession()
    sessionBinaryPath = binaryPath
    session = createCuaSession({
      binaryPath,
      idleMs,
      requestTimeoutMs,
      ...(spawnImpl ? { spawnImpl } : {}),
      logger: context.logger,
    })
    return session
  }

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
    const previous = registered.map(entry => entry.def)
    disposeCurrent()
    try {
      registerBatch(defs)
    } catch (error) {
      registerBatch(previous)
      throw error
    }
  }

  function buildToolDefinition(cuaTool, registeredName) {
    const parameters = cuaTool.inputSchema && typeof cuaTool.inputSchema === 'object'
      ? cuaTool.inputSchema
      : { type: 'object', properties: {} }
    return {
      name: registeredName,
      description: [
        `[Cua 桌面操控] ${cuaTool.description || cuaTool.name}`.trim(),
        `原始工具名：${cuaTool.name}。优先使用无障碍树字段（如传 include_screenshot: false），减少不必要的截图。`,
      ].join('\n'),
      parameters,
      output: {
        render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : cuaRegistry.formatOutput(value) }],
      },
      async execute(args = {}, exec = {}) {
        const latest = readCuaConfig(cuaFile)
        if (!cuaRegistry.isToolEnabled(cuaTool.name, latest, 'pet')) {
          return `桌面操控或工具 ${cuaTool.name} 已在陪伴端关闭，无法调用`
        }
        const binary = resolveCuaBinary(latest)
        if (!binary.found) {
          return '本机未检测到 cua-driver，无法执行桌面操控'
        }
        const signal = exec?.signal ? AbortSignal.any([lifetime.signal, exec.signal]) : lifetime.signal
        const activeSession = ensureSession(binary.path)
        const effectiveArgs = cuaRegistry.applyDeliveryMode(cuaTool.name, args, latest.deliveryMode)
        const result = await activeSession.callTool(cuaTool.name, effectiveArgs, { signal, timeoutMs: requestTimeoutMs })
        return cuaRegistry.formatOutput(result)
      },
    }
  }

  async function refresh() {
    if (closed) return []
    if (refreshing) return refreshing
    refreshing = (async () => {
      const startedAt = now()
      const currentMtime = readMtimeMs(cuaFile)
      const config = readCuaConfig(cuaFile)
      const identity = petFingerprint(config)

      if (!config.scopes.pet.enabled || config.backend !== 'driver') {
        disposeCurrent()
        disposeSession()
        lastIdentity = identity
        lastRefreshAt = startedAt
        lastMtimeMs = currentMtime
        return []
      }

      const binary = resolveCuaBinary(config)
      if (!binary.found) {
        disposeCurrent()
        disposeSession()
        lastIdentity = identity
        lastRefreshAt = startedAt
        lastMtimeMs = currentMtime
        return []
      }

      let rawTools = []
      try {
        const activeSession = ensureSession(binary.path)
        rawTools = await activeSession.listTools({ signal: lifetime.signal, timeoutMs: DESKTOP.cua.doctorTimeoutMs })
      } catch (error) {
        warn('[desktop/cua] 拉取 cua-driver 工具失败', error)
        disposeCurrent()
        lastIdentity = identity
        lastRefreshAt = startedAt
        lastMtimeMs = currentMtime
        return []
      }

      if (closed) return []

      const allowed = cuaRegistry.filterTools(rawTools, config, 'pet')
      const usedNames = new Set()
      const defs = allowed.map(tool => buildToolDefinition(tool, sanitizeCuaToolName(tool.name, usedNames)))
      replaceTools(defs)
      lastIdentity = identity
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
    return readMtimeMs(cuaFile) !== lastMtimeMs
  }

  const unsubscribeTurnStart = runtime.on('turn/start', () => {
    if (closed) return
    if (isStale()) void refresh().catch(error => warn('[desktop/cua] 刷新失败', error))
  })

  await refresh().catch(error => warn('[desktop/cua] 初始化刷新失败', error))

  return {
    refresh,
    changed(scope) {
      const config = readCuaConfig(cuaFile)
      if (scope === 'work' && !refreshing && lastIdentity === petFingerprint(config)) {
        lastMtimeMs = readMtimeMs(cuaFile)
        return Promise.resolve(listRegistered())
      }
      const pending = refreshing
      lastRefreshAt = 0
      return Promise.resolve(pending).catch(() => {}).then(refresh).catch(error => warn('[desktop/cua] 刷新失败', error))
    },
    listRegistered,
    close() {
      closed = true
      lifetime.abort()
      try { unsubscribeTurnStart?.() } catch { /* ignore */ }
      disposeCurrent()
      disposeSession()
      return refreshing
    },
  }
}
