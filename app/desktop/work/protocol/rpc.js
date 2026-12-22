import { DESKTOP } from '../../../../core/contracts/spec.js'

const limits = DESKTOP.work

// Keep provider error bodies out of the UI. Method names come from the adapter.
const setupActions = {
  initialize: '执行器握手',
  'thread/start': '新建会话',
  'session/new': '新建会话',
  'thread/resume': '恢复会话',
  'session/resume': '恢复会话',
  'session/load': '加载会话',
  'session/set_model': '设置模型',
  'session/set_config_option': '设置会话选项',
  authenticate: '执行器认证',
}

export class ProtocolError extends Error {}
class ConnectionError extends ProtocolError {}

function temporaryFailure(error) {
  const status = error?.data?.httpStatusCode ?? error?.data?.httpStatus ?? error?.code
  if ([408, 502, 503, 504].includes(status)) return true
  return (error?.code === -32603 || error?.code === -32000) &&
    /\b(?:EOF|ECONNRESET|ETIMEDOUT|EAI_AGAIN|connection reset by peer|i\/o timeout|temporarily unavailable)\b/i.test(error.message)
}

export const authError = '执行器认证失败，请检查网络和本机 CLI 登录状态后重试。'
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const isReference = value => typeof value === 'string' && value.length <= limits.maxRequestIdChars &&
  /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value)
// Codex advertises effort IDs per model. New CLI releases can add more.
export const isEffort = value => isReference(value) && /^[a-z][a-z0-9_-]*$/.test(value)

export const isToken = value => typeof value === 'string' && value.length <= limits.maxRequestIdChars &&
  /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+$/u.test(value)

async function* frames(stdout, acp) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let parts = [], size = 0
  for await (const chunk of stdout) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    let from = 0
    while (from < bytes.length) {
      const end = bytes.indexOf(10, from)
      const part = bytes.subarray(from, end === -1 ? bytes.length : end)
      size += part.length
      if (size > limits.maxFrameBytes) throw new ProtocolError('执行器返回的单条消息过大。')
      parts.push(part)
      if (end === -1) break
      from = end + 1
      const line = decoder.decode(Buffer.concat(parts, size))
      parts = []
      size = 0
      if (!line.trim()) continue
      const msg = JSON.parse(line)
      if (!isRecord(msg) || (acp && msg.jsonrpc !== '2.0') ||
          ('method' in msg && !isToken(msg.method)) ||
          (msg.id != null && !Number.isSafeInteger(msg.id) && !isToken(msg.id))) {
        throw new ProtocolError('执行器返回的协议消息无效。')
      }
      yield msg
    }
  }
}

// The decoder and request sequence belong to the process. One pending read
// bridges idle -> active so trailing frames never become the next reply.
export class SessionTransport {
  sequence = 0
  #idleRead
  background = new Set()
  #requests = new Map()

  // Provider notifications may arrive while parked, during the next
  // handshake, or interleaved with a different foreground turn.
  async read() {
    for (;;) {
      const frame = await this.input.next()
      const msg = frame.value
      if (frame.done) return frame
      if (!msg.method && this.#requests.has(msg.id)) {
        this.#requests.get(msg.id)(msg.result)
        continue
      }
      if (msg.id == null && [...this.background].some(group => group.receive?.(msg))) continue
      return frame
    }
  }

  request(method, params) {
    const id = ++this.sequence
    return new Promise(resolve => {
      const finish = result => {
        clearTimeout(timer)
        this.#requests.delete(id)
        resolve(result)
      }
      const timer = setTimeout(finish, limits.background.stopTimeoutMs).unref()
      this.#requests.set(id, finish)
      try { this.stdin.write(JSON.stringify({ id, method, params }) + '\n') }
      catch { finish() }
    })
  }

