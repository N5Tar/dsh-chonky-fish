import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join, dirname, isAbsolute } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const limits = DESKTOP.work.browserControl.jev

// The app and its private libraries ship together. The user-selected model
// and website cannot provide an executable, an environment, or an entry point.
const exe = join(dirname(process.execPath), DESKTOP.windows.workTools.app)
function environment() {
  const env = { OMP_NUM_THREADS:'4', DOTNET_EnableDiagnostics:'0' }
  for (const k of ['SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA']) {
    if (process.env[k]) env[k] = process.env[k]
  }
  return { cwd:dirname(exe), windowsHide:true, env }
}

export function probeGpu(signal) {
  return new Promise(resolve => {
    execFile(exe, ['--jev-probe'], {...environment(), signal, timeout:10000, maxBuffer:4096}, (error,output) => {
      if (!error) try {
        const {device} = JSON.parse(output)
        if (typeof device==='string' && device.trim()) return resolve(device.trim())
      } catch {}
      resolve(null)
    })
  })
}

export async function openWorker(directory, signal, lost, backend='cpu') {
  signal.throwIfAborted()
  if (!isAbsolute(directory) || directory.startsWith('\\\\')) throw Error('需要本机模型目录')
  const args = ['--jev-worker',directory]
  if (backend==='gpu') args.push('gpu')
  const proc = spawn(exe, args, {...environment(), stdio:['pipe','pipe','ignore'] })
  const done = once(proc,'close').catch(() => {})
  const input = createInterface({ input:proc.stdout })
  const startup = Promise.withResolvers()
  let seq = 0, pending, stopped = false, ready = false
  function halt() {
    if (stopped) return
    stopped = true
    const error = Error('本地决策服务已停止')
    startup.reject(error)
    pending?.reject(error)
    if (proc.exitCode == null) proc.kill()
    if (ready && !signal.aborted) lost?.()
  }
  proc.on('error',halt)
  proc.once('exit',halt)
  proc.stdin.on('error',halt)
  input.on('close',halt)
  signal.addEventListener('abort',halt,{once:true})
  input.on('line',line => {
    try {
      const data = JSON.parse(line)
      if (!ready && data.ready === true) {
        if (backend==='gpu' && !data.device) return halt()
        ready=true
        startup.resolve(data.device)
        return
      }
      if (!pending || data.id !== seq) throw Error('Invalid reply')
      if (data.ok !== true) pending.reject(Object.assign(Error('本地模型无法处理这次输入'),{code:'JEV_INPUT'}))
      else pending.resolve(data)
    } catch { halt() }
  })
  const startTimer = setTimeout(halt, DESKTOP.windows.startupTimeoutMs)
  let device
  try { device=await startup.promise; signal.throwIfAborted() }
  catch(e) { signal.removeEventListener('abort',halt); halt(); await done; throw e }
  finally { clearTimeout(startTimer) }
  return {
    backend, device,
    get alive() {return ready && !stopped},
    async decide(state,question,options) {
      signal.throwIfAborted()
      // A cancelled task can leave one evaluation in flight. Drain its
      // reply before reusing the context, without tying it to a wall clock.
      if (pending) await pending.promise.catch(()=>{})
      signal.throwIfAborted()
      if (pending || stopped || options.length < 2 || options.length > limits.maxOptions) throw Error('本地决策请求不可用')
      pending = Promise.withResolvers()
      try {
        proc.stdin.write(JSON.stringify({id:++seq,state,question,options})+'\n')
        const r = await pending.promise
        const p = r.probabilities
        if (!Array.isArray(p) || p.length !== options.length ||
          p.some(x=>!Number.isFinite(x) || x<0 || x>1) || Math.abs(p.reduce((x,y)=>x+y,0)-1)>.001 ||
          !Number.isInteger(r.index) || p[r.index] !== Math.max(...p)) throw Error('无法核实本地决策分数')
        return r
      } finally { pending = null }
    },
    async close() {
      signal.removeEventListener('abort',halt)
      ready=false
      proc.stdin.end()
      const timer = setTimeout(halt,2000)
      try { await done } finally { clearTimeout(timer) }
    },
  }
}
