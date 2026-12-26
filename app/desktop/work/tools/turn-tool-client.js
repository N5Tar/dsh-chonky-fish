import { connectTool } from '../tool-socket.js'

const requestBytes = __TASK_REQUEST_BYTES__, responseBytes = __TASK_RESPONSE_BYTES__, timeout = __TASK_TIMEOUT__
export async function callTool(name, path, command, args, fail) {
  const request = JSON.stringify({ command, args })
  if (Buffer.byteLength(request) > requestBytes) return fail(name + ' request is too large.')
  const socket = connectTool(path), timer = setTimeout(() => socket.destroy(new Error('timeout')), timeout)
  try {
    socket.write(request + '\n')
    const chunks = []; let size = 0
    for await (const chunk of socket) {
      const end = chunk.indexOf(10), part = end < 0 ? chunk : chunk.subarray(0, end)
      size += part.length
      if (size > responseBytes) throw new Error(name + ' response is too large.')
      chunks.push(part)
      if (end >= 0) break
    }
    const reply = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    if (reply?.ok !== true) return fail(typeof reply?.error === 'string' ? reply.error : name + ' request failed.')
    process.stdout.write(JSON.stringify(reply.data ?? null) + '\n')
  } finally { clearTimeout(timer); socket.destroy() }
}
