import { setTimeout as delay } from 'node:timers/promises'
import { channel } from 'node:diagnostics_channel'
import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { workAttachments, workCua, workDetails, workVisual, workAutomation, workIssues, workMcp, workTasks } from './manifest.js'
import { launchCli, verifiedIdentity } from './cli.js'
import { runTurn } from './protocol/index.js'
import { SessionTransport } from './protocol/rpc.js'
import { createAgentBridge } from './agent-bridge.js'
import { workbenchInstructions } from './workbench-instructions.js'
import { panelInstructions } from './details/panel-tool.js'
import { shellInstructions } from './tool-socket.js'

// A CLI inherits the project's cwd and the thread's tool environment at spawn.
// Keep at most one idle process per conversation, never lend it to a different
// thread or checkout. Active turns are owned and cancelled by the timeline.
export function createTurnExecutor(enabled, broker, launch = launchCli, mcpFile, cuaFile) {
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

  function closeEntry(entry) {
    entry.transport.disconnect()
    entry.wait?.close()
    entry.issue?.close()
    entry.task?.close()
    entry.panel?.close()
    return Promise.allSettled([entry.agent?.close(), entry.cli.close()])
  }

  function release(threadId) {
    const entry = take(threadId)
    if (!entry) return
    const stop = closeEntry(entry)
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
    const evictable = [...idle].filter(([, state]) => !state.transport.background.size)
    if (evictable.length >= DESKTOP.work.maxIdleProcesses) release(evictable[0][0])
    const retire = () => { if (idle.get(threadId) === entry) release(threadId) }
    idle.set(threadId, entry)
    entry.retire = retire
    entry.expire = () => {
      if (idle.get(threadId) !== entry || entry.transport.background.size) return
      clearTimeout(entry.timer)
      entry.timer = setTimeout(retire, DESKTOP.work.cliIdleMs).unref()
    }
    entry.expire()
    entry.cli.child.stdin.once('error', retire)
    entry.transport.park(retire)
  }

  async function run(options) {
    const delays = DESKTOP.work.cliStartRetryDelaysMs
    const setupUntil = performance.now() + DESKTOP.work.cliStartTimeoutMs
    options = { ...options, setupUntil }
    for (let attempt = 0; ; attempt++) {
      const result = await runOnce(options)
      if (!result.retrySetup || options.wake || attempt === delays.length ||
          performance.now() + delays[attempt] >= setupUntil) return result
      if (result.resumeSetup) options = { ...options, sessionId: result.resumeSetup, changeModel: true }
      if (closed || options.signal.aborted) return { status: 'cancelled' }
      options.onRetry?.(attempt + 1, delays.length)
      try { await delay(delays[attempt], undefined, { signal: options.signal }) }
      catch (error) {
        if (options.signal.aborted) return { status: 'cancelled' }
        throw error
      }
    }
  }

  async function runOnce(options) {
    const { readIssue, ...turn } = options
    const { provider, project, threadId, signal, onProcess, sessionId, changeModel } = options
    if (closed || signal.aborted) return { status: 'cancelled' }
    const cwd = project.path
    const identity = [provider, verifiedIdentity(provider, options.runtime?.binaryPath), options.instanceId, options.runtime?.generation, cwd, project.device, project.inode]
    let entry = take(threadId)
    let visual, browser, wait, issue, taskTool, panelTool, agent, reusable = false
    try {
      let mcpServers = [], runtime = options.runtime
      let codexOverrides = null
      if (!options.subagent && mcpFile && enabled(workMcp)) {
        const { workMcpPlan, withMcpOverrides } = await import('./mcp.js')
        mcpServers = workMcpPlan(mcpFile, provider, cwd, runtime)
        codexOverrides = withMcpOverrides
      }
      if (!options.subagent && cuaFile && enabled(workCua)) {
        const { workCuaPlan } = await import('./cua.js')
        const cuaServers = workCuaPlan(cuaFile, provider, cwd, runtime)
        if (cuaServers.length) {
          mcpServers = [...mcpServers, ...cuaServers]
          if (!codexOverrides) codexOverrides = (await import('./mcp.js')).withMcpOverrides
        }
      }
      if (provider === 'codex' && mcpServers.length && codexOverrides) {
        runtime = codexOverrides(runtime, mcpServers)
      }
      if (options.subagent) runtime = { ...runtime, subagent:true }
      const agyPermission = options.agyPermission ?? 'full'
      if (provider === 'agy' && agyPermission === 'ask') runtime = { ...runtime, agyPermission }
      identity.push(agyPermission)
      identity.push(mcpServers)
      if (entry && (!sessionId || entry.transport.session.sessionId !== sessionId ||
          changeModel ||
          !isDeepStrictEqual(identity, entry.identity) || disconnected(entry))) {
        await closeEntry(entry)
        entry = null
      }
      const previous = entry?.environment
      if (!options.subagent && enabled(workVisual)) {
        const { createVisualSession } = await import('./visuals.js')
        visual = createVisualSession(process.env.CHONKYFISH_WORK_VISUAL, options.onEvent, signal, previous?.CHONKYFISH_VISUAL_DIR)
      }
      if (!options.subagent && broker && !turn.browserTool && enabled(workAutomation)) {
        const { createBrowserSession } = await import('./browser.js')
        const socket = previous?.CHONKYFISH_BROWSER_SOCKET
        browser = await createBrowserSession(process.env.CHONKYFISH_WORK_BROWSER, broker, options, process.platform === 'win32' ? undefined : socket && dirname(socket))
      }
      if (!options.subagent && options.background && process.env.CHONKYFISH_WORK_WAIT) {
        const { waitBridge } = await import('./wait-bridge.js')
        wait = entry?.wait ?? await waitBridge(process.env.CHONKYFISH_WORK_WAIT).catch(() => undefined)
      }
      agent = entry?.agent
      if (!agent && !options.wake && options.background && !options.subagent && process.env.CHONKYFISH_WORK_AGENT && options.agentContext) {
        agent = createAgentBridge({ ...options.agentContext, agentPath:process.env.CHONKYFISH_WORK_AGENT,
          execute:child => run({ ...child, agyPermission:options.agyPermission, runtime:options.agentContext.runner.runtime(child.instanceId) }) })
      }
      agent?.bind(options, options.background)
      const agentInstructions = agent?.instructions(provider, options.model || '')
      const environment = { ...visual?.environment, ...browser?.environment, ...wait?.environment, ...agent?.environment,
        ...(!options.subagent && enabled(workDetails) && { CHONKYFISH_WORK_THREAD: threadId }) }
      const taskBinding = !options.subagent && enabled(workTasks) && process.env.CHONKYFISH_WORK_TASK
        ? (typeof options.taskContext === 'function' ? await options.taskContext() : options.taskContext) : null
      const taskContext = taskBinding ? { ...taskBinding, threadId, turnId:options.turnId, projectId:project.id, cwd, signal } : null
      const taskNeeded = !!(taskContext && typeof options.taskCommand === 'function')
      const keepTask = taskNeeded && !!entry?.task && previous?.CHONKYFISH_TASK === process.env.CHONKYFISH_WORK_TASK && !disconnected(entry)
      if (keepTask) Object.assign(environment, entry.task.environment)
      const panelPath = !options.subagent && enabled(workDetails) && options.panelCommand && process.env.CHONKYFISH_WORK_PANEL
      const keepPanel = panelPath && entry?.panel && previous?.CHONKYFISH_PANEL === panelPath && !disconnected(entry)
      if (keepPanel) Object.assign(environment, entry.panel.environment)
      const mustReplaceEntry = (taskNeeded && !keepTask) || (panelPath && !keepPanel)
      if (!options.subagent && typeof readIssue === 'function' && enabled(workIssues) && process.env.CHONKYFISH_WORK_ISSUE) {
        const tool = process.env.CHONKYFISH_WORK_ISSUE
        const { issueBridge } = await import('./issue-bridge.js')
        // A replacement CLI gets a new socket even when its thread is unchanged.
        issue = !mustReplaceEntry && entry?.issue && previous.CHONKYFISH_ISSUE === tool && !disconnected(entry) &&
          isDeepStrictEqual({ ...environment, ...entry.issue.environment }, previous)
          ? entry.issue : await issueBridge(tool)
        Object.assign(environment, issue?.environment)
      }
      if (entry && (mustReplaceEntry || disconnected(entry) || !isDeepStrictEqual(environment, previous))) {
        if (wait === entry.wait) entry.wait = null
        await closeEntry(entry)
        entry = null
      }
      if (closed || signal.aborted) return { status: 'cancelled' }
      if (!entry && options.wake) return { status: 'failed', error: '后台任务已结束，原执行器连接已关闭，未自动续跑。' }
      if (taskNeeded) {
        taskTool = entry?.task || await (await import('./tasks/task-bridge.js')).taskBridge(process.env.CHONKYFISH_WORK_TASK)
        Object.assign(environment, taskTool?.environment)
      }
      if (panelPath) {
        panelTool = entry?.panel || await (await import('./details/panel-bridge.js')).panelBridge(panelPath)
        Object.assign(environment, panelTool?.environment)
      }
      const reused = Boolean(entry)
      if (!entry) {
        const cli = launch(provider, cwd, signal, environment, runtime)
        entry = { ...entry, agent, cli, identity, instanceId: options.instanceId ?? provider, environment, wait, issue, task:taskTool, panel:panelTool,
          transport: new SessionTransport(cli.child, provider) }
      }
      const { cli, transport } = entry
      if (!cli.child.pid) return { status: 'failed', error: '无法启动本机执行器。' }
      onProcess(cli.child.pid)
      channel('chonkyfish.work.cli').publish({ provider, pid: cli.child.pid, action: reused ? 'reuse' : 'launch' })
      const emit = visual?.onEvent ?? options.onEvent
      issue?.bind({ readIssue, signal })
      taskTool?.bind(taskContext, options.taskCommand)
      panelTool?.bind({ threadId, projectId: options.agentContext?.projectId ?? project.id, turnId: options.turnId, signal }, options.panelCommand)
      const result = await runTurn({ ...turn, mcpServers, child: cli.child, transport, cwd, issueTool: !!issue, waitInstructions: wait?.instructions,
        attachments: !options.subagent && enabled(workAttachments), visualInstructions: visual?.instructions,
        ...(!options.subagent && { workbenchInstructions: workbenchInstructions({ cwd }) }),
        ...(agentInstructions && { agentInstructions }),
        ...(panelTool && { panelInstructions: shellInstructions(panelInstructions) }),
        ...(taskTool && options.taskInstructions && { taskInstructions: shellInstructions(options.taskInstructions +
          (taskTool.environment.CHONKYFISH_ENV ? '\nFishEnv: "$CHONKYFISH_ENV" check for Git and GitHub CLI status. "$CHONKYFISH_ENV" install gh only on request, with owner confirmation.' : '')) }),
        browserInstructions: browser?.instructions ?? turn.browserTool?.instructions,
        onEvent(event) {
          emit(event)
          if (event.type === 'session') wait?.bind(options, transport.background)
        } })
      if (result.status === 'completed') {
        visual?.collect?.()
        reusable = !!threadId && !!transport.session
        const group = options.background
        if (group?.active && reusable && !signal.aborted) {
          group.detach()
          transport.background.add(group)
          group.dispose = () => {
            transport.background.delete(group)
            entry.expire?.()
          }
        }
      }
      return result
    } catch {
      if (entry) return { status: 'unknown', error: '执行器意外中断，本轮结果未知。' }
      return signal.aborted ? { status: 'cancelled' } : { status: 'failed', error: '无法验证或启动本机执行器。' }
    } finally {
      issue?.bind(null)
      panelTool?.bind(null)
      taskTool?.bind(null, options.taskCommand)
      agent?.bind(null)
      if (agent && entry?.agent !== agent) await agent.close()
      if (issue && entry?.issue !== issue) issue.close()
      if (panelTool && entry?.panel !== panelTool) panelTool.close()
      if (taskTool && entry?.task !== taskTool) taskTool.close()
      wait?.bind(null)
      if (wait && entry?.wait !== wait) wait.close()
      browser?.close()
      visual?.close?.()
      if (reusable && !closed && !signal.aborted) park(threadId, entry)
      else if (entry) await closeEntry(entry)
    }
  }

  function releaseInstance(instanceId) {
    for (const [threadId, entry] of idle) {
      if (entry.instanceId === instanceId) release(threadId)
    }
  }

  return { run, release, releaseInstance, async close() {
    closed = true
    for (const id of idle.keys()) release(id)
    await Promise.allSettled(stopping)
  } }
}
