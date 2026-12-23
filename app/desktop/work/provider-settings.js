import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { requireWindowsPrivateDirectory, requireWindowsPrivateFile } from '../../shared/platform/windows-work-security.js'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { argumentsOf, authMethods, defaults, driverOf, providerId, runtimeEnvironment } from './algorithms/provider-settings.js'
import { isModelId, isEffort } from './models.js'
import { providers } from './manifest.js'
import { reject } from './database.js'

const { work, files } = DESKTOP
const limits = work.providerSettings
const reserved = /^(?:HOME|PATH|CODEX_HOME|GEMINI_HOME|CHONKYFISH_.*|DYLD_.*|LD_.*|NODE_OPTIONS|BASH_ENV|ENV|__proto__|apiKey)$/i
const string = (s, length) => typeof s === 'string' && s.length <= length && s.isWellFormed() && !/[\x00-\x1f\x7f]/.test(s)
const expand = path => path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
function key(directory, create) {
  const path = join(directory, files.workDirectory, files.workProviderKey)
  if (process.platform === 'win32') requireWindowsPrivateDirectory(dirname(path))
  if (create) {
    try { writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600 }) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 32) throw new Error()
    if (process.platform === 'win32') requireWindowsPrivateFile(path, stat)
    else if (stat.uid !== process.getuid() || stat.mode & 0o077) throw new Error()
    return readFileSync(fd)
  } finally { closeSync(fd) }
}
export function encrypt(directory, id, values) {
  if (!Object.keys(values).length) return null
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(directory, true), iv)
  cipher.setAAD(Buffer.from(id))
  const data = Buffer.concat([cipher.update(JSON.stringify(values)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data])
}
export function decrypt(directory, id, data) {
  if (!data) return Object.create(null)
  const cipher = createDecipheriv('aes-256-gcm', key(directory, false), data.subarray(0, 12))
  cipher.setAAD(Buffer.from(id))
  cipher.setAuthTag(data.subarray(12, 28))
  return Object.assign(Object.create(null), JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()])))
}

