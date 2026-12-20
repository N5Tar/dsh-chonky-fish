import { once } from 'node:events'
import { lstatSync, mkdtempSync, realpathSync, rmdirSync } from 'node:fs'
import { toolChannel } from './tool-socket.js'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, normalize } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'

const { files, work } = DESKTOP
const denied = JSON.stringify({ error: '议题不可用或未获授权。' }) + '\n'

// The CLI keeps one private socket path. Only the active turn supplies a
// reader, and an open connection never carries over to a new binding.
export async function issueBridge(tool) {
  if (typeof tool !== 'string' || !isAbsolute(tool) || normalize(tool) !== tool || basename(tool) !== files.workIssue) return
  let directory, owner, current, closed = false
  const clients = new Set()
  function owned() {
    try {
      const stat = lstatSync(directory)
      return stat.isDirectory() && stat.dev === owner.dev && stat.ino === owner.ino && (process.platform === 'win32' || !(stat.mode & 0o077))
    } catch { return false }
  }
  const { server, listen } = toolChannel({}, socket => {
    const turn = current
    clients.add(socket)
    socket.on('close', () => clients.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(work.setupTimeoutMs, () => socket.destroy())
    if (!turn || turn.signal?.aborted) return socket.end(denied)
    const parts = []
    let bytes = 0
    socket.on('data', chunk => {
      if (socket.destroyed || socket.writableEnded) return
      const end = chunk.indexOf(10)
      bytes += end < 0 ? chunk.length : end
      if (bytes > work.maxRequestBytes || (end >= 0 && end !== chunk.length - 1)) return socket.end(denied)
      parts.push(end < 0 ? chunk : chunk.subarray(0, end))
      if (end < 0) return
      try {
        const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)))
        const { issueId, cursor } = data
        if (!Number.isSafeInteger(issueId) || issueId <= 0 ||
            Object.keys(data).some(key => key !== 'issueId' && key !== 'cursor') ||
            (cursor !== undefined && (typeof cursor !== 'string' || !cursor.trim() || /[\x00-\x1f\x7f]/.test(cursor))) ||
            current !== turn || turn.signal?.aborted || !owned()) return socket.end(denied)
        const response = JSON.stringify(turn.readIssue(issueId, cursor))
        socket.end(Buffer.byteLength(response) <= work.maxResponseBytes ? response + '\n' : denied)
      } catch { socket.end(denied) }
    })
  })
  server.maxConnections = work.maxPending
  function bind(options) {
    current = !closed && typeof options?.readIssue === 'function' ? options : null
    for (const socket of clients) socket.destroy()
  }
  function close() {
    if (closed) return
    closed = true
    bind(null)
    server.close()
    // Node unlinks its own Unix socket. Never remove unrelated files.
    if (owned()) try { rmdirSync(directory) } catch {}
  }
  try {
    if (!lstatSync(tool).isFile()) return
    directory = mkdtempSync(join(realpathSync(tmpdir()), files.issueTempPrefix))
    owner = lstatSync(directory)
    const path = listen(directory, files.issueSocket)
    await once(server, 'listening')
    return { environment: { CHONKYFISH_ISSUE: tool, CHONKYFISH_ISSUE_SOCKET: path }, bind, close }
  } catch { close() }
}
