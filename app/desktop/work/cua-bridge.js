/**
 * 工作台 CLI 用的受控 cua-driver stdio MCP 桥接进程。
 * 只接收 cua.json 路径参数，实时执行 work 作用域工具过滤、后台投递参数补齐，
 * 并在父进程断开 stdin 或取消轮次时可靠清理子进程。
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { cuaRegistry } from '../../../core/modules/cua/registry.js'
import { readCuaConfig } from '../../shared/cua/store.js'
import { resolveCuaBinary } from '../../shared/cua/driver.js'

const [file] = process.argv.slice(2)
const lifetime = new AbortController()
const { signal } = lifetime
const listing = new Set()

async function send(stream, message) {
  if (!stream.write(JSON.stringify(message) + '\n')) await once(stream, 'drain')
}

function publish(message) {
  if (!message.method && listing.delete(message.id) && Array.isArray(message.result?.tools)) {
    const config = readCuaConfig(file)
    message.result.tools = cuaRegistry.filterTools(message.result.tools, config, 'work')
  }
  return send(process.stdout, message)
}

function failure(id, code, message) {
  if (id != null) return publish({ jsonrpc: '2.0', id, error: { code, message } })
}

function stop() {
  if (!signal.aborted) lifetime.abort()
  process.stdin.destroy()
}

async function main() {
  const initial = readCuaConfig(file)
  if (!initial.scopes.work.enabled || initial.backend !== 'driver') return
  const binary = resolveCuaBinary(initial)
  if (!binary.found) return

  const child = spawn(binary.path, ['mcp'], {
    env: process.env,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  child.on('error', stop)
  child.on('exit', stop)
  child.stdin.on('error', stop)
  signal.addEventListener('abort', () => {
    try { child.stdin.end() } catch { /* ignore */ }
    try { child.kill('SIGTERM') } catch { /* ignore */ }
    setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }, DESKTOP.work.terminateMs).unref()
  }, { once: true })

  async function relay() {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line.trim()) await publish(JSON.parse(line))
    }
  }
  relay().then(stop, stop)

  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue
    const message = JSON.parse(line)
    const { id, method, params } = message
    if (method) {
      const config = readCuaConfig(file)
      if (!config.scopes.work.enabled) {
        await failure(id, -32601, '桌面操控已在工作台停用')
        continue
      }
      if (method === 'tools/call') {
        const toolName = params?.name
        if (!cuaRegistry.isToolEnabled(toolName, config, 'work')) {
          await failure(id, -32601, '该桌面操控工具已停用')
          continue
        }
        const effectiveArgs = cuaRegistry.applyDeliveryMode(toolName, params?.arguments, config.deliveryMode)
        message.params = { ...params, arguments: effectiveArgs }
      }
      if (method === 'tools/list') listing.add(id)
    }
    await send(child.stdin, message)
  }
}

process.stdout.on('error', stop)
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
main().then(stop, stop)
