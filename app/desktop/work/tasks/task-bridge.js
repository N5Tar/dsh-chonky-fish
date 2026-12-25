import { once } from 'node:events'
import { lstatSync, mkdtempSync, realpathSync, rmdirSync } from 'node:fs'
import { toolChannel } from '../tool-socket.js'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, normalize } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { WorkError } from '../database.js'
import { redactSecrets } from '../memories/algorithms/redact.js'

const { files, work } = DESKTOP
const denied = '任务工具当前不可用或本轮已结束。'
const commands = new Set(['current', 'list', 'sync', 'read', 'create', 'dispatch', 'retry', 'cancel', 'bind', 'unbind', 'comment', 'report'])
const safeErrors = new Map([
  ['INVALID_ARGS', '任务参数无效，请检查命令和 JSON 参数。'],
  ['TASK_NOT_FOUND', '找不到指定任务，请先运行 list 或 current。'],
  ['TASK_CONFLICT', '任务状态已变化，请重新读取后重试。'],
  ['DISPATCH_LOCKED', '当前任务会话不能递归派发、重试或取消任务。'],
  ['BIND_REQUIRES_WORKTREE', '挂钩任务需要当前项目中的独立功能分支工作树。'],
  ['REPORT_NOT_ALLOWED', '当前任务或轮次不允许上报该状态。'],
  ['AUTH_REQUIRED', '当前项目的远端账号未验证或与 assignee 不一致。'],
])
function safeError(error) {
  if (safeErrors.has(error?.code)) return safeErrors.get(error.code)
  if (error instanceof WorkError) return '任务操作未获准，请检查当前项目、任务状态和会话绑定后重试。'
  // Sanitize before any diagnostic/fallback handling; never return provider or OS error text.
  const safeDetail = redactSecrets(typeof error?.message === 'string' ? error.message : '')
  try { console.error('[FishTask]', safeDetail || 'unknown error') } catch {}
  return '任务工具遇到内部错误，请检查工作台状态后重试。'
}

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
  const { server, listen } = toolChannel({ allowHalfOpen: true }, socket => {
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
        }, error => {
          if (current !== turn || turn.signal?.aborted || !owned()) return reply(null, true)
          reply({ ok: false, error: safeError(error) })
        })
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
