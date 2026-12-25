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
bridge.bind(context, async (command, args, turn) => {
  if (args.delay) await new Promise(resolve => setTimeout(resolve,40))
  if (args.fail === 'known') throw Object.assign(new Error('/private/path/secrets'), { code:'AUTH_REQUIRED' })
  if (args.fail === 'unknown') throw new Error('/private/path/token=secret')
  if (args.fail === 'not-found') throw Object.assign(new Error('/secret/path'), { code:'TASK_NOT_FOUND' })
  if (args.fail === 'locked') throw Object.assign(new Error('token=secret'), { code:'DISPATCH_LOCKED' })
  if (args.fail === 'report') throw Object.assign(new Error('/secret/path'), { code:'REPORT_NOT_ALLOWED' })
  if (args.fail === 'invalid') throw Object.assign(new Error('password=secret'), { code:'INVALID_ARGS' })
  return { command, args, threadId: turn.threadId }
})
async function send(request) {
  const socket = connectTool(bridge.environment.CHONKYFISH_TASK_SOCKET)
  const chunks = []
  socket.end(JSON.stringify(request) + '\n')
  for await (const chunk of socket) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
try {
  assert.deepEqual(await send({ command: 'list', args: { status: 'open' } }), { ok: true, data: { command: 'list', args: { status: 'open' }, threadId: 'thread-1' } })
  assert.equal((await send({command:'current',args:{}})).ok,true)
  assert.equal((await send({command:'sync',args:{}})).ok,true)
  assert.deepEqual(await send({command:'read',args:{delay:true}}), {ok:true,data:{command:'read',args:{delay:true},threadId:'thread-1'}},
    'CLI half-close must preserve the socket until the delayed JSON response is written')
  const known = await send({command:'list',args:{fail:'known'}})
  assert.equal(known.error,'当前项目的远端账号未验证或与 assignee 不一致。')
  assert.doesNotMatch(JSON.stringify(known),/private|secret/)
  const unknown = await send({command:'list',args:{fail:'unknown'}})
  assert.equal(unknown.error,'任务工具遇到内部错误，请检查工作台状态后重试。')
  assert.doesNotMatch(JSON.stringify(unknown),/private|secret/)
  for (const [code,expected] of [
    ['not-found','找不到指定任务，请先运行 list 或 current。'],
    ['locked','当前任务会话不能递归派发、重试或取消任务。'],
    ['report','当前任务或轮次不允许上报该状态。'],
    ['invalid','任务参数无效，请检查命令和 JSON 参数。'],
  ]) {
    const result = await send({command:'list',args:{fail:code}})
    assert.equal(result.error,expected)
    assert.doesNotMatch(JSON.stringify(result),/secret|password|private/)
  }
  const denied = await send({ command: 'approve', args: {} })
  assert.equal(denied.ok, false)
  bridge.bind(null, async () => null)
  assert.equal((await send({ command: 'list', args: {} })).ok, false)
  console.log('PASS FishTask socket scopes requests to the currently bound turn and allowlist')
} finally {
  bridge.close()
  rmSync(root, { recursive: true, force: true })
}
