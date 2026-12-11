/**
 * OpenAI 兼容接口客户端：流式 Chat Completions + 远程模型目录 (/models)。
 * baseUrl 指向厂商的 API 根，例如 https://api.openai.com/v1 或 https://api.deepseek.com。
 */

function extractErrorMessage(detail) {
  const raw = String(detail || '').trim()
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw)
    const msg = parsed?.error?.message || parsed?.message
    if (typeof msg === 'string' && msg.trim()) return msg.trim().slice(0, 220)
  } catch { /* non-JSON body */ }
  return raw.slice(0, 220)
}

export function formatHttpError(status, detail) {
  const msg = extractErrorMessage(detail)
  if (status === 401) {
    return '鉴权失败 (401)：API Key 无效，或与当前 API 根地址不匹配' + (msg ? '（' + msg + '）' : '')
  }
  if (status === 404) {
    return '接口或模型不存在 (404)：请检查 API 根地址和所选模型名称' + (msg ? '（' + msg + '）' : '')
  }
  return '模型接口 ' + status + (msg ? '：' + msg : '')
}

export function formatFetchError(error) {
  const base = String(error?.message || error || 'fetch failed')
  const cause = error?.cause
  if (!cause) return base
  const parts = [cause.code, cause.message].filter(Boolean)
  return parts.length ? `${base} (${parts.join(': ')})` : base
}

export function isRetryableNetworkError(error) {
  if (!error || error.name === 'AbortError') return false
  const codes = [error.code, error.cause?.code]
  if (codes.some(code => ['UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code))) {
    return true
  }
  const text = `${error.message || ''} ${error.cause?.message || ''}`
  return /other side closed|socket hang up|ECONNRESET|ETIMEDOUT|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT/i.test(text)
}

function waitMs(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason || new DOMException('Aborted', 'AbortError')); return }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(timer); reject(signal.reason || new DOMException('Aborted', 'AbortError')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 仅在未收到响应头前对瞬断/连接超时做有限重试，重试时附带 connection: close 避免复用失效连接。 */
export async function fetchWithRetry(url, init = {}, { fetchImpl = fetch, signal, retries = 2, retryDelayMs = 300 } = {}) {
  let attempt = 0
  while (true) {
    try {
      const headers = attempt > 0 ? { ...(init.headers || {}), connection: 'close' } : init.headers
      return await fetchImpl(url, { ...init, headers, signal })
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) throw error
      if (attempt < retries && isRetryableNetworkError(error)) {
        attempt += 1
        await waitMs(retryDelayMs * attempt, signal)
        continue
      }
      const wrapped = new Error(formatFetchError(error))
      wrapped.cause = error?.cause || error
      throw wrapped
    }
  }
}

export async function streamChat({ baseUrl, apiKey, model, messages, fetchImpl = fetch, signal }) {
  const root = String(baseUrl || '').replace(/\/$/, '')
  const response = await fetchWithRetry(root + '/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}),
    },
    body: JSON.stringify({ model, messages, stream: true }),
  }, { fetchImpl, signal })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(formatHttpError(response.status, detail))
  }
  let text = ''
  for await (const delta of readDeltas(response.body)) text += delta
  return text
}

export async function listRemoteModels({ baseUrl, apiKey, fetchImpl = fetch, signal }) {
  const root = String(baseUrl || '').replace(/\/$/, '')
  if (!root) throw new Error('请先填写 API 根地址')
  const headers = {
    accept: 'application/json',
    ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}),
  }
  let response = await fetchWithRetry(root + '/models', { method: 'GET', headers }, { fetchImpl, signal })
  if (response.status === 404 && !root.endsWith('/v1')) {
    response = await fetchWithRetry(root + '/v1/models', { method: 'GET', headers }, { fetchImpl, signal })
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(formatHttpError(response.status, detail))
  }
  const body = await response.json()
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
  const ids = []
  const seen = new Set()
  for (const row of rows) {
    const id = typeof row === 'string' ? row.trim() : typeof row?.id === 'string' ? row.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  ids.sort()
  return ids
}

/** 逐条产出 SSE `data:` 里的 JSON 记录；跳过 [DONE] 和坏行。 */
export async function* readSseRecords(body) {
  const decoder = new TextDecoder()
  let buffer = ''
  const reader = body.getReader()
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index = buffer.indexOf('\n')
    while (index !== -1) {
      let line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      const record = recordFromLine(line)
      if (record) yield record
      index = buffer.indexOf('\n')
    }
  }
  buffer += decoder.decode()
  if (buffer.trim()) {
    const record = recordFromLine(buffer.replace(/\r$/, ''))
    if (record) yield record
  }
}

export async function* readDeltas(body) {
  for await (const record of readSseRecords(body)) {
    const content = record.choices?.[0]?.delta?.content
    if (typeof content === 'string' && content) yield content
  }
}

function recordFromLine(line) {
  if (!line.startsWith('data:')) return null
  const data = line.slice(5).trim()
  if (!data || data === '[DONE]') return null
  try {
    return JSON.parse(data)
  } catch {
    return null
  }
}