  disconnect() {
    for (const finish of this.#requests.values()) finish()
    for (const group of this.background) group.close(true)
  }

  constructor(child, provider) {
    this.stdin = child.stdin
    this.input = frames(child.stdout, provider !== 'codex')
  }

  async next(timeout, resume) {
    const pending = this.#idleRead ?? this.read()
    this.#idleRead = undefined
    if (!timeout) return pending
    // A native ACP wake has no second prompt response. On quiet completion,
    // hand the outstanding read to park() instead of dropping the next frame.
    let timer
    try {
      const idle = resume ?? new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout) })
      const frame = await Promise.race([pending, idle])
      if (!frame) this.#idleRead = pending
      return frame
    } finally { clearTimeout(timer) }
  }

  park(retire) {
    const pending = this.#idleRead ??= this.read()
    const disconnect = () => {
      this.disconnected = true
      retire()
    }
    pending.then(({ done, value }) => {
      if (this.#idleRead !== pending) return
      this.#idleRead = undefined
      const closed = value?.method === 'thread/closed' || value?.method === 'session/closed'
      const id = value?.params?.threadId ?? value?.params?.sessionId
      if (done || (value.method && value.id != null) || value.method === 'account/updated' ||
          (closed && (!id || id === this.session.sessionId))) {
        disconnect()
      } else this.park(retire)
    }, disconnect)
  }
}

// Approval state, pending calls, interrupts and abort signals last only one turn.
// Reading frames in order keeps a result and its following updates in the same
// chunk from overtaking one another. File and approval requests run concurrently.
export class Connection {
  #pending = new Map()
  #resume
  #seen = new Set()
  #timer
  #abort = new AbortController()
  #lost = Promise.withResolvers()
  #closed = false
  submitted = false
  identity = {}
  createdSession = null

  constructor(options) {
    this.options = options
    this.signal = this.#abort.signal
    this.acp = options.provider !== 'codex'
    this.transport = options.transport ?? new SessionTransport(options.child, options.provider)
  }

  #fail = () => this.#lost.reject(new ConnectionError('执行器连接中断。'))

