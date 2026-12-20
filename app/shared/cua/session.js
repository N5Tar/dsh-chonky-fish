/**
 * 复用型 cua-driver stdio MCP 会话。
 * 陪伴对话单轮常连续调用 5-15 次桌面操作，使用按需拉起 + 空闲超时自动回收的长连接会话，
 * 避免每次工具调用重复拉起和握手子进程。
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { DESKTOP } from '../../../core/contracts/spec.js'

const PROTOCOL_VERSION = '2024-11-05'
const CLIENT_INFO = { name: 'chonkyfish-cua', version: '1.0.0' }

function terminateChild(child) {
  if (!child) return
  try { child.stdin?.end() } catch { /* ignore */ }
  try {
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGTERM')
  } catch { /* ignore */ }
  const killTimer = setTimeout(() => {
    try {
      if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL')
    } catch { /* ignore */ }
  }, DESKTOP.work.terminateMs)
  killTimer.unref?.()
}

export function createCuaSession({
  binaryPath,
  args = ['mcp'],
  env = process.env,
  idleMs = DESKTOP.cua.idleSessionMs,
  requestTimeoutMs = DESKTOP.cua.toolTimeoutMs,
  spawnImpl = spawn,
  logger = null,
} = {}) {
  let state = null
  let connecting = null
  let closed = false
  let idleTimer = null
  let nextId = 1

  function clearIdle() {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  function armIdle() {
    clearIdle()
    if (!state || !Number.isFinite(idleMs) || idleMs <= 0) return
    if (state.pending.size > 0) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      disconnect(new Error('Cua 会话空闲已自动回收'))
    }, idleMs)
    idleTimer.unref?.()
  }

  function disconnect(reason = new Error('Cua 会话已关闭')) {
    clearIdle()
    const current = state
    state = null
    if (!current) return
    current.closed = true
    try { current.rl?.close() } catch { /* ignore */ }
    for (const [, pending] of current.pending) {
      clearTimeout(pending.timer)
      pending.reject(reason)
    }
    current.pending.clear()
    terminateChild(current.child)
  }

  function sendRaw(conn, payload) {
    return new Promise((resolve, reject) => {
      if (conn.closed || !conn.child.stdin || conn.child.stdin.destroyed) {
        reject(new Error('Cua 驱动管道已断开'))
        return
      }
      const line = JSON.stringify(payload) + '\n'
      conn.child.stdin.write(line, 'utf8', err => {
        if (err) reject(err)
        else resolve()
      })
    })
  }

  function rpcOn(conn, method, params, { timeoutMs = requestTimeoutMs, signal } = {}) {
    return new Promise((resolve, reject) => {
      if (conn.closed) {
        reject(new Error('Cua 驱动会话已关闭'))
        return
      }
      const id = nextId++
      const onAbort = () => {
        cleanup()
        reject(new Error('桌面操控请求已取消'))
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`桌面操控请求超时（${method}）`))
      }, timeoutMs)
      timer.unref?.()

      function cleanup() {
        clearTimeout(timer)
        conn.pending.delete(id)
        if (signal) signal.removeEventListener('abort', onAbort)
        if (state === conn) armIdle()
      }

      if (signal) {
        if (signal.aborted) {
          clearTimeout(timer)
          reject(new Error('桌面操控请求已取消'))
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }

      clearIdle()
      conn.pending.set(id, {
        timer,
        resolve(result) {
          cleanup()
          resolve(result)
        },
        reject(err) {
          cleanup()
          reject(err)
        },
      })

      sendRaw(conn, { jsonrpc: '2.0', id, method, params }).catch(err => {
        const entry = conn.pending.get(id)
        if (entry) entry.reject(err)
      })
    })
  }

  async function spawnAndInit(signal) {
    if (closed) throw new Error('Cua 会话管理器已停用')
    if (!binaryPath) throw new Error('未找到 cua-driver 可执行文件')
    const child = spawnImpl(binaryPath, args, {
      env, windowsHide:true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const conn = {
      child,
      rl: createInterface({ input: child.stdout }),
      pending: new Map(),
      stderr: '',
      closed: false,
    }
    child.stderr?.on('data', chunk => {
      conn.stderr = (conn.stderr + String(chunk)).slice(-2000)
    })
    conn.rl.on('line', line => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg
      try { msg = JSON.parse(trimmed) } catch { return }
      if (msg.id == null) return
      const entry = conn.pending.get(msg.id)
      if (!entry) return
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      } else {
        entry.resolve(msg.result)
      }
    })
    const onDown = err => {
      if (conn.closed) return
      const detail = err?.message || conn.stderr.trim() || 'cua-driver 进程已退出'
      if (state === conn) disconnect(new Error(detail))
      else {
        conn.closed = true
        for (const [, p] of conn.pending) {
          clearTimeout(p.timer)
          p.reject(new Error(detail))
        }
        conn.pending.clear()
      }
    }
    child.once('error', onDown)
    child.once('exit', () => onDown())
    child.stdin.once('error', onDown)

    try {
      await rpcOn(conn, 'initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      }, { timeoutMs: Math.min(requestTimeoutMs, 10_000), signal })
      await sendRaw(conn, { jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
      if (closed || conn.closed) {
        terminateChild(child)
        throw new Error('Cua 会话初始化期间被关闭')
      }
      state = conn
      armIdle()
      return conn
    } catch (error) {
      conn.closed = true
      try { conn.rl.close() } catch { /* ignore */ }
      terminateChild(child)
      logger?.warn?.('[cua] 会话初始化失败:', error.message)
      throw error
    }
  }

  async function ensureConnected(signal) {
    if (closed) throw new Error('Cua 会话管理器已停用')
    if (state && !state.closed && state.child.exitCode == null && state.child.signalCode == null) {
      return state
    }
    if (!connecting) {
      connecting = spawnAndInit(signal).finally(() => { connecting = null })
    }
    return connecting
  }

  async function listTools(options = {}) {
    let conn = await ensureConnected(options.signal)
    try {
      const result = await rpcOn(conn, 'tools/list', {}, options)
      return Array.isArray(result?.tools) ? result.tools : []
    } catch (error) {
      if (closed || options.signal?.aborted) throw error
      // Broken pipe / crashed driver: retry listTools once on a fresh child.
      disconnect(error)
      conn = await ensureConnected(options.signal)
      const result = await rpcOn(conn, 'tools/list', {}, options)
      return Array.isArray(result?.tools) ? result.tools : []
    }
  }

  async function callTool(name, toolArgs = {}, options = {}) {
    const conn = await ensureConnected(options.signal)
    return rpcOn(conn, 'tools/call', { name, arguments: toolArgs }, options)
  }

  return {
    listTools,
    callTool,
    isConnected: () => Boolean(state && !state.closed && state.child.exitCode == null),
    pid: () => (state && !state.closed ? state.child.pid : null),
    close() {
      closed = true
      disconnect(new Error('Cua 会话已关闭'))
    },
  }
}
