import { once } from 'node:events'
import { lstatSync, mkdtempSync, realpathSync, rmdirSync } from 'node:fs'
import { toolChannel } from '../tool-socket.js'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, normalize } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const { files, work } = DESKTOP
const denied = '任务工具当前不可用或本轮已结束。'
const commands = new Set(['list', 'read', 'create', 'comment', 'report'])

// One private channel is retained with its CLI session. bind() replaces the
// authorized turn context and closes any request that began under the old turn.
export async function taskBridge(tool) {
  if (typeof tool !== 'string' || !isAbsolute(tool) || normalize(tool) !== tool || basename(tool) !== files.workTask) return
  let directory, owner, current = null, closed = false
  const clients = new Set()
  function owned() {
    try { const stat = lstatSync(directory); return stat.isDirectory() && stat.dev === owner.dev && stat.ino === owner.ino && (process.platform === 'win32' || !(stat.mode & 0o077)) }
    catch { return false }
  }
  const { server, listen } = toolChannel({}, socket => {
    const turn = current
    clients.add(socket)
    socket.once('close', () => clients.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(work.setupTimeoutMs, () => socket.destroy())
    const parts = []; let bytes = 0, finished = false
    const reply = (value, fail = false) => {
      if (finished || socket.destroyed) return
      finished = true
      const json = JSON.stringify(fail ? { ok: false, error: denied } : value)
      socket.end(Buffer.byteLength(json) <= work.maxResponseBytes ? json + '\n' : JSON.stringify({ ok: false, error: denied }) + '\n')
    }
    socket.on('data', chunk => {
      if (finished || socket.destroyed) return
      const end = chunk.indexOf(10)
      bytes += end < 0 ? chunk.length : end
      if (bytes > work.maxRequestBytes || (end >= 0 && end !== chunk.length - 1)) return reply(null, true)
      parts.push(end < 0 ? chunk : chunk.subarray(0, end))
      if (end < 0) return
      try {
        const request = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)))
        if (!request || typeof request !== 'object' || Array.isArray(request) || Object.keys(request).some(key => !['command', 'args'].includes(key)) ||
            !commands.has(request.command) || !request.args || typeof request.args !== 'object' || Array.isArray(request.args) ||
            current !== turn || !turn || turn.signal?.aborted || !owned()) return reply(null, true)
        Promise.resolve(turn.execute(request.command, request.args, turn)).then(data => {
          if (current !== turn || turn.signal?.aborted || !owned()) return reply(null, true)
          reply({ ok: true, data })
        }, () => reply(null, true))
      } catch { reply(null, true) }
    })
  })
  server.maxConnections = work.maxPending
  function bind(context, execute) {
    current = !closed && context && typeof context.threadId === 'string' && typeof context.projectId === 'string' &&
      typeof context.turnId === 'string' && context.signal && !context.signal.aborted && typeof execute === 'function' ? { ...context, execute } : null
    for (const socket of clients) socket.destroy()
  }
  function close() {
    if (closed) return
    closed = true; bind(null); server.close()
    if (owned()) try { rmdirSync(directory) } catch {}
  }
  try {
    if (!lstatSync(tool).isFile()) return
    directory = mkdtempSync(join(realpathSync(tmpdir()), files.taskTempPrefix))
    owner = lstatSync(directory)
    const path = listen(directory, files.taskSocket)
    await once(server, 'listening')
    return { environment: { CHONKYFISH_TASK: tool, CHONKYFISH_TASK_SOCKET: path }, bind, close }
  } catch { close() }
}
