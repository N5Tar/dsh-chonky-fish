/**
 * 悄悄话的 HTTP 接口。页面只认服务端这一份会话：
 *   GET  chat        快照（消息、是否在跑、可用工具）
 *   POST chatSend    主人发言，立即返回 accepted，结果经 chatStream 推送
 *   GET  chatStream  SSE：会话每次变化推一份快照
 *   POST chatReset   归档当前会话，开新对话
 *   POST chatStop    打断当前这一轮
 *   POST turn        同步一轮（兼容旧接口和测试）
 */
import { DESKTOP } from '../../core/contracts/spec.js'

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

function readJson(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { status: 413 }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch { reject(Object.assign(new Error('请求不是 JSON'), { status: 400 })) }
    })
    request.on('error', reject)
  })
}

export function registerChatRoutes(runtime, { onOwnerText } = {}) {
  const routes = DESKTOP.routes
  const limit = DESKTOP.chat.maxBodyBytes
  const stops = []
  const register = ({ handler, ...spec }) => runtime.routes.register({
    ...spec,
    handler(request, response) {
      if (runtime.readOnly && request.method === 'POST') {
        return sendJson(response, 409, { ok: false, error: 'CHAT_HOSTED_BY_DSH' })
      }
      return handler(request, response)
    },
  })

  stops.push(register({ kind: 'exact', path: routes.chat, handler: (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    sendJson(response, 200, runtime.snapshot())
  } }))

  stops.push(register({ kind: 'exact', path: routes.chatSend, handler: async (request, response) => {
    if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    const body = await readJson(request, limit)
    const text = String(body.text || '').trim()
    if (!text) { sendJson(response, 400, { ok: false, error: 'empty-text' }); return }
    onOwnerText?.(text)
    const done = runtime.send(text)
    void done.catch(() => {})
    sendJson(response, 202, { ok: true, accepted: true })
  } }))

  stops.push(register({ kind: 'exact', path: routes.chatStream, handler: (request, response) => {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    })
    let pending = null
    let lastRunning = null
    const write = () => {
      const snapshot = runtime.snapshot()
      lastRunning = snapshot.running
      try { response.write(`data: ${JSON.stringify(snapshot)}\n\n`) } catch { /* client gone */ }
    }
    const push = () => {
      // 开始 / 结束一轮立即推；流式草稿很密，合并到下一拍再推。
      if (runtime.isRunning() !== lastRunning) {
        if (pending) { clearTimeout(pending); pending = null }
        write()
        return
      }
      if (pending) return
      pending = setTimeout(() => {
        pending = null
        write()
      }, 60)
    }
    write()
    const unsubscribe = runtime.subscribe(push)
    const heartbeat = setInterval(() => {
      try { response.write(': ping\n\n') } catch { /* client gone */ }
    }, 25000)
    request.on('close', () => {
      unsubscribe()
      clearInterval(heartbeat)
      if (pending) clearTimeout(pending)
    })
  } }))

  stops.push(register({ kind: 'exact', path: routes.chatReset, handler: (request, response) => {
    if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    runtime.reset()
    sendJson(response, 200, runtime.snapshot())
  } }))

  stops.push(register({ kind: 'exact', path: routes.chatStop, handler: (request, response) => {
    if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    runtime.stop()
    sendJson(response, 200, { ok: true })
  } }))

  stops.push(register({ kind: 'exact', path: routes.turn, handler: async (request, response) => {
    if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    const body = await readJson(request, limit)
    const text = String(body.text || '').trim()
    if (!text) { sendJson(response, 400, { ok: false, error: 'empty-text' }); return }
    onOwnerText?.(text)
    const result = await runtime.send(text)
    const last = runtime.getMessages().filter(message => message.role === 'fish').at(-1)
    if (!result.ok) { sendJson(response, 200, { ok: false, error: result.error || last?.text || '对话失败' }); return }
    sendJson(response, 200, { ok: true, text: last?.text || '' })
  } }))

  return () => { for (const stop of stops.splice(0)) { try { stop() } catch { /* gone */ } } }
}
