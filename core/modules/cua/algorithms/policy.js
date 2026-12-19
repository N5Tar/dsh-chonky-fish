/**
 * Cua 桌面操控策略纯算法（无 IO、无宿主依赖）。
 * 负责配置归一化、工作台 Codex 冲突决策、工具过滤、后台投递参数补齐与多模态输出保护。
 */

const VALID_BACKENDS = new Set(['driver', 'sandbox'])
const VALID_DELIVERY_MODES = new Set(['background', 'foreground'])
const VALID_CODEX_POLICIES = new Set(['auto', 'prefer_cua'])
const TOOL_NAME_RE = /^[a-zA-Z0-9_.:-]{1,128}$/

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeDisabledTools(raw, fallback, maxCount) {
  const list = Array.isArray(raw) ? raw : fallback
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (!name || !TOOL_NAME_RE.test(name) || seen.has(name)) continue
    seen.add(name)
    out.push(name)
    if (out.length >= maxCount) break
  }
  return out
}

function normalizeScope(raw, fallback, maxDisabledTools) {
  const source = isPlainObject(raw) ? raw : {}
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : fallback.enabled,
    disabledTools: normalizeDisabledTools(source.disabledTools, fallback.disabledTools, maxDisabledTools),
  }
}

export function normalizeCuaConfig(raw, defaults, limits) {
  const source = isPlainObject(raw) ? raw : {}
  const scopes = isPlainObject(source.scopes) ? source.scopes : {}
  const maxPath = limits?.maxBinaryPathChars || 1024
  const maxDisabled = limits?.maxDisabledTools || 128
  const rawBinary = typeof source.binaryPath === 'string' ? source.binaryPath.trim() : ''
  const binaryPath = rawBinary.length <= maxPath && !/[\r\n\0]/.test(rawBinary) ? rawBinary : ''
  return {
    schema: limits?.schema || defaults.schema,
    backend: VALID_BACKENDS.has(source.backend) ? source.backend : defaults.backend,
    binaryPath,
    deliveryMode: VALID_DELIVERY_MODES.has(source.deliveryMode) ? source.deliveryMode : defaults.deliveryMode,
    codexPolicy: VALID_CODEX_POLICIES.has(source.codexPolicy) ? source.codexPolicy : defaults.codexPolicy,
    scopes: {
      work: normalizeScope(scopes.work, defaults.scopes.work, maxDisabled),
      pet: normalizeScope(scopes.pet, defaults.scopes.pet, maxDisabled),
    },
  }
}

export function isCuaToolEnabled(toolName, config, scope) {
  const entry = config?.scopes?.[scope]
  if (!entry?.enabled) return false
  if (typeof toolName !== 'string' || !toolName.trim()) return false
  return !entry.disabledTools.includes(toolName.trim())
}

export function filterCuaTools(tools, config, scope) {
  if (!Array.isArray(tools) || !config?.scopes?.[scope]?.enabled) return []
  const disabled = new Set(config.scopes[scope].disabledTools || [])
  return tools.filter(tool => tool && typeof tool.name === 'string' && !disabled.has(tool.name))
}

export function resolveWorkCuaAttachment({ config, provider, nativeInventory = [], binaryAvailable = false }) {
  if (!config?.scopes?.work?.enabled) {
    return { attach: false, reason: 'work_scope_disabled' }
  }
  if (config.backend !== 'driver') {
    return { attach: false, reason: 'backend_unsupported' }
  }
  if (!binaryAvailable) {
    return { attach: false, reason: 'binary_unavailable' }
  }
  if (provider === 'codex' && config.codexPolicy === 'auto') {
    const hasNativeComputer = Array.isArray(nativeInventory) && nativeInventory.some(item => item?.computer && item?.enabled)
    if (hasNativeComputer) {
      return { attach: false, reason: 'codex_native_computer' }
    }
  }
  return { attach: true, reason: 'ready' }
}

export function injectDeliveryMode(toolName, args, deliveryMode, supportedTools) {
  const input = isPlainObject(args) ? { ...args } : {}
  if (deliveryMode !== 'background') return input
  if (!supportedTools?.has(toolName)) return input
  if (typeof input.delivery_mode === 'string' && input.delivery_mode.trim()) return input
  input.delivery_mode = 'background'
  return input
}

function estimateBase64Bytes(data) {
  if (typeof data !== 'string' || !data) return 0
  const cleaned = data.replace(/\s+/g, '')
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding)
}

export function formatCuaToolOutput(result, { maxImageBytes = 512 * 1024, maxOutputChars = 16000 } = {}) {
  if (result == null) return ''
  if (typeof result === 'string') {
    return result.length > maxOutputChars ? result.slice(0, maxOutputChars) + '\n…（输出过长已截断）' : result
  }
  const parts = []
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      } else if (block.type === 'resource' && typeof block.resource?.text === 'string') {
        parts.push(block.resource.text)
      } else if (block.type === 'image') {
        const bytes = estimateBase64Bytes(block.data)
        const kb = Math.max(1, Math.round(bytes / 1024))
        const mime = typeof block.mimeType === 'string' && block.mimeType ? block.mimeType : 'image/png'
        const note = bytes > maxImageBytes
          ? `[已省略超大桌面截图（约 ${kb} KB，${mime}），请优先使用无障碍树并传 include_screenshot: false]`
          : `[已捕获桌面截图（约 ${kb} KB，${mime}）；文本工具通道已剥离原始图片字节，请优先使用无障碍树字段]`
        parts.push(note)
      } else {
        try {
          const serialized = JSON.stringify(block)
          if (serialized) parts.push(serialized)
        } catch { /* ignore unserializable block */ }
      }
    }
  }
  if (!parts.length && result.structuredContent !== undefined) {
    try { parts.push(JSON.stringify(result.structuredContent, null, 2)) } catch { /* ignore */ }
  }
  let body = parts.length ? parts.join('\n') : (() => {
    try { return JSON.stringify(result) } catch { return '' }
  })()
  if (body.length > maxOutputChars) {
    body = body.slice(0, maxOutputChars) + '\n…（输出过长已截断）'
  }
  return result.isError ? `桌面操控工具返回错误：\n${body}` : body
}
