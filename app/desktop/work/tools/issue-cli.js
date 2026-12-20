import { connectTool as connect } from '../tool-socket.js'
import { isAbsolute } from 'node:path'

function fail(error) {
  console.error(JSON.stringify({ error }))
  process.exitCode = 1
}

// One read per connection. Only the work host can resolve a turn's reference.
async function read(path, request) {
  const socket = connect(path)
  const timer = setTimeout(() => socket.destroy(new Error('FishIssue timed out')), __ISSUE_TIMEOUT__)
  try {
    socket.write(request + '\n')
    const chunks = []
    let bytes = 0
    for await (const chunk of socket) {
      const end = chunk.indexOf(10)
      bytes += end < 0 ? chunk.length : end
      if (bytes > __ISSUE_RESPONSE_BYTES__) throw new Error('FishIssue reply too large')
      chunks.push(end < 0 ? chunk : chunk.subarray(0, end))
      if (end >= 0) return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    }
    throw new Error('FishIssue connection closed before a reply')
  } finally {
    clearTimeout(timer)
    socket.destroy()
  }
}

async function main() {
  const [verb, raw, cursor, extra] = process.argv.slice(2)
  const issueId = Number(raw)
  if (verb !== 'read' || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(issueId) ||
      extra !== undefined || (cursor !== undefined && (!cursor.trim() || /[\x00-\x1f\x7f]/.test(cursor)))) {
    return fail('Expected FishIssue read issueId [cursor]')
  }
  const path = process.env.CHONKYFISH_ISSUE_SOCKET
  if (!path || !isAbsolute(path)) return fail('FishIssue requires an active ChonkyFish work turn')
  const request = JSON.stringify({ issueId, cursor })
  if (Buffer.byteLength(request) > __ISSUE_REQUEST_BYTES__) return fail('FishIssue request too large')
  const line = await read(path, request)
  let reply
  try { reply = JSON.parse(line) } catch { return fail('Invalid FishIssue reply') }
  if (typeof reply?.error === 'string') return fail(reply.error)
  if (reply?.id !== issueId || typeof reply.title !== 'string' || !Array.isArray(reply.notes) ||
      (reply.next !== undefined && typeof reply.next !== 'string')) return fail('Invalid FishIssue reply')
  process.stdout.write(line + '\n')
}

main().catch(error => fail(error.code ? 'FishIssue unavailable' : error.message))
