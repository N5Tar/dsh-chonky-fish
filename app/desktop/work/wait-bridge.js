import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { toolChannel, shellInstructions } from './tool-socket.js'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { evaluateWaitHealth, formatSilentHint } from './algorithms/background.js'

const { files, work } = DESKTOP
const limits = work.background
// Scoped alternative to t3_background_wait for CLIs without a native shell roster.
// The work host only observes an already-authorized CLI child. It neither
// executes instructions from this socket nor signals a peer-supplied pid.
const instructions = `For a long finite command whose result you need (build, tests, timed wait), run it once through the shell as "$CHONKYFISH_WAIT" run executable arg... (for pipelines use /bin/sh -c '...'). On a taskId reply, finish this turn once other independent work is done. ChonkyFish displays the task and resumes you with the exit status and output. Do not poll, repeat the job, or claim it succeeded before receiving the result. To mark already-running commands, use "$CHONKYFISH_WAIT" wait taskId... with the provider's command or process IDs and check matched/unmatched. Use release taskId... to clear waits without killing commands. Do not wait on servers or watchers left running. Use normal tools for short commands.`

export async function waitBridge(tool, options = {}) {
  if (!isAbsolute(tool) || basename(tool) !== files.workWait || !lstatSync(tool).isFile()) return
  const watchdogLimits = { ...limits, ...options.limits }
  const directory = mkdtempSync(join(realpathSync(tmpdir()), files.waitTempPrefix))
  const sockets = new Set(), jobs = new Map()
  let path, current, retained
  const { server, listen } = toolChannel({}, socket => {
    const owner = current
    if (!owner || owner.signal.aborted) return socket.destroy()
    const group = owner.background
    sockets.add(socket)
    socket.setEncoding('utf8')
    socket.setTimeout(work.setupTimeoutMs, () => socket.destroy())
    let line = '', job
    function update(status, exitCode) {
      owner.onEvent({ type: 'step', id: job.id, helper: true, awaited: true, backgroundKind: 'command',
        title: '执行命令', kind: 'command', summary: job.command, detail: job.output, progress: job.progress,
        status, exitCode, discard: job.item?.released })
    }
    function finish(status, exitCode) {
      if (!job || !jobs.delete(job.id)) return
      clearTimeout(job.timer)
      clearInterval(job.watchdog)
      job.progress = ''
      update(group.stopping ? 'cancelled' : status, exitCode)
    }
    function receive(data) {
      if (!job) {
        if (current !== owner || owner.signal.aborted || group.detached) return socket.destroy()
        if (typeof data.waiting === 'boolean') {
          const ids = data.taskIds
          if (!Array.isArray(ids) || !ids.length || ids.length > limits.maxTasks ||
              ids.some(id => typeof id !== 'string' || !id.trim() || id.length > work.maxRequestIdChars)) return socket.destroy()
          const tasks = [group, ...retained].flatMap(g => [...g.items.values()]).filter(t => t.kind === 'command')
          const matched = [], unmatched = []
          for (const id of new Set(ids)) {
            const matches = tasks.filter(task => task.nativeId === id || task.processId === id)
            if (matches.length !== 1) { unmatched.push(id); continue }
            matches[0].awaited = data.waiting
            matches[0].released = !data.waiting
            matched.push(id)
          }
          if (matched.length) owner.onBackgroundChange?.()
          return socket.end(JSON.stringify({ matched, unmatched }) + '\n')
        }
        if (typeof data.command !== 'string' || !data.command.trim() || data.command.length > limits.commandChars ||
            jobs.size >= limits.maxTasks || group.items.size >= limits.maxTasks) return socket.destroy()
        const started = Date.now()
        job = { id: randomUUID(), command: data.command, output: '', progress: '',
          lastHeartbeatAt: started, lastOutputAt: started, watchdog: null }
        update('running')
        job.item = group.items.get('step:' + job.id)
        if (!job.item) return socket.destroy()
        job.item.stop = () => socket.end('stop\n')
        jobs.set(job.id, job)
        socket.setTimeout(0)
        const probeMs = Math.max(25, Math.min(5000, Math.floor(watchdogLimits.heartbeatTimeoutMs / 4)))
        job.watchdog = setInterval(() => {
          if (!jobs.has(job.id)) return
          const health = evaluateWaitHealth({
            now: Date.now(),
            lastHeartbeatAt: job.lastHeartbeatAt,
            lastOutputAt: job.lastOutputAt,
          }, watchdogLimits)
          if (health.action === 'timeout') {
            job.output = (job.output + '\n[FishWait] 后台任务心跳超时，已自动结束等待。\n').slice(-work.maxStepChars).toWellFormed()
            try { socket.end('stop\n') } catch {}
            finish('failed', null)
            socket.destroy()
            return
          }
          const hint = formatSilentHint(health.silentMs, watchdogLimits.silentWarnMs)
          if (hint !== job.progress) {
            job.progress = hint
            try { update('running') } catch { socket.destroy() }
          }
        }, probeMs)
        job.watchdog.unref()
        socket.write(JSON.stringify({ taskId: job.id }) + '\n')
        return
      }
      if (!jobs.has(job.id)) return
      if (data.heartbeat === true) {
        job.lastHeartbeatAt = Date.now()
        return
      }
      if (typeof data.output === 'string') {
        const nowTs = Date.now()
        job.lastHeartbeatAt = nowTs
        job.lastOutputAt = nowTs
        job.progress = ''
        job.output = (job.output + data.output).slice(-work.maxStepChars).toWellFormed()
        job.timer ??= setTimeout(() => {
          job.timer = null
          try { update('running') } catch { socket.destroy() }
        }, work.pushDelayMs)
      } else if (data.finished === true) {
        finish(data.exitCode === 0 ? 'completed' : 'failed', Number.isSafeInteger(data.exitCode) ? data.exitCode : null)
        socket.end()
      } else socket.destroy()
    }
    socket.on('data', chunk => {
      line += chunk
      try {
        let end
        while ((end = line.indexOf('\n')) !== -1) {
          if (end > limits.maxFrameBytes) return socket.destroy()
          receive(JSON.parse(line.slice(0, end)))
          line = line.slice(end + 1)
        }
        if (line.length > limits.maxFrameBytes) socket.destroy()
      } catch { socket.destroy() }
    })
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      sockets.delete(socket)
      try { finish('failed', null) } catch { group.close(true) }
    })
  })
  server.maxConnections = limits.maxTasks + work.maxPending
  function close() {
    current = null
    server.close()
    for (const j of jobs.values()) {
      clearTimeout(j.timer)
      clearInterval(j.watchdog)
    }
    for (const socket of sockets) socket.destroy()
    rmSync(directory, { recursive: true, force: true })
  }
  try {
    path = listen(directory, files.waitSocket)
    await once(server, 'listening')
  } catch { close(); return }
  return { environment: { CHONKYFISH_WAIT: tool, CHONKYFISH_WAIT_SOCKET: path }, instructions: shellInstructions(instructions),
    bind(options, groups) { current = options; retained = groups }, close }
}