  assertIdle() {
    if (this.#pending.size) throw new ProtocolError('执行器结束时仍有请求未处理。')
  }

  #cancel = () => {
    this.#abort.abort()
    if (!this.submitted) {
      this.#lost.resolve({ status: 'cancelled' })
      return
    }
    this.deadline(limits.cliStopTimeoutMs, '执行器未能确认停止。')
    try {
      for (const [id, cancel] of this.#pending) this.#respond(id, cancel)
      if (this.interrupt?.() === true) this.#lost.resolve({ status: 'cancelled' })
    } catch { this.#fail() }
  }

  deadline(ms, message) {
    clearTimeout(this.#timer)
    if (ms) this.#timer = setTimeout(() => this.#lost.reject(new ConnectionError(message)), ms)
  }

  setupDeadline(message) {
    const remaining = this.options.setupUntil == null ? limits.cliStartTimeoutMs : this.options.setupUntil - performance.now()
    if (remaining <= 0) throw new ProtocolError(message)
    this.deadline(remaining, message)
  }

  async run(driver) {
    const { child, signal } = this.options
    if (signal?.aborted) return { status: 'cancelled' }
    child.on('error', this.#fail)
    child.stdin.on('error', this.#fail)
    child.stderr?.resume()
    signal?.addEventListener('abort', this.#cancel, { once: true })
    try {
      this.setupDeadline('执行器启动或握手超时。')
      const outcome = await Promise.race([driver(this), this.#lost.promise])
      this.assertIdle()
      return { ...this.identity, ...outcome }
    } catch (error) {
      if (signal?.aborted) return { ...this.identity, status: 'cancelled' }
      const message = error instanceof ProtocolError ? error.message : '工作执行器通信失败。'
      // Once start() writes a prompt the CLI may already have acted on it.
      const retrySetup = !this.submitted && !this.identity.sessionId && error instanceof ConnectionError &&
        (!this.createdSession || this.createdSession.resumable)
      return { ...this.identity, status: this.submitted ? 'unknown' : 'failed', error: message,
        ...(retrySetup && { retrySetup: true, ...(this.createdSession && { resumeSetup: this.createdSession.id }) }) }
    } finally {
      this.#closed = true
      this.#abort.abort()
      this.#pending.clear()
      clearTimeout(this.#timer)
      signal?.removeEventListener('abort', this.#cancel)
      child.removeListener('error', this.#fail)
      child.stdin.removeListener('error', this.#fail)
      if (!this.options.transport) {
        child.stdout.destroy()
        this.transport.input.return().catch(() => {})
      }
    }
  }

  emit(event) {
    if (!this.#closed) this.options.onEvent(event)
    else if (this.options.background?.accepts(event)) this.options.onEvent(event)
  }

  session(sessionId, model) {
    if (!isReference(sessionId) || (this.options.sessionId && this.options.sessionId !== sessionId)) {
      throw new ProtocolError('执行器返回的会话与当前线程不匹配。')
    }
    this.identity = { sessionId, ...(isToken(model) && { model }) }
    this.emit({ type: 'session', ...this.identity })
  }

  #write(message) {
    if (this.#closed) throw new ProtocolError('执行器连接已关闭。')
    const line = JSON.stringify(this.acp ? { jsonrpc: '2.0', ...message } : message)
    if (Buffer.byteLength(line) > limits.maxFrameBytes) throw new ProtocolError('单条执行器请求过大。')
    this.options.child.stdin.write(line + '\n', error => { if (error) this.#fail() })
  }

  notify(method, params) {
    this.#write({ method, params })
  }

  send(method, params) {
    const id = ++this.transport.sequence
    this.#write({ id, method, params })
    return id
  }

  get waitingForInput() { return this.#pending.size > 0 }

  async next(timeout) {
    // Suspend post-settle idle detection only. Keep reading updates, EOF
    // and cancellation while the owner is away, then restart the full timer.
    const paused = timeout && this.waitingForInput
    if (paused) this.#resume = Promise.withResolvers()
    const frame = await this.transport.next(timeout, this.#resume?.promise)
    this.#resume = undefined
    if (!frame && paused) {
      this.signal.throwIfAborted()
      return this.next(timeout)
    }
    if (!frame) return null
    const { done, value } = frame
    if (done || this.#closed) throw new ConnectionError('执行器未返回完整结果就已断开。')
    return value
  }

  // Never handle replayed server requests during initialization or session/load.
  async setup(method, params, retryMessage) {
    this.signal.throwIfAborted()
    this.setupDeadline((setupActions[method] || '执行器请求') + '超时（' + method + '）。')
    const id = this.send(method, params)
    for (;;) {
      const msg = await this.next()
      if (msg.method) {
        if (msg.id != null) this.unsupported(msg)
        continue
      }
      if (msg.id !== id) continue
      if (msg.error || !isRecord(msg.result)) {
        const retry = msg.error && retryMessage?.(msg.error, params)
        if (retry) throw new ConnectionError(retry)
        const code = Number.isSafeInteger(msg.error?.code) ? '，错误码 ' + msg.error.code : ''
        const action = setupActions[method] || '执行器请求'
        const reason = action + (msg.error ? '失败' : '返回的结果格式无效')
        const message = reason + '（' + method + code + '）。'
        if (temporaryFailure(msg.error)) throw new ConnectionError(message)
        if (msg.error?.code === -32000 && this.acp) throw new ProtocolError(authError)
        throw new ProtocolError(message)
      }
      return msg.result
    }
  }

  start(method, params) {
    this.signal.throwIfAborted()
    this.deadline(0)
    this.submitted = true
    return this.send(method, params)
  }

  #respond(id, response) {
    if (!this.#pending.delete(id)) return false
    if (response !== undefined) this.#write({ id, ...response })
    if (!this.waitingForInput) this.#resume?.resolve(null)
    return true
  }

  unsupported(msg) {
    this.#write({ id: msg.id, error: { code: -32601, message: 'Unsupported method' } })
  }

  handle({ id }, denied, action) {
    if (this.#seen.has(id)) throw new ProtocolError('执行器重复提交了同一请求。')
    if (this.#seen.size >= limits.maxTurnEvents) throw new ProtocolError('本轮工具请求过多。')
    this.#seen.add(id)
    if (this.#pending.size >= limits.maxPending) return this.#write({ id, ...denied })
    this.#pending.set(id, denied)
    if (this.signal.aborted) {
      this.#respond(id, denied)
      return
    }
    const done = Promise.resolve().then(() => {
      this.signal.throwIfAborted()
      if (!this.#pending.has(id)) return
      return action()
    }).then(result => this.#respond(id, { result }), () => this.#respond(id, denied)).catch(this.#fail)
    // Only the handler for this exact request can withdraw it when the
    // server independently resolves it. A late result cannot reply twice.
    return { done, withdraw: () => this.#respond(id) }
  }
}
