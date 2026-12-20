import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { buildWorkIssue } from '../../../desktop/work/tools/build-work-issue.mjs'
import { buildWorkWait } from '../../../desktop/work/tools/build-work-wait.mjs'
import { buildWorkBrowser } from '../../../desktop/work/tools/build-work-browser.mjs'
import { issueBridge } from '../../../desktop/work/issue-bridge.js'
import { waitBridge } from '../../../desktop/work/wait-bridge.js'
import { createBrowserSession } from '../../../desktop/work/browser.js'

function fixture(t, build) {
  const dir = mkdtempSync(join(tmpdir(), 'fish-cli-'))
  t.after(() => rm(dir, { recursive:true, force:true }))
  const path = build(dir)
  return { path, async run(env, ...args) {
    const { stdout } = await promisify(execFile)(process.execPath, [path, ...args], {
      cwd:dir, windowsHide:true, timeout:7000, env:{ SystemRoot:process.env.SystemRoot, ...env },
    })
    return JSON.parse(stdout)
  } }
}

test('FishIssue reads only an active reference and rejects a mismatched capability', async t => {
  const { path, run } = fixture(t, buildWorkIssue)
  const bridge = await issueBridge(path)
  t.after(bridge.close)
  const { environment:env } = bridge
  bridge.bind({ readIssue(id, cursor) {
    assert.equal(id, 2)
    return { id, title:'共享议题', notes:[{id:1,text:cursor || '第一页'}], ...(!cursor && {next:'2:3'}) }
  } })
  const first = await run(env, 'read', '2')
  assert.equal((await run(env, 'read', '2', first.next)).notes[0].text, '2:3')
  await assert.rejects(run(env, 'read', '3'))
  const endpoint = env.CHONKYFISH_ISSUE_SOCKET
  await assert.rejects(run({ ...env, CHONKYFISH_ISSUE_SOCKET: endpoint.slice(0,-1) + 'z' }, 'read', '2'))
  bridge.bind(null)
  await assert.rejects(run(env, 'read', '2'))
})

test('FishWait can subscribe and release native background commands', async t => {
  const { path, run } = fixture(t, buildWorkWait)
  const bridge = await waitBridge(path)
  t.after(bridge.close)
  const item = { kind:'command', nativeId:'abc' }
  bridge.bind({signal:new AbortController().signal, background:{ items:new Map([['abc',item]]) }}, [])
  assert.deepEqual(await run(bridge.environment, 'wait','abc','xyz'), {matched:['abc'],unmatched:['xyz']})
  assert.equal(item.awaited,true)
  await run(bridge.environment, 'release','abc')
  assert.equal(item.released,true)
})

test('FishBrowser dispatches the shared CLI request with thread and turn scope', async t => {
  const { path, run } = fixture(t, buildWorkBrowser)
  const scope = { threadId:'thread', turnId:'turn', signal:new AbortController().signal }
  const bridge = await createBrowserSession(path, { async request(target, command) {
    assert.equal(target.threadId, scope.threadId)
    assert.equal(target.turnId, scope.turnId)
    return { operation: command.operation, tabs:[] }
  } }, scope)
  t.after(bridge.close)
  assert.equal((await run(bridge.environment,'status')).operation,'status')
})
