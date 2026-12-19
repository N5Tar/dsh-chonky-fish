/**
 * OpenAI 兼容接口的工具调用循环（流式）。
 *
 * 一轮：带 tools 发请求 → 流式拼正文和 tool_calls → 有工具就执行并把结果追加回去，
 * 再请求下一步；没有工具调用时结束。返回本轮新增的 assistant / tool 消息，
 * 由调用方决定怎么落盘。宿主无关：不碰会话、页面、DSH。
 */
import { fetchWithRetry, formatFetchError, formatHttpError, isRetryableNetworkError, readSseRecords } from './openai-stream.js'

function cleanToolCalls(map) {
  return [...map.values()]
    .filter(call => call.function.name)
    .map((call, index) => ({
      id: call.id || `call_${Date.now().toString(36)}_${index}`,
      type: 'function',
      function: { name: call.function.name, arguments: call.function.arguments || '{}' },
    }))
}

/**
 * 发一次流式请求，返回 { content, toolCalls, finishReason }。
 * 若在收到任何内容/工具调用前发生瞬断（如 UND_ERR_SOCKET: other side closed），自动换新连接重试。
 */
export async function streamCompletion({ baseUrl, apiKey, model, messages, tools, fetchImpl = fetch, signal, onDelta, onToolCallStart, retries = 2, retryDelayMs = 300 }) {
  const root = String(baseUrl || '').replace(/\/$/, '')
  const body = { model, messages, stream: true }
  if (Array.isArray(tools) && tools.length) body.tools = tools
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}),
  }
  const init = { method: 'POST', headers, body: JSON.stringify(body) }
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchWithRetry(root + '/chat/completions', attempt > 0 ? { ...init, headers: { ...headers, connection: 'close' } } : init, {
      fetchImpl,
      signal,
      retries: Math.max(0, retries - attempt),
      retryDelayMs,
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      const error = new Error(formatHttpError(response.status, detail))
      error.status = response.status
      error.detail = detail
      throw error
    }
    let content = ''
    let finishReason = ''
    let notifiedToolStart = false
    const calls = new Map()
    try {
      for await (const record of readSseRecords(response.body)) {
        const choice = record?.choices?.[0]
        if (!choice) continue
        const delta = choice.delta || {}
        if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
          if (!notifiedToolStart) {
            notifiedToolStart = true
            try { onToolCallStart?.() } catch { /* listener must not break the stream */ }
          }
          for (const part of delta.tool_calls) {
            const key = Number.isInteger(part.index) ? part.index : calls.size
            const current = calls.get(key) || { id: '', type: 'function', function: { name: '', arguments: '' } }
            if (part.id) current.id = part.id
            if (part.function?.name) current.function.name += part.function.name
            if (typeof part.function?.arguments === 'string') current.function.arguments += part.function.arguments
            calls.set(key, current)
          }
        }
        if (typeof delta.content === 'string' && delta.content) {
          content += delta.content
          if (!notifiedToolStart) {
            try { onDelta?.(delta.content, content) } catch { /* listener must not break the stream */ }
          }
        }
        if (choice.finish_reason) finishReason = choice.finish_reason
      }
      return { content, toolCalls: cleanToolCalls(calls), finishReason }
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) throw error
      if (!content && calls.size === 0 && attempt < retries && isRetryableNetworkError(error)) {
        await new Promise(resolve => setTimeout(resolve, retryDelayMs))
        continue
      }
      const wrapped = new Error(formatFetchError(error))
      wrapped.cause = error?.cause || error
      throw wrapped
    }
  }
}

function toolsUnsupported(error) {
  if (!error || (error.status !== 400 && error.status !== 422)) return false
  return /tool|function/i.test(String(error.detail || error.message || ''))
}

/**
 * @param {{
 *   baseUrl: string, apiKey?: string, model: string,
 *   messages: Array<object>,
 *   tools?: Array<object>,                       // OpenAI 格式 [{ type:'function', function:{...} }]
 *   executeTool?: (call: { id: string, name: string, arguments: string }) => Promise<string>,
 *   maxSteps?: number,
 *   onDelta?: (chunk: string, full: string) => void,
 *   onToolCall?: (call: object) => void,
 *   onToolResult?: (call: object, text: string) => void,
 *   refreshTools?: () => object[],            // 工具管理操作可能改变下一步可用的工具
 *   onMessage?: (message: object) => void,       // 每追加一条 assistant / tool 消息就回调
 *   fetchImpl?: typeof fetch, signal?: AbortSignal,
 * }} options
 * @returns {Promise<{ text: string, appended: Array<object>, steps: number }>}
 */
export async function runToolLoop({
  baseUrl, apiKey, model, messages, tools = [], refreshTools, executeTool, maxSteps = 8,
  onDelta, onToolCallStart, onToolCall, onToolResult, onMessage, fetchImpl = fetch, signal,
}) {
  const history = [...messages]
  const appended = []
  let activeTools = Array.isArray(tools) ? tools : []
  let useTools = true
  let text = ''
  let steps = 0
  const push = message => {
    history.push(message)
    appended.push(message)
    try { onMessage?.(message) } catch { /* listener must not break the loop */ }
  }
  while (steps < Math.max(1, maxSteps)) {
    steps += 1
    let result
    try {
      result = await streamCompletion({ baseUrl, apiKey, model, messages: history, tools: activeTools, fetchImpl, signal, onDelta, onToolCallStart })
    } catch (error) {
      if (activeTools.length && toolsUnsupported(error)) {
        useTools = false
        activeTools = []
        steps -= 1
        continue
      }
      throw error
    }
    const calls = executeTool ? result.toolCalls : []
    const assistant = { role: 'assistant', content: result.content || (calls.length ? null : '') }
    if (calls.length) assistant.tool_calls = calls
    push(assistant)
    if (!calls.length) {
      text = result.content || ''
      return { text, appended, steps }
    }
    if (result.content) text = result.content
    for (const call of calls) {
      if (signal?.aborted) break
      const plain = { id: call.id, name: call.function.name, arguments: call.function.arguments }
      try { onToolCall?.(plain) } catch { /* ignore */ }
      let output
      try {
        output = await executeTool(plain)
      } catch (error) {
        output = `工具执行失败：${String(error?.message || error)}`
      }
      const content = typeof output === 'string' ? output : JSON.stringify(output ?? '')
      try { onToolResult?.(plain, content) } catch { /* ignore */ }
      push({ role: 'tool', tool_call_id: call.id, content })
    }
    if (signal?.aborted) break
    if (useTools && refreshTools) activeTools = refreshTools()
  }
  // 步数用完：再要一次不带工具的总结，避免以工具调用结尾。
  const final = await streamCompletion({ baseUrl, apiKey, model, messages: history, tools: [], fetchImpl, signal, onDelta })
  push({ role: 'assistant', content: final.content || '' })
  return { text: final.content || text, appended, steps: steps + 1 }
}
