// The instance is a picker/session identity, never an executable name.
export const driverOf = id => id?.split('.')[0]
export const providerId = id => typeof id === 'string' && /^(codex|agy|dsh|grok|cursor)(?:\.[a-zA-Z0-9_-]+)?$/.test(id)
export const providerNames = { codex: 'Codex', agy: 'Antigravity', dsh: 'DeepSeek Harness', grok: 'Grok', cursor: 'Cursor' }
export const authMethods = {
  'oauth-personal': 'Google 账号', 'oauth-business': 'Gemini Enterprise',
  'gemini-api-key': 'Gemini API 密钥', 'agent-platform': 'Agent Platform (Vertex AI)',
}
export function defaults(id) {
  const driver = driverOf(id)
  return { id, driver, enabled: true, usageAccess: false, name: '', color: '', binaryPath: '', homePath: '', launchArgs: '',
    authMethod: 'oauth-personal', gcpProject: '', gcpLocation: '', environment: [], customModels: [], hidden: [], favorites: [], modelOrder: [] }
}
export function suggestInstance(driver, name, existing, limit) {
  const base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || driver
  const stem = base.slice(0, limit - driver.length - 5)
  let suffix = stem
  for (let n = 2; existing.some(row => row.id === driver + '.' + suffix); n++) suffix = stem + '-' + n
  return suffix
}

export function effective(info, projectId) {
  return info?.overrides?.[projectId] ?? info?.enabled ?? true
}

// Tokenize once, never invoke a shell. A literal quoted argument may contain spaces.
export function argumentsOf(value) {
  const args = []
  let quote, escape = false, word = null
  for (const c of value.trim()) {
    if (escape) { word = (word ?? '') + c; escape = false }
    else if (c === '\\' && quote !== "'") escape = true
    else if (quote && quote === c) quote = null
    else if (!quote && (c === '"' || c === "'")) { quote = c; word ??= '' }
    else if (!quote && /\s/.test(c)) { if (word != null) args.push(word); word = null }
    else word = (word ?? '') + c
  }
  if (quote || escape) throw new Error('启动参数中的引号或转义未结束。')
  if (word != null) args.push(word)
  return args
}

export function providerModels(config, reported) {
  const known = new Set(reported.map(m => m.id))
  const rows = [...reported, ...config.customModels.filter(m => !known.has(m.id)).map(m => ({ ...m, custom: true }))]
  const favorite = new Set(config.favorites)
  const rank = new Map(config.modelOrder.map((id, i) => [id, i]))
  const group = row => row.favorite ? 0 : row.hidden ? 2 : 1
  return rows.map(row => ({ ...row, ...(favorite.has(row.id) && { favorite: true }),
    ...(!row.custom && config.hidden.includes(row.id) && { hidden: true }) }))
    .sort((a, b) => group(a) - group(b) || (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
}

export function authIssue(c) {
  if (c.authMethod === 'gemini-api-key' && !c.hasKey) return '请填写 Gemini API 密钥。'
  if (c.gcpProject && c.gcpLocation) return ''
  if (c.authMethod === 'oauth-business') return '请填写 GCP 项目和区域。'
  if (c.authMethod === 'agent-platform' && !c.hasKey) return '请填写 API 密钥，或同时填写 GCP 项目和区域。'
  return ''
}

export function runtimeEnvironment(config, secrets) {
  const env = Object.fromEntries(config.environment.map(v => [v.name, v.sensitive ? secrets[v.name] : v.value]))
  if (config.driver === 'agy') {
    if (config.authMethod === 'gemini-api-key' && secrets.apiKey) env.GEMINI_API_KEY = secrets.apiKey
    if (config.authMethod === 'agent-platform') {
      env.GOOGLE_GENAI_USE_VERTEXAI = 'true'
      if (secrets.apiKey) env.GOOGLE_API_KEY = secrets.apiKey
    }
    if (['agent-platform', 'oauth-business'].includes(config.authMethod)) {
      if (config.gcpProject) env.GOOGLE_CLOUD_PROJECT = config.gcpProject
      if (config.gcpLocation) env.GOOGLE_CLOUD_LOCATION = config.gcpLocation
    }
  }
  return env
}
