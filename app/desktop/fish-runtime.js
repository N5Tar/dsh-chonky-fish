/**
 * 桌面版鱼鱼的运行时：一条持久会话 + 工具登记 + 路由登记 + 投递。
 *
 * DSH 里这些由 Harness 提供（Agent、会话日志、ctx.tools、ctx.webServer）。
 * 桌面没有 Harness，这里给出同形的最小实现，让 core 模块和 DSH 适配器里
 * 宿主无关的部分可以原样装上来：
 *
 *   runtime.tools.register(def, { when })   与 ctx.tools.register 同形
 *   runtime.routes.register({ kind, path, handler })  与 ctx.webServer.register 同形
 *   runtime.shim()                          给 installXxx(ctx, …) 用的 ctx
 *   runtime.send(text)                      主人发言，跑一轮（带工具）
 *   runtime.deliver(sessionId, text, opts)  旁白投递（日程 / 主动搭话 / ABS），对主人不可见
 *   runtime.subscribe(fn)                   会话变化（页面 SSE 用）
 *   runtime.on(event, fn)                   'turn/start' 'turn/end' 'tool/call' 'tool/result'
 *                                           'message' 'owner/message' 'reset'
 *
 * 会话落盘在桌面自己的目录（见 spec DESKTOP），刷新页面、重启桌宠都不会变成新对话。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DESKTOP } from '../../core/contracts/spec.js'
import { runToolLoop } from '../shared/models/agent-loop.js'

const VERSION = 1

function timeLabel(iso) {
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  } catch {
    return ''
  }
}

function hasToolCalls(entry) {
  return Array.isArray(entry?.tool_calls) && entry.tool_calls.length > 0
}

/**
 * 清理模型异常泄漏的内部工具调用标记（如 DeepSeek 偶发把嵌套的
 * `<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke ...><｜｜DSML｜｜ parameter ...>...</｜｜DSML｜｜ calls>`
 * 吐进 content 正文的情况）。流式阶段同时隐藏末尾尚未闭合的 DSML 前缀。
 */
export function sanitizeAssistantText(text, { streaming = false } = {}) {
  let out = String(text || '')
  if (!out) return ''
  const before = out
  // 1. 先按容器标签名剥离嵌套 DSML 块（兼容半角 `|` 与全角 `｜`）
  out = out.replace(/<[|｜]{1,3}\s*DSML\s*[|｜]{1,3}\s*(function_calls|calls|invoke)\b[\s\S]*?(?:<\/[|｜]{1,3}\s*DSML\s*[|｜]{1,3}\s*\1\s*>|$)/gi, '')
  // 2. 再剥离其余独立/未闭合 DSML 块与孤立闭合标签
  out = out.replace(/<[|｜]{1,3}\s*DSML\s*[|｜]{1,3}[^>]*>[\s\S]*?(?:<\/[|｜]{1,3}\s*DSML\s*[|｜]{1,3}[^>]*>|$)/gi, '')
  out = out.replace(/<\/[|｜]{1,3}\s*DSML\s*[|｜]{1,3}[^>]*>/gi, '')
  if (streaming) {
    // 防止流式刚开始吐 `<｜` / `<｜｜DSML` 时在气泡里闪出半截标签
    out = out.replace(/<[|｜]{1,3}(?:\s*D(?:S(?:M(?:L(?:\s*[|｜]*)?)?)?)?)?$/i, '')
    // 流式阶段保留正常正文末尾空白避免抖动；仅在剥离了 DSML 时清理残留尾空白
    return out !== before ? out.trim() : out.trimStart()
  }
  return out.trim()
}

export function visibleAssistantText(entry) {
  if (!entry || entry.role !== 'assistant' || !entry.visible || entry.error || hasToolCalls(entry)) return ''
  return sanitizeAssistantText(textOf(entry.content))
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.filter(part => part && part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('')
  }
  return ''
}

function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(value) + '\n')
  renameSync(temporary, file)
}

function freshSession() {
  return { version: VERSION, sessionId: DESKTOP.sessionId, epoch: randomUUID(), createdAt: new Date().toISOString(), entries: [] }
}