function normalize(id, input, previous, stored) {
  if (!input || typeof input !== 'object') reject('提供方配置无效。')
  const config = defaults(id), secrets = Object.create(null)
  const codex = config.driver === 'codex'
  for (const [field, max] of Object.entries({ name: limits.name, binaryPath: work.maxPathChars,
    homePath: work.maxPathChars, launchArgs: limits.args, gcpProject: limits.name, gcpLocation: limits.name })) {
    const value = input[field] ?? ''
    if (!string(value, max)) reject('设置内容过长或包含控制字符。')
    config[field] = value.trim()
  }
  if (typeof input.enabled !== 'boolean' || typeof input.color !== 'string' || (input.color && !/^#[0-9a-f]{6}$/i.test(input.color))) reject('提供方设置无效。')
  config.enabled = input.enabled
  config.usageAccess = input.usageAccess === true
  config.color = input.color || ''
  const executableNames = config.driver === 'cursor' ? ['cursor-agent', 'agent'] : [config.driver]
  if (executableNames.includes(config.binaryPath)) config.binaryPath = ''
  if ([config.binaryPath, config.homePath].some(p => p && (process.platform === 'win32'
      ? !/^[a-z]:[\\/][^:\0\r\n]+$/i.test(expand(p)) : !expand(p).startsWith('/')))) reject('请输入绝对路径或以 ~/ 开头的路径。')
  if (config.driver === 'dsh' && config.launchArgs) reject('DSH 使用固定的 ACP 启动参数。')
  if (!codex && config.homePath) reject('此提供方不支持 CODEX_HOME。')
  try { argumentsOf(config.launchArgs) } catch (error) { reject(error.message) }
  if (config.driver === 'agy') {
    if (typeof input.authMethod !== 'string' || !Object.hasOwn(authMethods, input.authMethod)) reject('请选择登录方式。')
    config.authMethod = input.authMethod
    if (['gemini-api-key','agent-platform'].includes(config.authMethod)) {
      const value = input.apiKey ?? stored?.apiKey
      if (!stored && input.hasKey) config.hasKey = true
      if (value) {
        if (!string(value, limits.variableChars)) reject('API 密钥格式无效。')
        secrets.apiKey = value
        config.hasKey = true
      }
    }
  }
  const names = new Set()
  if (!Array.isArray(input.environment) || input.environment.length > limits.variables) reject('环境变量过多。')
  for (const v of input.environment) {
    const name = v?.name
    if (!string(name, work.maxRequestIdChars) || !/^[A-Za-z_]\w*$/.test(name) || reserved.test(name) ||
        (process.platform === 'win32' && /^(?:SystemRoot|WinDir|ComSpec|ProgramFiles.*|ProgramData|APPDATA|LocalAppData|UserProfile|PSModulePath|PathExt|Node_Path|TEMP|TMP)$/i.test(name)) ||
        names.has(process.platform === 'win32' ? name.toUpperCase() : name)) {
      reject('环境变量名无效、重复或由工作台管理。')
    }
    names.add(process.platform === 'win32' ? name.toUpperCase() : name)
    const sensitive = !!v.sensitive || /(?:API_?KEY|PASSWORD|TOKEN|SECRET|CREDENTIAL)/i.test(name)
    if (sensitive && !stored) {
      config.environment.push({ name, sensitive: true })
      continue
    }
    const value = v.value ?? (sensitive ? stored[name] : undefined)
    if (!string(value, limits.variableChars) || (sensitive && !value)) reject('请填写有效的环境变量值。')
    if (sensitive) secrets[name] = value
    config.environment.push(sensitive ? { name, sensitive } : { name, sensitive, value })
  }
  for (const field of ['customModels', 'hidden', 'favorites', 'modelOrder']) {
    const ids = new Set()
    const max = work.maxModelsPerProvider * (field === 'customModels' || field === 'hidden' ? 1 : 2)
    if (!Array.isArray(input[field]) || input[field].length > max) reject('模型数量超过限制。')
    for (const row of input[field]) {
      const id = field === 'customModels' ? row?.id : row
      if (!isModelId(id) || ids.has(id) || /claude[\s_.:/-]*code/i.test(id)) reject('模型 ID 无效或重复。')
      ids.add(id)
      if (field !== 'customModels') { config[field].push(id); continue }
      if (!string(row.name, work.maxModelNameChars) || /claude[\s_.:/-]*code/i.test(row.name)) reject('模型名称无效。')
      const model = { id, name: row.name.trim() || id }
      if (codex && row.efforts?.length) {
        if (!Array.isArray(row.efforts) || !row.efforts.every(isEffort) || !row.efforts.includes(row.defaultEffort)) reject('思考强度无效。')
        model.efforts = [...new Set(row.efforts)]
        model.defaultEffort = row.defaultEffort
      }
      config.customModels.push(model)
    }
  }
  // Loading display settings never decrypts credentials or changes the cache generation.
  if (!stored) return { config: { ...config, generation: input.generation } }
  const runtime = (c, s) => JSON.stringify([c.binaryPath,c.homePath,c.launchArgs,c.authMethod,runtimeEnvironment(c,s)])
  const changed = runtime(config, secrets) !== runtime(previous, stored)
  config.generation = changed ? randomUUID() : previous.generation
  if (Buffer.byteLength(JSON.stringify(config)) > work.maxRequestBytes / 4) reject('提供方配置过大。')
  return { config, secrets, changed }
}

export function providerSettings({ db, transaction, directory }, runner, drivers = Object.keys(providers)) {
  const entries = new Map(drivers.map(id => [id, defaults(id)]))
  for (const row of db.prepare('SELECT id,config FROM workProvider ORDER BY rowid').all()) {
    if (!providerId(row.id) || !drivers.includes(driverOf(row.id))) continue // Keep records owned by unavailable drivers intact.
    try {
      const saved = JSON.parse(row.config)
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error()
      const { config } = normalize(row.id, { ...defaults(row.id), ...saved })
      entries.set(row.id, config)
    } catch {
      entries.set(row.id, { ...defaults(row.id), enabled: false, invalid: true })
    }
  }
  const overrides = () => {
    const result = new Map()
    for (const row of db.prepare('SELECT * FROM providerOverride').all()) {
      if (!result.has(row.provider)) result.set(row.provider, {})
      result.get(row.provider)[row.projectId] = !!row.enabled
    }
    return result
  }
  const readSecrets = id => decrypt(directory, id, db.prepare('SELECT secrets FROM workProvider WHERE id=?').get(id)?.secrets)
  runner.configure({
    entries, refreshSeconds: db.prepare('SELECT providerRefreshSeconds FROM settings').get().providerRefreshSeconds,
    inUse: id => !!db.prepare('SELECT 1 FROM providerOverride WHERE provider=? AND enabled=1').get(id),
    runtime(id) {
      const config = entries.get(id)
      if (config.invalid) reject('提供方配置损坏，请重置此实例。')
      return { binaryPath: expand(config.binaryPath), homePath: expand(config.homePath),
        args: argumentsOf(config.launchArgs), env: runtimeEnvironment(config, readSecrets(id)), generation: config.generation }
    },
  })
  function inspect(id, projectId, scope = overrides()) {
    const config = entries.get(id)
    if (!config) return { available: false, enabled: false, reason: '提供方已移除，请重新选择。' }
    if (config.invalid) return { available: false, enabled: false, models: [], reason: '提供方配置损坏，请重置此实例。' }
    const info = runner.inspect(id)
    const projects = scope.get(id) ?? {}
    if (projectId && !(projects[projectId] ?? config.enabled)) return { ...info, available: false, reason: '此项目已停用该提供方。' }
    return { ...info, driver: config.driver, enabled: config.enabled, name: config.name, color: config.color, overrides: projects }
  }
  function read() {
    const scope = overrides()
    return [...entries].map(([id, c]) => ({ ...c, overrides: scope.get(id) ?? {}, ...(c.invalid
      ? { plugin: false, available: false, reason: '提供方配置损坏，请重置此实例。' }
      : runner.status(id)) }))
  }
  function handle(input) {
    const { action, id } = input
    if (action === 'read') return read()
    if (action === 'interval') {
      const seconds = input.seconds
      if (!Number.isInteger(seconds) || (seconds !== 0 && (seconds < limits.minCheckSeconds || seconds > limits.maxCheckSeconds))) {
        reject('请输入 0，或 ' + limits.minCheckSeconds + ' 到 ' + limits.maxCheckSeconds + ' 之间的整数。')
      }
      transaction(() => db.prepare('UPDATE settings SET providerRefreshSeconds=?').run(seconds))
      runner.scheduleChecks(seconds)
      return read()
    }
    if (action === 'refresh') { runner.checkProviders(); return read() }
    if (!providerId(id) || !drivers.includes(driverOf(id)) || id.length > limits.name || /claude/i.test(id)) reject('实例 ID 只能使用字母、数字、短横线和下划线。')
    const current = entries.get(id)
    if (current?.invalid && !['reset', 'delete'].includes(action)) reject('提供方配置损坏，请重置此实例。')
    if (action === 'add') {
      if (current || entries.size >= limits.instances) reject('实例 ID 已存在或实例数达到上限。')
    } else if (!current) reject('提供方不存在。')
    if (action === 'scope') {
      if (!Array.isArray(input.projects) || !input.projects.length ||
          ![null,true,false].includes(input.enabled)) reject('项目设置无效。')
      transaction(() => {
        for (const project of input.projects) {
          if (!db.prepare('SELECT 1 FROM project WHERE id=?').get(project)) reject('项目已移除。')
          if (input.enabled === null) db.prepare('DELETE FROM providerOverride WHERE provider=? AND projectId=?').run(id, project)
          else db.prepare('INSERT OR REPLACE INTO providerOverride VALUES(?,?,?)').run(project, id, +input.enabled)
        }
      })
      return read()
    }
    const active = () => db.prepare(`SELECT 1 FROM turn WHERE coalesce(instanceId,provider)=?
      AND status IN ('starting','running','waiting','cancelling','background')`).get(id)
    if (['login','logout','update','cancel'].includes(action)) {
      if (action !== 'cancel' && active()) reject('请等待此 CLI 的任务结束。')
      if (action !== 'cancel') runner.releaseInstance?.(id)
      runner.manageProvider(id, action)
      return read()
    }
    if (!['delete','save','reset','add'].includes(action)) reject('未知的提供方操作。')
    if (action === 'delete' && !id.includes('.')) reject('内置提供方只能重置。')
    const reset = action === 'reset' || action === 'delete'
    const { config, secrets, changed } = normalize(id, reset ? defaults(id) : input.config, current ?? defaults(id),
      reset ? {} : readSecrets(id))
    if (action === 'add') config.generation = randomUUID()
    const restart = changed || reset
    const operation = current && runner.status(id).operation
    if (restart && (active() || (operation && operation !== 'check'))) reject('请等待此 CLI 的任务或账号操作结束。')
    transaction(() => {
      if (reset) db.prepare('DELETE FROM providerOverride WHERE provider=?').run(id)
      if (restart) {
        db.prepare('DELETE FROM providerSession WHERE provider=?').run(id)
        db.prepare('DELETE FROM contextUsage WHERE provider=?').run(id)
      }
      if (action === 'delete') {
        db.prepare('DELETE FROM textTask WHERE provider=?').run(id)
        db.prepare("UPDATE agentRole SET providerId='',model='',effort='',updatedAt=? WHERE providerId=?").run(new Date().toISOString(), id)
        db.prepare("UPDATE thread SET instanceId=NULL,model='',effort='' WHERE instanceId=?").run(id)
        db.prepare('DELETE FROM workProvider WHERE id=?').run(id)
      } else {
        db.prepare(`INSERT INTO workProvider VALUES(?,?,?) ON CONFLICT(id) DO UPDATE
          SET config=excluded.config,secrets=excluded.secrets`).run(id, JSON.stringify(config), encrypt(directory,id,secrets))
      }
    })
    if (restart) runner.releaseInstance?.(id)
    if (action === 'delete') entries.delete(id)
    else entries.set(id, config)
    if (restart || config.usageAccess !== current?.usageAccess || config.enabled !== current?.enabled) {
      runner.reconfigure(id, restart)
    }
    return read()
  }
  return { handle, inspect, has: id => entries.has(id), health() {
    const scope = overrides()
    return Object.fromEntries([...entries.keys()].map(id => [id, inspect(id, null, scope)]))
  } }
}
