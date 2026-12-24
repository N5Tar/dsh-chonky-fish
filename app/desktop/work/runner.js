import { providers, workNotice, workUsage, workBackground } from './manifest.js'
import { branchModel } from './algorithms/branch-name.js'
import { launchCli } from './cli.js'
import { providerRuntime } from './provider-runtime.js'
import { createTurnExecutor } from './turn-executor.js'
import { Connection } from './protocol/rpc.js'
import { DESKTOP } from '../../../core/contracts/spec.js'

export function workRunner(directory, enabled, muted, broker, mcpFile, cuaFile) {
  let usage
  async function usagePlugin() {
    const { usageService } = await import('./usage/service.js')
    if (shutdown.signal.aborted || !enabled(workUsage)) throw new Error()
    return usage ??= usageService(directory)
  }
  const catalog = providerRuntime(directory, enabled)
  const turns = createTurnExecutor(enabled, broker, launchCli, mcpFile, cuaFile)
  const history = new Map()
  const agentStops = new Map()
  function stopAgents(id) {
    for (const stop of [...(agentStops.get(id) ?? [])]) stop()
    agentStops.delete(id)
  }
  const shutdown = new AbortController()
  let registry
  // Like T3's provider snapshots, prepare opted-in limits as soon as the
  // work host is available. This never requests models or starts a turn.
  async function prime(config) {
    if (!config.usageAccess || !config.enabled || !enabled(workUsage)) return
    const service = await usagePlugin()
    const { id } = config
    if (!await catalog.readyForUsage(id) || shutdown.signal.aborted ||
        registry.entries.get(id) !== config || !enabled(workUsage) || !enabled(providers[config.driver])) return
    await service.query({ mode:'limits', days:DESKTOP.work.usage.periods[0] },
      [{ ...config, available:true, plugin:true }], catalog.runtime)
  }

  async function recover(options) {
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(DESKTOP.work.agentHistoryTimeoutMs)])
    let cli
    try {
      if (options.provider === 'agy') {
        const { readAgyAgentHistory } = await import('./protocol/agy-history.js')
        // History never needs to spawn in the project directory (which may be a cleaned worktree).
        cli = launchCli('agy', '/', signal, undefined, catalog.runtime(options.instanceId || 'agy'))
        const result = await new Connection({ ...options, child: cli.child, signal, provider: 'agy' }).run(readAgyAgentHistory)
        return result.status === 'completed' ? result.agents : null
      }
      const { readAgentHistory } = await import('./protocol/codex-history.js')
      // History never needs to load a project's hooks or resume a thread.
      cli = launchCli('codex', '/', signal, undefined, catalog.runtime(options.instanceId || 'codex'))
      const result = await new Connection({ ...options, child: cli.child, signal, provider: 'codex' }).run(readAgentHistory)
      return result.status === 'completed' ? result.agents : null
    } finally { await cli?.close() }
  }

  async function queryUsage(input, configs) {
    const service = await usagePlugin()
    if (input.mode === 'limits') {
      // A panel opened during startup joins verification and the in-flight
      // quota read. Never leave a transient "checking" message as a result.
      for (const c of configs) {
        if (!c.plugin || !c.usageAccess || !c.checking || (input.instance && input.instance !== c.id)) continue
        c.available = await catalog.readyForUsage(c.id)
        if (!enabled(workUsage) || !registry.entries.get(c.id)?.usageAccess || !enabled(providers[c.driver])) throw new Error()
        if (!c.available) c.reason = '未找到可用的本机 CLI。'
      }
    }
    return service.query(input, configs, catalog.runtime)
  }

  return {
    ...catalog,
    status(id) {
      const status = catalog.status(id)
      if (usage && status.usageEnabled && status.plugin && registry.entries.get(id)?.usageAccess) {
        status.quota = usage.usedPercent(id)
      }
      return status
    },
    get usage() { return enabled(workUsage) ? queryUsage : null },
    configure(value) {
      registry = value
      catalog.configure(value)
      for (const config of value.entries.values()) prime(config).catch(() => {})
    },
    reconfigure(id, restart) {
      usage?.invalidate(id)
      if (restart) stopAgents(id)
      catalog.reconfigure(id, restart)
    },
    agentEnabled: driver => !!providers[driver] && enabled(providers[driver]),
    registerAgentStop(id, stop) {
      if (!agentStops.has(id)) agentStops.set(id, new Set())
      const stops = agentStops.get(id)
      stops.add(stop)
      return () => { stops.delete(stop); if (!stops.size) agentStops.delete(id) }
    },
    manageProvider(id, action) {
      catalog.manageProvider(id, action)
      if (!['cancel','check'].includes(action)) {
        for (const cfg of registry.entries.values()) if (cfg.driver === registry.entries.get(id)?.driver) usage?.invalidate(cfg.id)
      }
    },
    async close() {
      shutdown.abort()
      for (const id of agentStops.keys()) stopAgents(id)
      await Promise.allSettled([usage?.close(), turns.close(), catalog.close(), ...history.values()])
    },
    async agentThreads(options) {
      const driver = options.provider === 'agy' ? 'agy' : 'codex'
      const allowed = () => !shutdown.signal.aborted && enabled(providers[driver])
      if (!allowed()) return null
      const key = driver === 'agy' ? 'agy:' + options.childSessionId : options.turnId
      if (!history.has(key)) {
        if (history.size >= DESKTOP.work.maxParallelReads) return null
        history.set(key, recover(options).finally(() => history.delete(key)))
      }
      const rows = await history.get(key)
      return allowed() ? rows : null
    },
    background: () => enabled(workBackground),
    notices: () => !muted && enabled(workNotice),
    async generateText({ provider, model, prompt, signal, timeoutMs, maxOutputChars, maxTokens, onStep }) {
      const runtime = catalog.runtime(provider)
      const info = catalog.inspect(provider)
      if (!info.available || signal.aborted) return
      if (provider.split('.')[0] === 'agy') {
        const { generateAgyText } = await import('./agy-text-generation.js')
        return generateAgyText({ runtime, model, prompt, signal, maxOutputChars, maxTokens })
      }
      if (provider.split('.')[0] !== 'codex') return
      const { generateCodexText } = await import('./branch-name.js')
      return generateCodexText({ runtime, model: model || branchModel(info.models), prompt, signal, timeoutMs, throwOnError: true, onStep })
    },
    async branchName(options) {
      const id = options.instanceId || 'codex'
      if (!catalog.inspect(id).available || options.signal.aborted) return null
      const { generateBranchName } = await import('./branch-name.js')
      return generateBranchName({ ...options, models: catalog.inspect(id).models, runtime: catalog.runtime(id) })
    },
    async run(options) {
      const { provider } = options
      const id = options.instanceId || provider
      const info = catalog.inspect(id)
      if (!info.available) return { status: 'failed', error: info.reason }
      return turns.run({ ...options, runtime: catalog.runtime(id),
        onUsage(data) {
          catalog.recordUsage(id, data)
          options.onUsage?.(data)
        },
      })
    },
    release: turns.release, releaseInstance(id) { stopAgents(id); turns.releaseInstance(id) },
    async resetUsageCache() { await usage?.resetCache() },
  }
}