function readSession(file) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw && raw.version === VERSION && Array.isArray(raw.entries)) {
      return { ...freshSession(), ...raw, entries: raw.entries.filter(entry => entry && typeof entry.role === 'string') }
    }
  } catch { /* missing or broken: start fresh */ }
  return freshSession()
}

function renderToolValue(def, args, value, limit) {
  let text = ''
  try {
    const parts = def?.output?.render?.(args, value)
    if (Array.isArray(parts)) text = parts.map(part => (part && typeof part.text === 'string' ? part.text : '')).join('\n')
    else if (typeof parts === 'string') text = parts
  } catch { text = '' }
  if (!text) {
    if (typeof value === 'string') text = value
    else {
      try { text = JSON.stringify(value) } catch { text = String(value) }
    }
  }
  if (text.length > limit) text = text.slice(0, limit) + `\n…（已截断，共 ${text.length} 字）`
  return text
}

/** 从尾部截取上下文，起点落在 user 消息上，避免孤立的 tool 消息。 */
export function contextWindow(entries, limit) {
  let start = Math.max(0, entries.length - limit)
  while (start > 0 && start < entries.length && entries[start].role !== 'user') start -= 1
  while (start < entries.length && entries[start].role === 'tool') start += 1
  return entries.slice(start)
}

/** 打断或崩溃可能留下没有结果的 tool_calls：补上占位结果，丢掉对不上的 tool 消息。 */
export function repairToolPairs(messages) {
  const out = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.role === 'tool') continue
    out.push(message)
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls) || !message.tool_calls.length) continue
    const results = new Map()
    let cursor = index + 1
    while (cursor < messages.length && messages[cursor].role === 'tool') {
      results.set(messages[cursor].tool_call_id, messages[cursor])
      cursor += 1
    }
    for (const call of message.tool_calls) {
      out.push(results.get(call.id) || { role: 'tool', tool_call_id: call.id, content: '（这次工具调用被打断了，没有结果）' })
    }
    index = cursor - 1
  }
  return out
}

function toModelMessage(entry) {
  const message = { role: entry.role, content: entry.content ?? '' }
  if (entry.role === 'assistant' && Array.isArray(entry.tool_calls) && entry.tool_calls.length) {
    message.tool_calls = entry.tool_calls
    if (!message.content) message.content = null
  }
  if (entry.role === 'tool') message.tool_call_id = entry.tool_call_id
  if (entry.role === 'user' && entry.source) {
    // 旁白不是主人说的话：明确标出来，人格里也写了不能伪造主人口吻。
    message.content = `【系统旁白·${entry.source.kind || 'internal'}｜不是主人说的话】\n${textOf(entry.content)}`
  }
  return message
}

/**
 * 桌面宿主只听 127.0.0.1。给需要 ctx.connection 的 DSH 适配器（导入导出）一个同形检查：
 * Host 必须是回环地址；带 Origin 时也必须是回环来源，挡住别的网页跨站调用。
 */
export function loopbackRejection(request) {
  const loopback = value => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(value || ''))
  const host = request?.headers?.host
  if (host && !loopback(host)) return 403
  const origin = request?.headers?.origin
  if (origin && origin !== 'null') {
    try {
      if (!loopback(new URL(origin).host)) return 403
    } catch {
      return 403
    }
  }
  return undefined
}

async function drainDisposers(disposers, logger) {
  while (disposers.length) {
    const dispose = disposers.pop()
    try { await dispose() } catch (error) {
      try { logger?.warn?.('[desktop/runtime] 资源释放失败', error) } catch { /* release other owners */ }
    }
  }
}

