import { isPluginGranted } from '../plugin-host.js'
import { workWindow, providers, workNotice, workVisual, workInspector } from './manifest.js'
import { createInstallationMonitor, launchCli } from './cli.js'
import { createModelCatalog } from './models.js'
import { runTurn } from './protocol/index.js'
import { Connection } from './protocol/rpc.js'
import { DESKTOP } from '../../../core/contracts/spec.js'

export function workRunner(directory, plugins, muted, broker) {
  const enabled = entry => plugins.has(entry.id) && isPluginGranted(directory, entry)
  if (!enabled(workWindow)) throw new Error()
  const monitor = createInstallationMonitor()
  const health = name => enabled(workWindow) && Object.hasOwn(providers, name) && enabled(providers[name])
    ? monitor.inspect(name)
    : { available: false, reason: '请在插件中启用工作台和对应执行器，然后重启应用。', model: '' }
  const catalog = createModelCatalog(health, { directory })
  const history = new Map()
  const shutdown = new AbortController()
  async function recover(options) {
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(DESKTOP.work.agentHistoryTimeoutMs)])
    let cli
    try {
      const { readAgentHistory } = await import('./protocol/codex-history.js')
      // History never needs to load a project's hooks or resume a thread.
      cli = launchCli('codex', '/', signal)
      const result = await new Connection({ ...options, child: cli.child, signal, provider: 'codex' }).run(readAgentHistory)
      return result.status === 'completed' ? result.agents : null
    } finally { await cli?.close() }
  }

  return {
    ...catalog,
    onHealthChange: monitor.onHealthChange,
    retryHealth: monitor.retryHealth,
    async close() {
      shutdown.abort()
      await Promise.allSettled([monitor.close(), catalog.close(), ...history.values()])
    },
    async agentThreads(options) {
      const allowed = () => !shutdown.signal.aborted && enabled(workWindow) && enabled(providers.codex)
      if (!allowed()) return null
      const key = options.turnId
      if (!history.has(key)) {
        if (history.size >= DESKTOP.work.maxActive) return null
        history.set(key, recover(options).finally(() => history.delete(key)))
      }
      const rows = await history.get(key)
      return allowed() ? rows : null
    },
    notices: () => !muted && enabled(workWindow) && enabled(workNotice),
    async branchName(options) {
      if (!health('codex').available || options.signal.aborted) return null
      const { generateBranchName } = await import('./branch-name.js')
      return generateBranchName({ ...options, models: catalog.inspect('codex').models })
    },
    async run(options) {
      const { provider, project, signal, onProcess } = options
      const info = health(provider)
      if (!info.available) return { status: 'failed', error: info.reason }
      let cli, visual, browser
      try {
        if (plugins.has(workVisual.id)) {
          const { createVisualSession } = await import('./visuals.js')
          visual = createVisualSession(process.env.CHONKYFISH_WORK_VISUAL, options.onEvent, signal)
        }
        if (plugins.has(workInspector.id)) {
          const { createBrowserSession } = await import('./browser.js')
          browser = await createBrowserSession(process.env.CHONKYFISH_WORK_BROWSER, broker, options)
        }
        cli = launchCli(provider, project.path, signal, { ...visual?.environment, ...browser?.environment })
        if (!cli.child.pid) return { status: 'failed', error: '无法启动本机执行器。' }
        onProcess(cli.child.pid)
        const result = await runTurn({ ...options, child: cli.child, cwd: project.path,
          browserInstructions: browser?.instructions, visualInstructions: visual?.instructions,
          onEvent: visual?.onEvent ?? options.onEvent })
        if (result.status === 'completed') visual?.collect?.()
        return result
      } catch {
        if (cli) return { status: 'unknown', error: '执行器意外中断，请核实本轮操作。' }
        return signal.aborted ? { status: 'cancelled' } : { status: 'failed', error: '无法验证或启动本机执行器。' }
      } finally {
        browser?.close()
        try { await cli?.close() } finally { visual?.close?.() }
      }
    },
  }
}
