import { homedir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { createInstallationMonitor, launchCli, providerCommand } from './cli.js'
import { createModelCatalog, grokModels, listModels, readCodexModels } from './models.js'
import { Connection } from './protocol/rpc.js'
import { initializeCodex } from './protocol/codex.js'
import { authIssue, authMethods, defaults, driverOf, providerModels } from './algorithms/provider-settings.js'
import { providers } from './manifest.js'
import { reject } from './database.js'

const work = DESKTOP.work
const email = text => text?.match?.(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0]
async function account(driver, runtime, config, signal) {
  if (driver === 'cursor') {
    const status = JSON.parse(await providerCommand(driver, runtime, 'status', signal))
    return { authenticated: status.isAuthenticated === true, email: email(status.email), plan: 'Cursor CLI' }
  }
  if (driver === 'grok') {
    const output = await providerCommand(driver, runtime, 'models', signal)
    return { authenticated: !/not authenticated|not logged in/i.test(output) && !!grokModels(output).length,
      models: grokModels(output), plan: 'Grok CLI' }
  }
  if (driver === 'dsh') {
    const { hasDeepseekKey } = await import('./usage/limits.js')
    return { authenticated: hasDeepseekKey(runtime), plan: 'DeepSeek 预充值' }
  }
  if (driver === 'agy') {
    if (['gemini-api-key','agent-platform'].includes(config.authMethod)) {
      const models = await listModels(driver, signal, runtime)
      return { models, authenticated: !!models.length, plan: authMethods[config.authMethod] }
    }
    try {
      const output = await providerCommand(driver, runtime, 'status', signal)
      return { authenticated: true, email: email(output), plan: authMethods[config.authMethod] }
    } catch (error) {
      if (error.code === 1) return { authenticated: false }
      throw error
    }
  }
  const cli = launchCli(driver, '/', signal, undefined, runtime)
  try {
    const result = await new Connection({ provider: driver, child: cli.child, signal }).run(async rpc => {
      await initializeCodex(rpc)
      const { account, requiresOpenaiAuth } = await rpc.setup('account/read', { refreshToken: false })
      let quota
      if (config.usageAccess && account?.type === 'chatgpt') {
        const limits = await rpc.setup('account/rateLimits/read', {}).catch(() => null)
        const { primary, secondary } = limits?.rateLimits ?? {}
        quota = [primary, secondary].map(v => v?.usedPercent).filter(Number.isFinite)
      }
      const plan = account?.planType
      const authenticated = !!account || requiresOpenaiAuth === false
      const models = authenticated ? await readCodexModels(rpc).catch(() => []) : undefined
      return { auth: { quota, models, authenticated, email: email(account?.email),
        plan: !account ? '本地配置' : account.type === 'apiKey' ? 'API 密钥' :
          'ChatGPT' + (/^[\w-]+$/.test(plan || '') ? ' ' + plan[0].toUpperCase() + plan.slice(1) : '') } }
    })
    if (!result.auth) throw new Error()
    return result.auth
  } finally { await cli.close() }
}

// Expensive checks are initiated only from Settings. No identity, environment
// or check output is included in the high-frequency workbench snapshot.
export function providerRuntime(directory, enabled) {
  const monitor = createInstallationMonitor()
  const usage = new Map(), catalogs = new Map(), accountStatus = new Map(), tasks = new Map()
  let registry = { entries: new Map(Object.keys(providers).map(id => [id, defaults(id)])), runtime: () => ({}) }
  let changed, interval, closed = false
  const runtime = id => registry.runtime(id)
  const permitted = id => registry.entries.has(id) && enabled(providers[driverOf(id)])
  function health(id) {
    if (!permitted(id)) return { available: false, reason: '请在插件中启用工作台和对应执行器，然后重启应用。', model: '' }
    const c = registry.entries.get(id)
    const issue = authIssue(c)
    if (issue) return { available: false, reason: issue, model: '' }
    const path = c.binaryPath.startsWith('~/') ? join(homedir(), c.binaryPath.slice(2)) : c.binaryPath
    return monitor.inspect(c.driver, path)
  }
  function catalog(id) {
    if (!catalogs.has(id)) catalogs.set(id, createModelCatalog(health, {
      directory, names: [id], driver: driverOf, generation: () => registry.entries.get(id)?.generation,
      load: async (id, signal) => listModels(driverOf(id), signal, runtime(id)),
    }))
    return catalogs.get(id)
  }
  function inspect(id) {
    if (!registry.entries.has(id)) return health(id)
    const info = catalog(id).inspect(id)
    const busy = [...tasks.values()].some(t => t.driver === driverOf(id) && t.operation !== 'check')
    return { ...info, models: providerModels(registry.entries.get(id), info.models),
      ...(busy && { available: false, reason: '正在更新 CLI 或登录状态。' }) }
  }
  function refreshModels(notify, onlyMissing = false) {
    for (const [id, c] of registry.entries) {
      if (c.enabled || registry.inUse?.(id)) catalog(id).refreshModels(notify, onlyMissing)
    }
  }
  function status(id) {
    const info = health(id)
    const { quota, ...auth } = accountStatus.get(id) || {}
    const plugin = permitted(id)
    const showUsage = plugin && registry.entries.get(id)?.usageAccess
    return { ...(plugin && auth), ...(showUsage && { quota, usage: usage.get(id) }),
      operation: tasks.get(id)?.operation, plugin,
      checking: info.checking, reason: info.reason, available: info.available }
  }
  function manageProvider(id, operation) {
    if (operation === 'cancel') return tasks.get(id)?.controller.abort()
    if (closed || !permitted(id)) reject('请先启用对应的执行器插件。')
    const issue = authIssue(registry.entries.get(id))
    if (issue) {
      if (operation === 'check') return
      reject(issue)
    }
    const driver = driverOf(id)
    if (tasks.has(id) || (operation !== 'check' && [...tasks.values()].some(task => task.driver === driver))) {
      reject('请等待当前操作完成。')
    }
    const controller = new AbortController()
    const task = { driver, controller, operation }
    tasks.set(id, task)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(operation === 'check' ? work.setupTimeoutMs : work.providerSettings.authMs)])
    task.done = (async () => {
      const config = registry.entries.get(id)
      const options = runtime(id)
      if (!await monitor.ready(driver, options.binaryPath) || !permitted(id)) throw new Error()
      signal.throwIfAborted()
      if (operation !== 'check') {
        await providerCommand(driver, options, operation, signal)
        monitor.retryHealth()
        // Sibling instances can share the same login or binary. Never leave
        // an old identity on screen after a successful change.
        for (const [other, entry] of registry.entries) {
          if (entry.driver !== driver) continue
          usage.delete(other)
          accountStatus.delete(other)
          if (other !== id && permitted(other) && (entry.enabled || registry.inUse(other))) manageProvider(other, 'check')
        }
      }
      const raw = await providerCommand(driver, options, 'version', signal)
      const version = raw.match(/\b(?:v)?(\d+\.\d+\.\d+(?:-[\w.]+)?)/)?.[1]
      const { models, ...auth } = await account(driver, options, config, signal).catch(() => ({ error: '无法检查账号，请检查登录和网络。' }))
      if (tasks.get(id) !== task || closed || controller.signal.aborted) return
      accountStatus.set(id, { version, ...auth, checkedAt: Date.now() })
      if (auth.authenticated && health(id).available) {
        // Feed the same validated cache as manual refresh, without launching
        // a second app-server just to list models.
        catalog(id).refreshModels(changed, false, [id], models && (async () => models))
      }
    })().catch(() => {
      if (tasks.get(id) === task && !controller.signal.aborted) accountStatus.set(id, {
        checkedAt: Date.now(), error: operation === 'check' ? '无法检查 CLI，请检查可执行文件路径。' : '操作未完成，请检查本机 CLI 和网络后重试。',
      })
    }).finally(() => {
      if (tasks.get(id) === task) tasks.delete(id)
      if (!closed) changed?.()
    })
  }
  function scheduleChecks(seconds) {
    clearInterval(interval)
    if (seconds && !closed) interval = setInterval(checkProviders, seconds * 1000).unref()
  }
  function checkProviders() {
    monitor.retryHealth()
    for (const [id, c] of registry.entries) {
      if ([...tasks.values()].some(t => t.driver === c.driver && t.operation !== 'check')) continue
      if (permitted(id) && !tasks.has(id) && (c.enabled || registry.inUse?.(id))) manageProvider(id, 'check')
    }
  }
  return {
    runtime, inspect, refreshModels, status, checkProviders, manageProvider,
    async readyForUsage(id) {
      if (!permitted(id)) return false
      const driver = driverOf(id)
      return driver === 'dsh' || driver === 'cursor' || monitor.ready(driver, runtime(id).binaryPath)
    },
    scheduleChecks,
    configure(value) { registry = value; scheduleChecks(value.refreshSeconds) },
    recordUsage(id, data) {
      if (!registry.entries.get(id)?.usageAccess) return
      const last = usage.get(id) || {}
      for (const key of ['used','size','total','primary','secondary']) {
        if (Number.isFinite(data[key])) last[key] = data[key]
      }
      usage.set(id, last)
    },
    reconfigure(id, restart, probe) {
      if (restart || !registry.entries.get(id)?.usageAccess) usage.delete(id)
      if (restart) {
        tasks.get(id)?.controller.abort()
        tasks.delete(id)
        accountStatus.delete(id)
        catalogs.get(id)?.close()
        catalogs.delete(id)
      }
      const c = registry.entries.get(id)
      if (c && (c.enabled || registry.inUse(id)) && permitted(id) && (probe || restart || !accountStatus.has(id)) && !tasks.has(id)) manageProvider(id, 'check')
    },
    onHealthChange(callback) { changed = callback; monitor.onHealthChange(callback) },
    retryHealth: monitor.retryHealth,
    async close() {
      closed = true
      clearInterval(interval)
      for (const task of tasks.values()) task.controller.abort()
      await Promise.allSettled([monitor.close(), ...[...catalogs.values()].map(c => c.close()), ...[...tasks.values()].map(t => t.done)])
    },
  }
}
