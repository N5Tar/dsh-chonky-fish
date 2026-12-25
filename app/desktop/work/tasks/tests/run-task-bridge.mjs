import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectTool } from '../../tool-socket.js'
import { DESKTOP } from '../../../../../core/contracts/spec.js'
import { taskBridge } from '../task-bridge.js'

const root = mkdtempSync(join(tmpdir(), 'fish-task-bridge-test-'))
const tool = join(root, DESKTOP.files.workTask)
writeFileSync(tool, '')
const bridge = await taskBridge(tool)
assert.ok(bridge)
const context = { threadId: 'thread-1', turnId: 'turn-1', projectId: 'project-1', signal: new AbortController().signal }
bridge.bind(context, async (command, args, turn) => ({ command, args, threadId: turn.threadId }))
async function send(request) {
  const socket = connectTool(bridge.environment.CHONKYFISH_TASK_SOCKET)
  const chunks = []
  socket.end(JSON.stringify(request) + '\n')
  for await (const chunk of socket) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
try {
  assert.deepEqual(await send({ command: 'list', args: { status: 'open' } }), { ok: true, data: { command: 'list', args: { status: 'open' }, threadId: 'thread-1' } })
  const denied = await send({ command: 'approve', args: {} })
  assert.equal(denied.ok, false)
  bridge.bind(null, async () => null)
  assert.equal((await send({ command: 'list', args: {} })).ok, false)
  console.log('PASS FishTask socket scopes requests to the currently bound turn and allowlist')
} finally {
  bridge.close()
  rmSync(root, { recursive: true, force: true })
}