/** 通用登记不创建会话、读写文件或启动模型。宿主持有的登记可跨聊天插件重启继续服务。 */
export function createDesktopRegistry({ logger, notice = '', readOnly = false } = {}) {
  const eventListeners = new Map()
  const toolDefs = new Map()
  const routeTable = []
  const services = new Map()
  const disposers = []
  let currentSession = null
  let closing = null

  function assertOpen() {
    if (closing) throw new Error('DESKTOP_REGISTRY_CLOSED')
  }

  function warn(...args) {
    try { logger?.warn?.(...args) } catch { /* best effort */ }
  }

  function emit(event, ...args) {
    for (const listener of eventListeners.get(event) || []) {
      try { listener(...args) } catch (error) { warn('[desktop/runtime] listener failed', event, error) }
    }
  }

  /* ------------------------------------------------------------ tools */

  const tools = {
    register(def, options = {}) {
      assertOpen()
      if (!def || typeof def.name !== 'string' || !def.name.trim() || typeof def.execute !== 'function') {
        throw new TypeError('tool needs name and execute')
      }
      if (toolDefs.has(def.name)) throw new Error('DUPLICATE_TOOL: ' + def.name)
      const record = { def, when: typeof options.when === 'function' ? options.when : null }
      toolDefs.set(def.name, record)
      return () => {
        if (toolDefs.get(def.name) === record) toolDefs.delete(def.name)
      }
    },
    available() {
      return [...toolDefs.values()].filter(record => {
        try { return !record.when || record.when() } catch { return false }
      }).map(record => record.def)
    },
    definitions() {
      return tools.available().map(def => ({
        type: 'function',
        function: {
          name: def.name,
          description: String(def.description || '').slice(0, 4000),
          parameters: def.parameters && typeof def.parameters === 'object' ? def.parameters : { type: 'object', properties: {} },
        },
      }))
    },
    has(name) {
      return toolDefs.has(name)
    },
    async execute(name, rawArguments, exec = {}) {
      assertOpen()
      const record = toolDefs.get(name)
      if (!record) return `没有这个工具：${name}`
      try {
        if (record.when && !record.when()) return `工具 ${name} 当前不可用`
      } catch { return `工具 ${name} 当前不可用` }
      let args = {}
      if (typeof rawArguments === 'string' && rawArguments.trim()) {
        try { args = JSON.parse(rawArguments) } catch { return `工具参数不是合法 JSON：${rawArguments.slice(0, 200)}` }
      } else if (rawArguments && typeof rawArguments === 'object') args = rawArguments
      const value = await record.def.execute(args, { ...currentSession?.(), ...exec })
      return renderToolValue(record.def, args, value, DESKTOP.chat.maxToolResultChars)
    },
  }

  /* ----------------------------------------------------------- routes */

  const routes = {
    register({ kind = 'exact', path, handler }) {
      assertOpen()
      if (!['exact', 'prefix'].includes(kind) || typeof path !== 'string' || !path.startsWith('/') || typeof handler !== 'function') {
        throw new TypeError('route needs kind, path and handler')
      }
      if (routeTable.some(entry => entry.path === path
        || (entry.kind === 'prefix' && path.startsWith(entry.path))
        || (kind === 'prefix' && entry.path.startsWith(path)))) {
        throw new Error('OVERLAPPING_ROUTE: ' + path)
      }
      const record = { kind, path, handler }
      routeTable.push(record)
      return () => {
        const index = routeTable.indexOf(record)
        if (index >= 0) routeTable.splice(index, 1)
      }
    },
    match(pathname) {
      for (const record of routeTable) {
        if (record.kind === 'prefix' ? pathname.startsWith(record.path) : pathname === record.path) return record.handler
      }
      return null
    },
    list() {
      return routeTable.map(record => ({ kind: record.kind, path: record.path }))
    },
  }

  const registry = {
    tools,
    routes,
    emit,
    readOnly,
    notice,
    bindSession(read) {
      assertOpen()
      if (currentSession) throw new Error('DUPLICATE_DESKTOP_SESSION')
      currentSession = read
      return () => { if (currentSession === read) currentSession = null }
    },

    on(event, listener) {
      assertOpen()
      if (!eventListeners.has(event)) eventListeners.set(event, new Set())
      eventListeners.get(event).add(listener)
      return () => eventListeners.get(event)?.delete(listener)
    },

    provide(name, value) {
      assertOpen()
      if (services.has(name)) throw new Error('DUPLICATE_SERVICE: ' + name)
      const record = { value }
      services.set(name, record)
      return () => { if (services.get(name) === record) services.delete(name) }
    },

    /** 给 DSH 适配器 installXxx(ctx, …) 用的最小 ctx。 */
    shim({ on = registry.on, track = registry.track } = {}) {
      return {
        logger: { warn, info: () => {}, debug: () => {}, error: warn },
        tools,
        webServer: routes,
        on,
        off: (event, listener) => eventListeners.get(event)?.delete(listener),
        effect: (fn) => {
          assertOpen()
          try {
            const dispose = fn()
            if (typeof dispose === 'function') track(dispose)
          } catch (error) { warn('[desktop/runtime] effect failed', error) }
        },
        get: name => services.get(name)?.value,
        connection: { requestRejection: loopbackRejection },
      }
    },

    track(dispose) {
      assertOpen()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },

    close() {
      if (!closing) {
        closing = Promise.resolve().then(async () => {
          await drainDisposers(disposers, logger)
          routeTable.length = 0
          toolDefs.clear()
          services.clear()
          eventListeners.clear()
          currentSession = null
        })
      }
      return closing
    },
  }
  return registry
}

