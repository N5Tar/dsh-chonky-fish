import { providers, workNotice } from './manifest.js'
import { branchModel } from './algorithms/branch-name.js'
import { launchCli } from './cli.js'
import { providerRuntime } from './provider-runtime.js'
import { createTurnExecutor } from './turn-executor.js'
import { Connection } from './protocol/rpc.js'
import { DESKTOP } from '../../../core/contracts/spec.js'

export function workRunner(directory, enabled, muted, broker) {
  const catalog = providerRuntime(directory, enabled)
  const turns = createTurnExecutor(enabled, broker)
  const history = new Map()
  const shutdown = new AbortController()
  async function recover(options) {
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(DESKTOP.work.agentHistoryTimeoutMs)])
    let cli
    try {
      const { readAgentHistory } = await import('./protocol/codex-history.js')
      // History never needs to load a project's hooks or resume a thread.
      cli = launchCli('codex', '/', signal, undefined, catalog.runtime(options.instanceId || 'codex'))
      const result = await new Connection({ ...options, child: cli.child, signal, provider: 'codex' }).run(readAgentHistory)
      return result.status === 'completed' ? result.agents : null
    } finally { await cli?.close() }
  }

  return {
    ...catalog,
    async close() {
      shutdown.abort()
      await Promise.allSettled([turns.close(), catalog.close(), ...history.values()])
    },
    async agentThreads(options) {
      const allowed = () => !shutdown.signal.aborted && enabled(providers.codex)
      if (!allowed()) return null
      const key = options.turnId
      if (!history.has(key)) {
        if (history.size >= DESKTOP.work.maxActive) return null
        history.set(key, recover(options).finally(() => history.delete(key)))
      }
      const rows = await history.get(key)
      return allowed() ? rows : null
    },
    notices: () => !muted && enabled(workNotice),
    async generateText({ provider, model, prompt, signal }) {
      const runtime = catalog.runtime(provider)
      const info = catalog.inspect(provider)
      if (!info.available || signal.aborted) return
      if (provider.split('.')[0] === 'agy') {
        const { generateAgyText } = await import('./agy-text-generation.js')
        return generateAgyText({ runtime, model, prompt, signal })
      }
      const { generateCodexText } = await import('./branch-name.js')
      return generateCodexText({ runtime, model: model || branchModel(info.models), prompt, signal })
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
        customModel: info.models.some(m => m.id === options.model && m.custom),
        onUsage(data) {
          catalog.recordUsage(id, data)
          options.onUsage?.(data)
        },
      })
    },
    release: turns.release,
  }
}
