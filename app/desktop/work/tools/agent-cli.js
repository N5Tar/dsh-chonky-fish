import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { connectTool } from '../tool-socket.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const maxFrame = typeof __AGENT_MAX_FRAME__ === 'undefined' ? DESKTOP.work.crossAgents.maxFrameBytes : __AGENT_MAX_FRAME__
const timeout = typeof __AGENT_TIMEOUT__ === 'undefined' ? DESKTOP.work.crossAgents.ipcTimeoutMs : __AGENT_TIMEOUT__
const guide = typeof __AGENT_GUIDE__ === 'undefined' ? null : __AGENT_GUIDE__

function fail(error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(JSON.stringify({ error: message }) + '\n')
  process.exitCode = 1
}

function boundedRead(fd, limit) {
  const chunks = []
  let total = 0
  while (total <= limit) {
    const chunk = Buffer.alloc(Math.min(16 * 1024, limit + 1 - total))
    const size = readSync(fd, chunk, 0, chunk.length, null)
    if (!size) break
    chunks.push(chunk.subarray(0, size))
    total += size
  }
  if (total > limit) throw new Error('Agent input is too large')
  return Buffer.concat(chunks).toString('utf8')
}

function readInput(args) {
  if (args[0] === '--file') {
    if (args.length !== 2 || !args[1]) throw new Error('Expected --file <path>')
    const fd = openSync(args[1], constants.O_RDONLY | (constants.O_NONBLOCK || 0))
    try {
      if (!fstatSync(fd).isFile()) throw new Error('Agent input must be a regular file')
      return boundedRead(fd, maxFrame)
    } finally { closeSync(fd) }
  }
  if (args.length > 1) throw new Error('Expected one JSON argument, --file <path>, or stdin')
  if (!args.length || args[0] === '-') return boundedRead(0, maxFrame)
  const value = args[0]
  if (Buffer.byteLength(value) > maxFrame) throw new Error('Agent input is too large')
  return value
}

function request(command, payload) {
  const endpoint = process.env.CHONKYFISH_AGENT_SOCKET
  if (!endpoint) throw new Error('Run in an active ChonkyFish work turn.')
  const bytes = Buffer.from(JSON.stringify({ command, payload }) + '\n')
  if (bytes.length > maxFrame) throw new Error('Agent request is too large')
  return new Promise((resolve, reject) => {
    const socket = connectTool(endpoint)
    const chunks = []
    let total = 0, ended = false
    const timer = setTimeout(() => socket.destroy(new Error('Agent request timed out')), timeout)
    const finish = (error, result) => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      error ? reject(error) : resolve(result)
    }
    socket.on('error', error => finish(error))
    socket.once('connect', () => socket.end(bytes))
    socket.on('data', chunk => {
      total += chunk.length
      if (total > maxFrame) return socket.destroy(new Error('Agent response is too large'))
      chunks.push(chunk)
    })
    socket.on('end', () => {
      try {
        const response = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (response && typeof response === 'object' && Object.hasOwn(response, 'error'))
          return finish(new Error(typeof response.error === 'string' ? response.error : JSON.stringify(response.error)))
        if (!response || typeof response !== 'object' || !Object.hasOwn(response, 'result'))
          throw new Error('Invalid agent response')
        finish(null, response.result)
      } catch (error) { finish(error) }
    })
  })
}

async function printGuide() {
  const { shellInstructions } = await import('../tool-socket.js')
  process.stdout.write(shellInstructions(guide ?? (await import('node:fs')).readFileSync(new URL('../skills/orchestration/SKILL.md', import.meta.url), 'utf8')))
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const helpRequested = !command || command === 'help' || command === '--help' || command === '-h' ||
    (command === 'guide' && args.length === 0) ||
    args.includes('--help') || args.includes('-h')
  if (helpRequested) {
    await printGuide()
    return
  }
  if (!['models', 'roles', 'spawn', 'send', 'read', 'stop'].includes(command)) throw new Error('Expected guide, models, spawn, send, read, or stop')
  const payload = command === 'models' && args.length === 0 ? {} : command === 'roles' && args.length === 0
    ? { action:'read' } : JSON.parse(readInput(args))
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Agent input must be a JSON object')
  const result = await request(command, payload)
  process.stdout.write(JSON.stringify(result) + '\n')
}

main().catch(fail)