/**
 * @param {{
 *   sessionFile: string,
 *   registry?: ReturnType<typeof createDesktopRegistry>,
 *   getProvider: () => ({ baseUrl: string, apiKey?: string, model: string } | null),
 *   systemPrompt?: () => string,
 *   fallbackSend?: (text: string, options: {signal: AbortSignal}) => Promise<{ text: string }>, // 没配模型时（如 Pi）
 *   sendTurn?: (text: string, options: {signal: AbortSignal}) => Promise<{ text: string }>,     // 测试注入：整轮替换
 *   logger?: { warn?: Function },
 *   fetchImpl?: typeof fetch,
 *   notice?: string,
 *   readOnly?: boolean,
 * }} options
 */
export function createFishRuntime({
  sessionFile,
  getProvider,
  systemPrompt = () => '',
  desktopName = 'macOS',
  fallbackSend,
  sendTurn,
  logger,
  fetchImpl,
  registry: suppliedRegistry,
  notice = suppliedRegistry?.notice ?? '',
  readOnly: sessionReadOnly = false,
} = {}) {
  const readOnly = sessionReadOnly || suppliedRegistry?.readOnly === true
  const registry = suppliedRegistry || createDesktopRegistry({ logger, readOnly, notice })
  const { tools, routes, emit } = registry
  const limits = DESKTOP.chat
  let session = readSession(sessionFile)
  let running = false
  let streaming = ''
  let status = { phase: 'ready', error: null }
  let controller = null
  const queue = []
  const changeListeners = new Set()
  const disposers = []
  const detach = registry.bindSession(() => ({ sessionId: session.sessionId, epoch: session.epoch }))
  let closing = null
  let activeTurn = null

  function warn(...args) {
    try { logger?.warn?.(...args) } catch { /* best effort */ }
  }

  function changed() {
    for (const listener of changeListeners) {
      try { listener() } catch { /* page listener must not stop the runtime */ }
    }
  }

  function persist() {
    if (readOnly) return
    if (session.entries.length > limits.maxEntries) {
      session.entries = contextWindow(session.entries, limits.maxEntries)
    }
    try { writeJsonAtomic(sessionFile, session) }
    catch (error) { warn('[desktop/runtime] 会话写盘失败', error) }
  }

  function append(entry) {
    const full = { id: randomUUID(), at: new Date().toISOString(), ...entry }
    session.entries.push(full)
    persist()
    emit('message', full, session)
    changed()
    return full
  }

  /* ------------------------------------------------------------- turns */

  function modelMessages() {
    const system = [systemPrompt(), desktopNotes()].filter(Boolean).join('\n\n')
    return [
      ...(system ? [{ role: 'system', content: system }] : []),
      ...repairToolPairs(contextWindow(session.entries.filter(entry => !entry.error), limits.contextEntries).map(toModelMessage)),
    ]
  }

  function desktopNotes() {
    const now = new Date()
    const names = tools.available().map(def => def.name)
    return [
      '## 桌面宿主',
      `现在是 ${now.toLocaleString('zh-CN', { hour12: false })}（${Intl.DateTimeFormat().resolvedOptions().timeZone}）。`,
      `你运行在大肥鱼的 ${desktopName} 桌面版里，会话会一直保留。`,
      names.length ? `可用工具：${names.join('、')}。需要时直接调用，不要假装调用过。` : '当前没有可用工具。',
      '带【系统旁白】前缀的消息是日程、主动搭话或内部驱动给你的提示，不是主人说的话；要不要行动、怎么跟主人说由你自己决定。',
    ].join('\n')
  }

  async function runTurn(signal, source) {
    if (sendTurn) {
      const last = [...session.entries].reverse().find(entry => entry.role === 'user')
      const result = await sendTurn(textOf(last?.content), { signal })
      signal.throwIfAborted()
      append({ role: 'assistant', content: String(result?.text || ''), visible: true })
      return
    }
    const provider = getProvider?.()
    if (!provider) {
      if (!fallbackSend) throw new Error('尚未配置模型：请先在「模型厂商」配置 API Key 与模型。')
      const last = [...session.entries].reverse().find(entry => entry.role === 'user')
      const result = await fallbackSend(textOf(last?.content), { signal })
      signal.throwIfAborted()
      append({ role: 'assistant', content: String(result?.text || ''), visible: true })
      return
    }
    streaming = ''
    let stepHasToolCalls = false
    await runToolLoop({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      model: provider.model,
      messages: modelMessages(),
      tools: tools.definitions(), refreshTools: tools.definitions,
      executeTool: call => tools.execute(call.name, call.arguments, { callId: call.id, signal, source }),
      maxSteps: limits.maxToolSteps,
      fetchImpl,
      signal,
      onDelta: (_chunk, full) => {
        if (stepHasToolCalls) return
        const next = sanitizeAssistantText(full, { streaming: true })
        if (next === streaming) return
        streaming = next
        changed()
      },
      onToolCallStart: () => {
        stepHasToolCalls = true
        if (streaming) {
          streaming = ''
          changed()
        }
      },
      onToolCall: call => emit('tool/call', call, session),
      onToolResult: (call, text) => emit('tool/result', call, text, session),
      onMessage: message => {
        streaming = ''
        stepHasToolCalls = false
        const cleanText = message.role === 'assistant' ? sanitizeAssistantText(textOf(message.content)) : ''
        const visible = message.role === 'assistant' && !hasToolCalls(message) && Boolean(cleanText)
        append({ ...message, visible })
      },
    })
  }

  async function pump() {
    if (running) return
    const job = queue.shift()
    if (!job) return
    running = true
    controller = new AbortController()
    status = { phase: 'ready', error: null }
    emit('turn/start', { source: job.source || null, sessionId: session.sessionId }, session)
    changed()
    let error = null
    try {
      await runTurn(controller.signal, job.source)
    } catch (caught) {
      error = caught
      if (caught?.name !== 'AbortError') {
        const reason = String(caught?.message || caught)
        const cause = caught?.cause
        const detail = cause && !reason.includes(String(cause.code || cause.message || ''))
          ? `${reason} (${[cause.code, cause.message].filter(Boolean).join(': ')})`
          : reason
        status = { phase: 'ready', error: { message: detail } }
        append({ role: 'assistant', content: `（没连上大脑：${detail}）`, visible: true, error: true })
      }
    } finally {
      running = false
      streaming = ''
      controller = null
      emit('turn/end', { source: job.source || null, error, sessionId: session.sessionId }, session)
      changed()
      job.resolve({ ok: !error, error: error ? String(error.message || error) : undefined })
      if (queue.length) await pump()
    }
  }

  function rejectQueued(error) {
    for (const job of queue.splice(0)) job.resolve({ ok: false, error })
  }

  function enqueue(source) {
    return new Promise(resolve => {
      queue.push({ source, resolve })
      if (!running) activeTurn = pump()
    })
  }

  /* -------------------------------------------------------------- api */

  const runtime = {
    get sessionId() { return session.sessionId },
    get epoch() { return session.epoch },
    notice,
    readOnly,
    tools,
    routes,

    /** 主人发言。返回整轮完成后的结果。 */
    async send(text) {
      if (closing) return { ok: false, error: 'closed' }
      if (readOnly) return { ok: false, error: 'read-only' }
      const value = String(text || '').trim()
      if (!value) return { ok: false, error: 'empty-text' }
      append({ role: 'user', content: value, visible: true })
      emit('owner/message', { text: value, sessionId: session.sessionId }, session)
      return enqueue(null)
    },

    /**
     * 旁白投递：与 DSH createDeliverer.deliver 同一契约。
     * 正在跑一轮时返回 agent-busy，由调用方（日程 / ABS / 主动消息）按自己的规则重试。
     */
    async deliver(sessionId, text, options = {}) {
      if (closing) return { ok: false, error: 'closed' }
      if (readOnly) return { ok: false, error: 'read-only' }
      if (typeof sessionId !== 'string' || !sessionId.trim()) return { ok: false, error: 'missing-session-id' }
      if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'empty-text' }
      if (sessionId !== session.sessionId) return { ok: false, error: 'no-agent' }
      if (running || queue.length) return { ok: false, error: 'agent-busy' }
      const source = options && typeof options.source === 'object' && options.source ? { ...options.source } : { kind: 'internal' }
      const entry = append({ role: 'user', content: text, visible: false, source })
      const done = enqueue(source)
      if (options.wait) await done
      return { ok: true, messageId: entry.id, sessionId: session.sessionId, done }
    },

    stop() {
      try { controller?.abort() } catch { /* already done */ }
    },

    reset() {
      if (closing) return { ok: false, error: 'closed' }
      if (readOnly) return { ok: false, error: 'read-only' }
      runtime.stop()
      rejectQueued('reset')
      if (session.entries.length) {
        const archive = join(dirname(sessionFile), DESKTOP.files.archive, `${session.createdAt.replace(/[:.]/g, '-')}-${session.epoch.slice(0, 8)}.json`)
        try { writeJsonAtomic(archive, session) } catch (error) { warn('[desktop/runtime] 归档失败', error) }
      }
      session = freshSession()
      persist()
      emit('reset', session)
      changed()
    },

    isRunning() {
      return running
    },

    getStatus() {
      return { phase: status.phase, error: status.error }
    },

    /** 页面看到的消息：主人发言与鱼鱼的最终可见回复（排除中间 tool_calls 步骤与泄漏标记）；跑的时候带一条流式草稿。 */
    getMessages() {
      const list = []
      for (const entry of session.entries) {
        if (!entry.visible) continue
        if (entry.role === 'user') {
          list.push({ id: entry.id, role: 'user', text: textOf(entry.content), time: timeLabel(entry.at), at: entry.at })
        } else if (entry.role === 'assistant') {
          const clean = entry.error ? textOf(entry.content).trim() : visibleAssistantText(entry)
          if (!clean) continue
          list.push({ id: entry.id, role: 'fish', text: clean, time: timeLabel(entry.at), at: entry.at })
        }
      }
      if (running && streaming) list.push({ id: 'streaming', role: 'fish', text: streaming, time: timeLabel(new Date().toISOString()), streaming: true })
      return list
    },

    /** 完整日志（含旁白、工具），给事件引擎 / 记忆用。 */
    getEntries() {
      return session.entries.slice()
    },

    snapshot() {
      return {
        ok: true,
        sessionId: session.sessionId,
        epoch: session.epoch,
        running,
        status: runtime.getStatus(),
        messages: runtime.getMessages(),
        tools: tools.available().map(def => def.name),
      }
    },

    subscribe(listener) {
      if (closing) throw new Error('DESKTOP_CHAT_CLOSED')
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },

    on(event, listener) {
      if (closing) throw new Error('DESKTOP_CHAT_CLOSED')
      return runtime.track(registry.on(event, listener))
    },
    provide(name, value) {
      if (closing) throw new Error('DESKTOP_CHAT_CLOSED')
      return runtime.track(registry.provide(name, value))
    },
    shim() {
      return registry.shim({ on: runtime.on, track: runtime.track })
    },
    track(dispose) {
      if (closing) throw new Error('DESKTOP_CHAT_CLOSED')
      if (!suppliedRegistry) return registry.track(dispose)
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },

    close() {
      if (!closing) {
        closing = Promise.resolve().then(async () => {
          runtime.stop()
          rejectQueued('closed')
          await activeTurn
          await drainDisposers(disposers, logger)
          changeListeners.clear()
          detach()
          if (!suppliedRegistry) await registry.close()
        })
      }
      return closing
    },
  }

  if (!readOnly && !existsSync(sessionFile)) persist()
  return runtime
}
