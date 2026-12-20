import { randomUUID } from 'node:crypto'
import { createServer, connect } from 'node:net'
import { join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'

// Pipe names are enumerable on Windows. A separate random capability is
// inherited only by this turn's CLI and is never sent in a model prompt.
export function toolChannel(options, accept) {
  const windows = process.platform === 'win32'
  const secret = windows ? randomUUID() : null
  const server = createServer(options, socket => {
    if (!secret) return accept(socket)
    const drop = () => socket.destroy()
    socket.on('error', drop)
    const timer = setTimeout(drop, DESKTOP.work.setupTimeoutMs)
    socket.once('close', () => clearTimeout(timer))
    socket.on('readable', authenticate)
    function authenticate() {
      const header = socket.read(secret.length)
      if (!header) return
      if (header.toString() !== secret) return drop()
      clearTimeout(timer)
      socket.off('readable', authenticate)
      socket.off('error', drop)
      accept(socket)
      socket.resume()
    }
  })
  const listen = (dir, name) => {
    const address = windows ? '\\\\.\\pipe\\' + name + '-' + randomUUID() : join(dir, name)
    server.listen(address)
    return windows ? address + '#' + secret : address
  }
  return { server, listen }
}

export function connectTool(endpoint, ready) {
  if (process.platform !== 'win32') return connect(endpoint, ready)
  const [path, secret] = endpoint.split('#')
  if (!path.startsWith('\\\\.\\pipe\\') || !secret || secret.length !== 36) throw new Error('Invalid work channel')
  const client = connect(path, ready)
  client.write(secret)
  return client
}

export function shellInstructions(text) {
  if (process.platform !== 'win32') return text
  return text.replace(/"\$(CHONKYFISH_[A-Z]+)"/g, (_, name) => '& $env:CHONKYFISH_NODE $env:' + name)
    .replaceAll('/bin/sh -c', 'powershell.exe -NoProfile -Command')
}
