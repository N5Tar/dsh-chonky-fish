/**
 * 接入外部 MCP：Streamable HTTP（JSON / SSE 响应）或本机 stdio。
 * 先 initialize，再调 tools/list 或 tools/call。
 */
import { spawn } from 'node:child_process'

const PROTOCOL = '2024-11-05'

async function withMcpSession(server, { fetchImpl = fetch, spawnImpl = spawn, signal } = {}, run) {
  const session = server.transport === 'stdio'
    ? createStdioSession(server, spawnImpl, signal)
    : createHttpSession(server, fetchImpl, signal)
  try {
    await session.request('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'chonkyfish', version: '0.4.10' },
    })
    await session.notify('notifications/initialized')
    return await run(session)
  } finally {
    await session.close()
  }
}

export async function listMcpTools(server, { fetchImpl = fetch, spawnImpl = spawn, signal } = {}) {
  return withMcpSession(server, { fetchImpl, spawnImpl, signal }, async session => {
    const tools = [], seen = new Set()
    let cursor
    do {
      const result = await session.request('tools/list', cursor ? { cursor } : {})
      if (Array.isArray(result?.tools)) tools.push(...result.tools)
      cursor = result?.nextCursor
      if (cursor && seen.has(cursor)) throw new Error('MCP 工具分页重复')
      seen.add(cursor)
    } while (cursor)
    return tools.map(tool => ({
      name: typeof tool?.name === 'string' ? tool.name : '',
      description: typeof tool?.description === 'string' ? tool.description : '',
      ...(tool?.inputSchema && typeof tool.inputSchema === 'object' ? { inputSchema: tool.inputSchema } : {}),
    })).filter(tool => tool.name)
  })
}

export async function callMcpTool(server, name, args = {}, { fetchImpl = fetch, spawnImpl = spawn, signal } = {}) {
  if (typeof name !== 'string' || !name.trim()) throw new TypeError('MCP tool name is required')
  return withMcpSession(server, { fetchImpl, spawnImpl, signal }, async session => {
    return session.request('tools/call', {
      name,
      arguments: args && typeof args === 'object' && !Array.isArray(args) ? args : {},
    })
  })
}

export function createHttpSession(server, fetchImpl, signal) {
  let id = 0
  let sessionId = ''
  let version
  const headers = () => ({
    ...server.headers,
    ...(version && { 'mcp-protocol-version': version }),
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(server.accessToken ? { authorization: 'Bearer ' + server.accessToken } : {}),
    ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
  })
  return {
    async request(method, params) {
      const requestId = ++id
      const response = await fetchImpl(server.url, {
        method: 'POST', redirect: 'error',
        headers: headers(),
        body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
        ...(signal ? { signal } : {}),
      })
      sessionId = response.headers.get('mcp-session-id') || sessionId
      const payload = await readRpc(response, requestId)
      if (method === 'initialize') version = payload.result?.protocolVersion
      if (payload.error) throw new Error(payload.error.message || 'MCP 调用失败')
      return payload.result
    },
    async notify(method, params) {
      const response = await fetchImpl(server.url, {
        method: 'POST', redirect: 'error',
        headers: headers(),
        body: JSON.stringify({ jsonrpc: '2.0', method, params }),
        ...(signal ? { signal } : {}),
      })
      await response.body?.cancel?.()
      if (!response.ok) throw new Error('MCP 接口 ' + response.status)
    },
    async close() {},
  }
}

async function readRpc(response, id) {
  if (!response.ok) throw new Error('MCP 接口 ' + response.status)
  const type = response.headers.get('content-type') || ''
  if (type.includes('text/event-stream') && response.body?.getReader) {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let pending = ''
    try {
      for (;;) {
        const part = await reader.read()
        pending += decoder.decode(part.value, { stream: !part.done })
        const events = pending.split(/\r?\n\r?\n/)
        pending = part.done ? '' : events.pop()
        for (const event of events) {
          const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')
          if (!data.trim()) continue
          const message = JSON.parse(data)
          if (message.id === id && !message.method) return message
        }
        if (part.done) throw new Error('MCP 没有返回结果')
      }
    } finally { await reader.cancel().catch(() => {}) }
  }
  const text = await response.text()
  if (type.includes('text/event-stream')) {
    const data = text.split('\n').map(line => line.endsWith('\r') ? line.slice(0, -1) : line).find(line => line.startsWith('data:'))
    if (!data) throw new Error('MCP 没有返回结果')
    return JSON.parse(data.slice(5).trim())
  }
  return JSON.parse(text)
}

function createStdioSession(server, spawnImpl, signal) {
  const child = spawnImpl(server.command, server.args || [], {
    stdio: ['pipe', 'pipe', 'ignore'], ...(server.env && { env: { ...process.env, ...server.env } }),
  })
  child.stdout.setEncoding?.('utf8')
  let buffer = ''
  const waiting = new Map()
  let next = 0
  let closed = false
  const failAll = error => {
    for (const pending of waiting.values()) pending.reject(error)
    waiting.clear()
  }
  const onAbort = () => {
    closed = true
    failAll(Object.assign(new Error('MCP 调用已取消'), { name: 'AbortError' }))
    try { child.kill() } catch { /* ignore */ }
  }
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  child.stdout.on('data', chunk => {
    buffer += chunk.toString('utf8')
    let index = buffer.indexOf('\n')
    while (index !== -1) {
      let line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line) {
        let message = null
        try { message = JSON.parse(line) } catch { message = null }
        const pending = message && waiting.get(message.id)
        if (pending) {
          waiting.delete(message.id)
          if (message.error) pending.reject(new Error(message.error.message || 'MCP 调用失败'))
          else pending.resolve(message.result)
        }
      }
      index = buffer.indexOf('\n')
    }
  })
  child.stdin.on?.('error', failAll)
  child.once('error', failAll)
  child.once('exit', code => {
    if (!closed && waiting.size) failAll(new Error(`MCP 进程已退出（${code ?? 'signal'}）`))
  })
  return {
    request(method, params) {
      if (signal?.aborted || closed) {
        return Promise.reject(Object.assign(new Error('MCP 调用已取消'), { name: 'AbortError' }))
      }
      const id = ++next
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        child.stdin.write(payload)
      })
    },
    async notify(method, params) {
      if (signal?.aborted || closed) return
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
    },
    async close() {
      closed = true
      if (signal) signal.removeEventListener('abort', onAbort)
      try { child.kill() } catch { /* ignore */ }
    },
  }
}
