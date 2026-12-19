/**
 * Stdio endpoint for a single work service. Only a configuration fingerprint
 * travels through CLI arguments. Never put OAuth, headers or env in CLI config.
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { workIdentity } from '../../shared/mcp/algorithms/identity.js'
import { resolveServerWithAuth } from '../../shared/mcp/auth.js'
import { createHttpSession } from '../../shared/mcp/client.js'
import { listServers, serverEnabled, toolEnabled } from '../../shared/mcp/store.js'

const [file, identity] = process.argv.slice(2)
const lifetime = new AbortController()
const { signal } = lifetime
const listing = new Set()
const current = () => listServers(file).find(row => serverEnabled(row, 'work') && workIdentity(row) === identity)
async function send(stream, message) {
  if (!stream.write(JSON.stringify(message) + '\n')) await once(stream, 'drain')
}
function publish(message) {
  if (!message.method && listing.delete(message.id) && Array.isArray(message.result?.tools)) {
    const active = current()
    message.result.tools = message.result.tools.filter(tool => active && toolEnabled(active, tool.name, 'work'))
  }
  return send(process.stdout, message)
}
function failure(id, code, message) {
  if (id != null) return publish({ jsonrpc: '2.0', id, error: { code, message } })
}

async function local(server) {
  const child = spawn(server.command, server.args, {
    env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'ignore'],
  })
  child.on('error', stop)
  child.stdin.on('error', stop)
  signal.addEventListener('abort', () => {
    child.stdin.end()
    child.kill()
    setTimeout(() => child.kill('SIGKILL'), DESKTOP.work.terminateMs).unref()
  }, { once: true })
  async function relay() {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line.trim()) await publish(JSON.parse(line))
    }
  }
  relay().then(stop, stop)
  return message => send(child.stdin, message)
}

async function remote(server) {
  const session = createHttpSession(server, fetch, signal)
  let expiresAt = 0, refreshing
  async function authorize() {
    const auth = await resolveServerWithAuth(server, { mcpFile: file, signal, persist: false })
    if (!auth.ok) throw new Error()
    server.accessToken = auth.server.accessToken
    expiresAt = auth.expiresAt ?? Infinity
  }
  return async ({ method, params, id }) => {
    if (method === 'server/discover') return failure(id, -32601, 'Method not found')
    if (expiresAt <= Date.now() + DESKTOP.mcp.refreshBeforeMs) {
      refreshing ??= authorize().finally(() => { refreshing = null })
      await refreshing
      if (!current()) return failure(id, -32601, '该 MCP 服务已停用')
    }
    if (id == null) return session.notify(method, params)
    const result = await session.request(method, params)
    return publish({ jsonrpc: '2.0', id, result })
  }
}

function stop() {
  if (!signal.aborted) lifetime.abort()
  process.stdin.destroy()
}

async function main() {
  const server = current()
  if (!server) return
  const forward = await (server.transport === 'stdio' ? local(server) : remote(server))
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue
    const message = JSON.parse(line)
    const { id, method, params } = message
    if (method && (!current() || (method === 'tools/call' && !toolEnabled(server, params?.name, 'work')))) {
      await failure(id, -32601, '该 MCP 服务或工具已停用')
      continue
    }
    if (method === 'tools/list') listing.add(id)
    // A stdio server may ask the client for data before completing a tool.
    // Do not block reading the response while the call is pending.
    if (server.transport === 'stdio') await forward(message)
    else forward(message).catch(() => failure(id, -32603, 'MCP 请求失败')).catch(stop)
  }
}
process.stdout.on('error', stop)
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
main().then(stop, stop)
