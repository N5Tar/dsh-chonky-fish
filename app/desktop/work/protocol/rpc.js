import { DESKTOP } from '../../../../core/contracts/spec.js'

const limits = DESKTOP.work

// Only fixed, local diagnostic messages may cross the adapter boundary.
export class ProtocolError extends Error {}
export const authError = '本机 CLI 尚未登录或登录已失效，请在终端登录当前执行器后重试。'
export const accountMismatch = '无法确认当前 Codex 账号与原线程一致，请使用原账号重新登录。'
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const isReference = value => typeof value === 'string' && value.length <= limits.maxRequestIdChars &&
  /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value)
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
      const frame = await this.readFrame()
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
    if (provider !== 'codex') this.compactCommands = new Map()
  }

  // ACP can advertise slash commands during session/load or between turns.
  // Remember the capability on this transport only, not across CLI restarts.
  async readFrame() {
    const frame = await this.input.next()
    const { method, params } = frame.value ?? {}
    if (this.compactCommands && method === 'session/update' && isReference(params?.sessionId) &&
        params.update?.sessionUpdate === 'available_commands_update') {
      const commands = params.update.availableCommands
      if (this.compactCommands.size >= limits.maxTurnEvents) this.compactCommands.clear()
      this.compactCommands.set(params.sessionId, Array.isArray(commands) && commands.some(c => typeof c?.name === 'string' && c.name.trim().toLowerCase() === 'compact'))
    }
    return frame
  }

  async next(timeout) {
    const pending = this.#idleRead ?? this.read()
    this.#idleRead = undefined
    if (!timeout) return pending
    // A native ACP wake has no second prompt response. On quiet completion,
    // hand the outstanding read to park() instead of dropping the next frame.
    let timer
    try {
      const idle = new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout) })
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
  #seen = new Set()
  #timer
  #abort = new AbortController()
  #lost = Promise.withResolvers()
  #closed = false
  submitted = false
  identity = {}

  constructor(options) {
    this.options = options
    this.signal = this.#abort.signal
    this.acp = options.provider !== 'codex'
    this.transport = options.transport ?? new SessionTransport(options.child, options.provider)
  }

  #fail = () => this.#lost.reject(new ProtocolError('执行器连接中断。'))

  assertIdle() {
    if (this.#pending.size) throw new ProtocolError('执行器结束时仍有请求未处理。')
  }

  #cancel = () => {
    this.#abort.abort()
    if (!this.submitted) {
      this.#lost.resolve({ status: 'cancelled' })
      return
    }
    this.deadline(limits.cancelTimeoutMs, '执行器未能确认停止。')
    try {
      for (const [id, cancel] of this.#pending) this.#respond(id, cancel)
      if (this.interrupt?.() === true) this.#lost.resolve({ status: 'cancelled' })
    } catch { this.#fail() }
  }

  deadline(ms, message) {
    clearTimeout(this.#timer)
    if (ms) this.#timer = setTimeout(() => this.#lost.reject(new ProtocolError(message)), ms)
  }

  async run(driver) {
    const { child, signal } = this.options
    if (signal?.aborted) return { status: 'cancelled' }
    child.on('error', this.#fail)
    child.stdin.on('error', this.#fail)
    child.stderr?.resume()
    signal?.addEventListener('abort', this.#cancel, { once: true })
    this.deadline(limits.setupTimeoutMs, '执行器启动或握手超时。')
    try {
      const outcome = await Promise.race([driver(this), this.#lost.promise])
      this.assertIdle()
      return { ...this.identity, ...outcome }
    } catch (error) {
      const message = error instanceof ProtocolError ? error.message : '工作执行器通信失败。'
      return { ...this.identity, status: this.submitted ? 'unknown' : 'failed', error: message }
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

  session(sessionId, model, account, accountKey) {
    if (!isReference(sessionId) || (this.options.sessionId && this.options.sessionId !== sessionId)) {
      throw new ProtocolError('执行器返回的会话与当前线程不匹配。')
    }
    this.identity = { sessionId, ...(isToken(model) && { model }) }
    this.emit({ type: 'session', ...this.identity, account, ...(accountKey && { accountKey }) })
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

  async next(timeout) {
    const frame = await this.transport.next(timeout)
    if (!frame) return null
    const { done, value } = frame
    if (done || this.#closed) throw new ProtocolError('执行器未返回完整结果就已断开。')
    return value
  }

  // Never handle replayed server requests during initialization or session/load.
  async setup(method, params) {
    this.signal.throwIfAborted()
    const id = this.send(method, params)
    for (;;) {
      const msg = await this.next()
      if (msg.method) {
        if (msg.id != null) this.unsupported(msg)
        continue
      }
      if (msg.id !== id) continue
      if (msg.error?.code === -32000 && this.acp) throw new ProtocolError(authError)
      if (msg.error || !isRecord(msg.result)) {
        if (this.options.sessionId && ['thread/resume', 'session/resume', 'session/load'].includes(method)) {
          throw new ProtocolError('无法继续原会话，请核对执行器账号和历史记录。')
        }
        throw new ProtocolError('执行器拒绝初始化，请核对登录状态、版本与模型。')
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
    if (this.#pending.delete(id)) this.#write({ id, ...response })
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
    if (this.signal.aborted) return this.#respond(id, denied)
    Promise.resolve().then(() => {
      this.signal.throwIfAborted()
      return action()
    }).then(result => this.#respond(id, { result }), () => this.#respond(id, denied)).catch(this.#fail)
  }
}
