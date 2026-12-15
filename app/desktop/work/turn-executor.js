import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { workAttachments, workDetails, workVisual, workAutomation } from './manifest.js'
import { launchCli, verifiedIdentity } from './cli.js'
import { runTurn } from './protocol/index.js'
import { SessionTransport } from './protocol/rpc.js'

// A CLI inherits the project's cwd and the thread's tool environment at spawn.
// Keep at most one idle process per conversation, never lend it to a different
// thread or checkout. Active turns are owned and cancelled by the timeline.
export function createTurnExecutor(enabled, broker, launch = launchCli) {
  const idle = new Map(), stopping = new Set()
  let closed = false

  function take(threadId) {
    const entry = idle.get(threadId)
    if (entry) {
      idle.delete(threadId)
      clearTimeout(entry.timer)
      entry.cli.child.stdin.off('error', entry.retire)
    }
    return entry
  }

  function release(threadId) {
    const entry = take(threadId)
    if (!entry) return
    const stop = entry.cli.close()
    stopping.add(stop)
    const done = () => stopping.delete(stop)
    stop.then(done, done)
    return stop
  }

  function disconnected({ cli: { child }, transport }) {
    return transport.disconnected || !child.stdin.writable || child.stdout.readableEnded ||
      child.exitCode != null || child.signalCode != null
  }

  function park(threadId, entry) {
    while (idle.size >= DESKTOP.work.maxActive) release(idle.keys().next().value)
    const retire = () => { if (idle.get(threadId) === entry) release(threadId) }
    idle.set(threadId, entry)
    entry.retire = retire
    entry.timer = setTimeout(retire, DESKTOP.work.cliIdleMs).unref()
    entry.cli.child.stdin.once('error', retire)
    entry.transport.park(retire)
  }

  async function run(options) {
    const { provider, project, threadId, signal, onProcess, sessionId, model } = options
    if (closed || signal.aborted) return { status: 'cancelled' }
    const cwd = project.path
    const identity = [provider, verifiedIdentity(provider, options.runtime?.binaryPath), options.instanceId, options.runtime?.generation, cwd, project.device, project.inode]
    let entry = take(threadId)
    let visual, browser, reusable = false
    try {
      if (entry && (!sessionId || entry.transport.session.sessionId !== sessionId ||
          (entry.transport.session.model ?? '') !== (model ?? '') ||
          !isDeepStrictEqual(identity, entry.identity) || disconnected(entry))) {
        await entry.cli.close()
        entry = null
      }
      const previous = entry?.environment
      if (enabled(workVisual)) {
        const { createVisualSession } = await import('./visuals.js')
        visual = createVisualSession(process.env.CHONKYFISH_WORK_VISUAL, options.onEvent, signal, previous?.CHONKYFISH_VISUAL_DIR)
      }
      if (broker && enabled(workAutomation)) {
        const { createBrowserSession } = await import('./browser.js')
        const socket = previous?.CHONKYFISH_BROWSER_SOCKET
        browser = await createBrowserSession(process.env.CHONKYFISH_WORK_BROWSER, broker, options, socket && dirname(socket))
      }
      const environment = { ...visual?.environment, ...browser?.environment,
        ...(enabled(workDetails) && { CHONKYFISH_WORK_THREAD: threadId }) }
      if (entry && (disconnected(entry) || !isDeepStrictEqual(environment, previous))) {
        await entry.cli.close()
        entry = null
      }
      if (closed || signal.aborted) return { status: 'cancelled' }
      if (!entry) {
        const cli = launch(provider, cwd, signal, environment, options.runtime)
        entry = { cli, identity, environment, transport: new SessionTransport(cli.child, provider) }
      }
      const { cli, transport } = entry
      if (!cli.child.pid) return { status: 'failed', error: '无法启动本机执行器。' }
      onProcess(cli.child.pid)
      const result = await runTurn({ ...options, child: cli.child, transport, cwd,
        attachments: enabled(workAttachments), browserInstructions: browser?.instructions, visualInstructions: visual?.instructions,
        onEvent: visual?.onEvent ?? options.onEvent })
      if (result.status === 'completed') {
        visual?.collect?.()
        reusable = !!threadId && !!transport.session
      }
      return result
    } catch {
      if (entry) return { status: 'unknown', error: '执行器意外中断，请核实本轮操作。' }
      return signal.aborted ? { status: 'cancelled' } : { status: 'failed', error: '无法验证或启动本机执行器。' }
    } finally {
      browser?.close()
      visual?.close?.()
      if (reusable && !closed && !signal.aborted) park(threadId, entry)
      else await entry?.cli.close()
    }
  }

  return { run, release, async close() {
    closed = true
    for (const id of idle.keys()) release(id)
    await Promise.allSettled(stopping)
  } }
}
