import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTaskDelivery } from '../delivery.js'

const project = mkdtempSync(join(tmpdir(), 'chonkyfish-task-delivery-'))
const calls = []
let remoteUrl = 'git@github.com:acme/app.git'
let branch = 'issue-12-fix'
let head = 'head-a'
let commit = ['head-a', 'Fix task', '2026-12-24T01:02:03Z'].join('\0')
const runGit = async (program, args, options) => {
  calls.push({ program, args, options })
  const command = args.join(' ')
  let stdout = ''
  if (command === 'rev-parse --show-toplevel') stdout = options.cwd
  else if (command === 'symbolic-ref --quiet --short HEAD') stdout = branch
  else if (command === 'symbolic-ref --quiet --short refs/remotes/origin/HEAD') stdout = 'origin/main'
  else if (command.includes('refs/remotes/origin/main^{commit}')) stdout = 'base-a'
  else if (command.includes('HEAD^{commit}')) stdout = head
  else if (command.startsWith('merge-base ')) stdout = 'base-a'
  else if (command.startsWith('log ')) stdout = commit
  else if (command === 'remote get-url --all origin' || command === 'remote get-url --push --all origin') stdout = remoteUrl
  else if (command.startsWith('push ')) stdout = ''
  else throw new Error('Unexpected git command: ' + command)
  return { stdout }
}
const deliver = createTaskDelivery({ runGit })
const task = { id: 'task-1', adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/app', branch }

try {
  const baseline = await deliver({ path: project, task, mode: 'capture' })
  assert.deepEqual(JSON.parse(baseline.baseline), { kind: 'git', branch, base: 'base-a', head })
  const view = await deliver({ path: project, task, mode: 'read' })
  assert.equal(view.matchesRemote, true)
  assert.equal(view.base, 'main')
  assert.equal(view.baseSha, 'base-a')
  assert.equal(view.head, 'head-a')
  assert.equal(view.changed, true)
  assert.equal(view.commits[0].title, 'Fix task')
  assert.equal(view.summary, 'Fix task')
  assert.equal((await deliver({ path: project, task, mode: 'preflight' })).matchesRemote, true)
  const unchanged = await deliver({ path: project, task, mode: 'settle', baseline: baseline.baseline })
  assert.equal(unchanged.changed, false, 'an unchanged task checkout must not be reported as delivered work')

  head = 'head-b'
  commit = [
    ['head-a', 'Fix task', '2026-12-24T01:02:03Z'].join('\0'),
    ['head-b', 'Add test', '2026-12-24T01:03:03Z'].join('\0'),
  ].join('\n')
  const settled = await deliver({ path: project, task, mode: 'settle', baseline: baseline.baseline })
  assert.equal(settled.changed, true)
  assert.equal(settled.head, 'head-b')
  assert.deepEqual(settled.commits.map(item => item.title), ['Fix task', 'Add test'])

  calls.length = 0
  const pushed = await deliver({ path: project, task, mode: 'push' })
  assert.deepEqual(pushed, { pushed: true, branch })
  const push = calls.find(call => call.args[0] === 'push')
  assert.deepEqual(push.args.slice(1), ['-u', '--no-follow-tags', 'origin', `refs/heads/${branch}:refs/heads/${branch}`])
  assert.equal(push.args.some(value => value.includes('force')), false)

  remoteUrl = 'git@github.com:someone/other.git'
  calls.length = 0
  assert.equal((await deliver({ path: project, task, mode: 'preflight' })).matchesRemote, false)
  await assert.rejects(() => deliver({ path: project, task, mode: 'push' }), /origin no longer matches/)
  assert.equal(calls.some(call => call.args[0] === 'push'), false)

  remoteUrl = 'git@github.com:acme/app.git'
  branch = 'main'
  await assert.rejects(() => deliver({ path: project, task, mode: 'read' }), /active checkout branch/)
  await assert.rejects(() => deliver({ path: project, task, mode: 'push' }), /active checkout branch/)
  assert.equal((await deliver({ path: project, task, mode: 'preflight' })).matchesRemote, true)
  assert.equal((await deliver({ path: project, task, mode: 'preflight' })).matchesRemote, true)
  console.log('task delivery tests passed')
} finally {
  rmSync(project, { recursive: true, force: true })
}

const plain = mkdtempSync(join(tmpdir(), 'chonkyfish-nongit-task-'))
try {
  const delivery = createTaskDelivery()
  const before = await delivery({ path: plain, task: { id: 'plain', adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs' }, mode: 'capture' })
  assert.equal(JSON.parse(before.baseline).kind, 'files')
  mkdirSync(join(plain, 'notes'))
  writeFileSync(join(plain, 'notes', 'result.md'), 'Done.')
  const result = await delivery({ path: plain, task: { id: 'plain', waiting: false }, mode: 'settle', baseline: before.baseline })
  assert.equal(result.changed, true)
  assert.equal((await delivery({ path: plain, task: {}, mode: 'preflight' })).matchesRemote, false)
  await assert.rejects(() => delivery({ path: plain, task: {}, mode: 'push' }), /verified Git checkout/)
} finally {
  rmSync(plain, { recursive: true, force: true })
}
