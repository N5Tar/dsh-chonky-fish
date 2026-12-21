import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { lstatSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const limits = DESKTOP.work.browserControl.jev
const model = DESKTOP.work.jevModel

// The app and its private libraries ship together. The user-selected model
// and website cannot provide an executable, an environment, or an entry point.
function workerBinary() {
  if (process.platform === 'win32') {
    return join(dirname(process.execPath), DESKTOP.windows.workTools.app)
  }
  const tool = process.env.CHONKYFISH_WORK_JEV
  if (!tool || !isAbsolute(tool) || basename(tool) !== DESKTOP.files.workJev) return null
  try {
    if (!lstatSync(tool).isFile()) return null
  } catch { return null }
  return tool
}

function environment(exe) {
  if (process.platform === 'win32') {
    const env = { OMP_NUM_THREADS: '4', DOTNET_EnableDiagnostics: '0' }
    for (const k of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA']) {
      if (process.env[k]) env[k] = process.env[k]
    }
    return { cwd: dirname(exe), windowsHide: true, env }
  }
  const env = {}
  for (const k of ['HOME', 'TMPDIR', 'USER']) {
    if (process.env[k]) env[k] = process.env[k]
  }
  return { cwd: dirname(exe), env }
}

export function probeGpu(signal) {
  const exe = workerBinary()
  if (!exe) return Promise.resolve(null)
  return new Promise(resolve => {
    execFile(exe, ['--jev-probe'], { ...environment(exe), signal, timeout: 10000, maxBuffer: 4096 }, (error, output) => {
      if (!error) try {
        const { device } = JSON.parse(output)
        if (typeof device === 'string' && device.trim()) return resolve(device.trim())
      } catch {}
      resolve(null)
    })
  })
}

export async function openWorker(directory, signal, lost, backend = 'cpu') {
  signal.throwIfAborted()
  if (!isAbsolute(directory) || directory.startsWith('\\\\')) throw Error('需要本机模型目录')
  const exe = workerBinary()
  if (!exe) throw Error('本地决策组件未安装')
  const args = ['--jev-worker', directory]
  if (backend === 'gpu') args.push('gpu')
  const proc = spawn(exe, args, { ...environment(exe), stdio: ['pipe', 'pipe', 'ignore'] })
  const done = once(proc, 'close').catch(() => {})
  const input = createInterface({ input: proc.stdout })
  const startup = Promise.withResolvers()
  const pending = new Map(), waiting = []
  let seq = 0, capacity = 1, stopped = false, ready = false, scheduled = false
  // One native decode can serve several independent requests. Accumulate
  // same-tick arrivals and requests that arrived during the previous decode.
  function pump() {
    if (scheduled || stopped || pending.size || !waiting.length) return
    scheduled = true
    setImmediate(() => {
      scheduled = false
      if (stopped) return
      while (waiting.length && pending.size < capacity) {
        const item = waiting.shift()
        if (item.caller?.aborted) item.reject(item.caller.reason)
        else pending.set(item.id, item)
      }
      if (!pending.size) return
      for (const item of pending.values()) item.queueMs = performance.now() - item.start
      proc.stdin.write('[' + [...pending.values()].map(r => r.json).join(',') + ']\n')
    })
  }
  function halt() {
    if (stopped) return
    stopped = true
    const error = Error('本地决策服务已停止')
    startup.reject(error)
    for (const r of pending.values()) r.reject(error)
    pending.clear()
    for (const r of waiting.splice(0)) r.reject(error)
    if (proc.exitCode == null) proc.kill()
    if (ready && !signal.aborted) lost?.()
  }
  proc.on('error', halt)
  proc.once('exit', halt)
  proc.stdin.on('error', halt)
  input.on('close', halt)
  signal.addEventListener('abort', halt, { once: true })
  input.on('line', line => {
    try {
      const data = JSON.parse(line)
      if (!ready && data.ready === true) {
        if (backend === 'gpu' && !data.device) return halt()
        if (!Number.isInteger(data.capacity) || data.capacity < 1 || data.capacity > limits.maxOptions) return halt()
        capacity = data.capacity
        ready = true
        startup.resolve(data.device)
        return
      }
      const item = pending.get(data.id)
      if (!item) throw Error('Invalid reply')
      pending.delete(data.id)
      if (item.caller?.aborted) item.reject(item.caller.reason)
      else if (data.ok !== true) item.reject(Object.assign(Error('本地模型无法处理这次输入'), { code: 'JEV_INPUT' }))
      else item.resolve({ ...data, backend, queueMs: Math.round(item.queueMs * 100) / 100, workerId: proc.pid })
      pump()
    } catch { halt() }
  })
  const startTimer = setTimeout(halt, model.startupTimeoutMs)
  let device
  try { device = await startup.promise; signal.throwIfAborted() }
  catch (e) { signal.removeEventListener('abort', halt); halt(); await done; throw e }
  finally { clearTimeout(startTimer) }
  return {
    backend, device, capacity,
    get alive() { return ready && !stopped },
    async decide(state, question, options, caller) {
      signal.throwIfAborted()
      caller?.throwIfAborted()
      if (stopped || options.length < 2 || options.length > limits.maxOptions) throw Error('本地决策请求不可用')
      const id = ++seq
      const json = JSON.stringify({ id, state, question, options })
      if (Buffer.byteLength(json) > 262144) throw Object.assign(Error('本地决策输入过长'), { code: 'JEV_INPUT' })
      const response = Promise.withResolvers()
      waiting.push({ ...response, id, json, caller, start: performance.now() })
      pump()
      const r = await response.promise
      const p = r.probabilities
      if (!Array.isArray(p) || p.length !== options.length ||
        p.some(x => !Number.isFinite(x) || x < 0 || x > 1) || Math.abs(p.reduce((x, y) => x + y, 0) - 1) > .001 ||
        !Number.isInteger(r.index) || p[r.index] !== Math.max(...p)) throw Error('无法核实本地决策分数')
      return r
    },
    async close() {
      signal.removeEventListener('abort', halt)
      ready = false
      proc.stdin.end()
      const timer = setTimeout(halt, 2000)
      try { await done } finally { clearTimeout(timer) }
    },
  }
}
