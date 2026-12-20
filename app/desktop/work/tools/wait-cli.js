import { spawn, execFile } from 'node:child_process'
import { connectTool as connect } from '../tool-socket.js'
import { fileURLToPath } from 'node:url'

// Run within the provider's own authorization, cwd and environment. A worker
// owns one process group and a private, lifetime-bound connection to the host.
const [mode, ...args] = process.argv.slice(2)
const path = process.env.CHONKYFISH_WAIT_SOCKET
function fail() {
  console.error('FishWait unavailable. Expected FishWait run executable [args...] or FishWait wait|release taskId...')
  process.exitCode = 1
}
function start() {
  const worker = spawn(process.execPath, [fileURLToPath(import.meta.url), 'worker', ...args], {
    detached: true, windowsHide:true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  const timeout = setTimeout(() => worker.kill(), __WAIT_TIMEOUT__)
  let accepted = false
  worker.once('message', reply => {
    accepted = true
    clearTimeout(timeout)
    console.log(JSON.stringify(reply))
    worker.disconnect()
    worker.unref()
  })
  worker.once('error', () => { clearTimeout(timeout); fail() })
  worker.once('exit', () => { clearTimeout(timeout); if (!accepted) fail() })
}

function run() {
  const socket = connect(path)
  let child, ended = false, stopping = false
  function stop() {
    if (stopping || ended) return
    stopping = true
    if (!child?.pid) return socket.destroy()
    if (process.platform === 'win32') {
      execFile(process.env.SystemRoot + '\\System32\\taskkill.exe', ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide:true, timeout:__TERMINATE_MS__ }, error => {
          if (error && !ended) child.kill()
          socket.destroy()
        })
      return
    }
    try { process.kill(-child.pid, 'SIGTERM') } catch {}
    setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL') } catch {}
      socket.destroy()
    }, __TERMINATE_MS__)
  }
  function write(data) { return socket.write(JSON.stringify(data) + '\n') }
  function finish(code) {
    if (ended) return
    ended = true
    if (!socket.destroyed && socket.writable) write({ finished: true, exitCode: code })
    socket.end()
  }
  socket.on('error', stop)
  socket.on('close', stop)
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  socket.once('connect', () => write({ command: args.join(' ') }))
  let reply = ''
  socket.setEncoding('utf8')
  socket.on('data', part => {
    reply += part
    if (!reply.includes('\n')) return
    if (child || reply.includes('stop\n')) return stop()
    const { taskId } = JSON.parse(reply)
    if (!taskId || !process.connected) return stop()
    const env = { ...process.env }
    delete env.CHONKYFISH_WAIT_SOCKET
    delete env.CHONKYFISH_WAIT
    child = spawn(args[0], args.slice(1), { detached: true, windowsHide:true, stdio: ['ignore', 'pipe', 'pipe'], env })
    process.send({ taskId })
    child.once('error', error => { write({ output: error.message }); finish(null) })
    child.once('close', finish)
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', data => {
        if (stopping || ended) return
        for (let i = 0; i < data.length; i += __CHUNK__) {
          if (!write({ output: data.slice(i, i + __CHUNK__) })) {
            stream.pause()
            socket.once('drain', () => stream.resume())
          }
        }
      })
    }
  })
}
if (!path || !args.length) fail()
else if (mode === 'run') start()
else if (mode === 'worker' && process.send) run()
else if (mode === 'wait' || mode === 'release') {
  const socket = connect(path)
  let result = ''
  socket.on('connect', () => socket.write(JSON.stringify({ waiting: mode === 'wait', taskIds: args }) + '\n'))
  socket.on('data', data => { result += data })
  socket.on('error', () => socket.destroy())
  socket.on('close', () => result ? console.log(result.trim()) : fail())
} else fail()
