/** Compile the actual one-shot helper and exercise descriptor identity changes with private fixtures. */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { buildWorkFiles } from '../build-work-files.mjs'

if (process.platform !== 'darwin') {
  console.log('SKIP macOS work files')
  process.exit(0)
}

const temp = mkdtempSync(join(realpathSync(tmpdir()), 'chonkyfish-work-files-'))
try {
  const executable = buildWorkFiles(temp)
  const project = join(temp, 'project'), outside = join(temp, 'outside'), dir = join(project, '文档')
  mkdirSync(outside)
  mkdirSync(dir, { recursive: true })
  const identity = statSync(project, { bigint: true })
  const config = { env: {}, cwd: '/', timeout: 5000, encoding: 'utf8' }
  const args = (op, path, { root = project, inode = identity.ino, device = identity.dev, entries = DESKTOP.work.maxEntries } = {}) =>
    [op, root, String(device), String(inode), path, String(DESKTOP.work.maxFileBytes), String(entries)]
  function call(op, path, input, status = 0, options) {
    const result = spawnSync(executable, args(op, path, options), { ...config, input })
    assert.equal(result.error, undefined)
    assert.equal(result.stderr, '')
    assert.equal(result.status, status, JSON.stringify([op, path, options?.root]))
    if (status || op === 'replace' || op === 'create') assert.equal(result.stdout, '')
    return result.stdout
  }
  const frame = (old, next) => Buffer.byteLength(old) + '\n' + old + next
  const note = '文档/记录.txt', target = join(project, note), secret = join(outside, '记录.txt')
  writeFileSync(secret, '外部')
  writeFileSync(join(project, 'a"b.txt'), 'quotes')
  writeFileSync(join(project, '.env'), 'private')
  writeFileSync(join(project, 'tool'), 'do not run')
  chmodSync(join(project, 'tool'), 0o755)
  writeFileSync(join(project, 'large'), Buffer.alloc(DESKTOP.work.maxFileBytes + 1))
  symlinkSync(outside, join(project, 'shortcut'))
  symlinkSync(secret, join(project, 'linked'))
  const linked = join(outside, 'hardlink')
  writeFileSync(linked, '外部')
  linkSync(linked, join(project, 'hard'))
  mkdirSync(join(project, '.hidden'))
  assert.deepEqual(JSON.parse(call('list', '.')).sort(), ['a"b.txt', '文档/'])
  assert.equal(JSON.parse(call('list', '', undefined, 0, { entries: 1 })).length, 1)
  for (const path of ['shortcut', '.hidden', '../outside', '文档/', '/']) call('list', path, undefined, 1)
  for (const path of ['.env', 'tool', 'large', 'hard', 'linked', 'shortcut/记录.txt', '../outside/记录.txt',
    '文档//记录.txt', '文档/../linked', '/private/tmp/file', '', '文档', '文档/.hidden', './linked']) {
    call('read', path, undefined, 1)
    call('replace', path, frame('外部', 'no'), 1)
    call('create', path, frame('', 'no'), 1)
  }
  assert.equal(readFileSync(linked, 'utf8'), '外部')
  assert.equal(readFileSync(secret, 'utf8'), '外部')
  call('read', note, undefined, 2)
  call('replace', note, frame('', 'x'), 2)
  call('create', note, frame('x', 'wrong'), 1)
  call('create', note, '0x\ninvalid', 1)
  call('create', note, frame('', 'x'.repeat(DESKTOP.work.maxFileBytes + 1)), 1)
  assert.equal(existsSync(target), false)
  call('create', note, frame('', '旧\n'))
  assert.equal(statSync(target).mode & 0o7777, 0o600)
  assert.equal(call('read', note), '旧\n')
  call('create', note, frame('', 'no'), 1)
  call('replace', note, frame('错\n', 'no'), 1)
  const xattr = (...args) => execFileSync('/usr/bin/xattr', [...args, target], config)
  const acl = () => execFileSync('/bin/ls', ['-le', target], config).split('\n').slice(1).join('\n')
  chmodSync(target, 0o640)
  execFileSync('/bin/chmod', ['+a', 'group:everyone deny execute', target], config)
  xattr('-wx', 'user.chonkyfish.test', '00FF006E')
  const original = statSync(target), originalAcl = acl()
  assert.match(originalAcl, /deny execute/)
  call('replace', note, frame('旧\n', '新\n'))
  assert.equal(call('read', note), '新\n')
  const replaced = statSync(target)
  assert.notEqual(replaced.ino, original.ino)
  assert.equal(replaced.mode & 0o7777, 0o640)
  assert.equal(replaced.uid, original.uid)
  assert.equal(replaced.gid, original.gid)
  assert.equal(acl(), originalAcl)
  assert.equal(xattr('-px', 'user.chonkyfish.test').replace(/\s/g, '').toUpperCase(), '00FF006E')

  function protectedEdit() {
    const before = statSync(target), beforeAcl = acl()
    call('replace', note, frame('新\n', 'no'), 1)
    const after = statSync(target)
    assert.equal(after.ino, before.ino)
    assert.equal(after.mode, before.mode)
    assert.equal(acl(), beforeAcl)
    assert.equal(readFileSync(target, 'utf8'), '新\n')
    assert.deepEqual(readdirSync(dir), ['记录.txt'])
  }
  xattr('-w', 'com.apple.ResourceFork', 'protected')
  protectedEdit()
  xattr('-d', 'com.apple.ResourceFork')
  execFileSync('/bin/chmod', ['-N', target], config)
  execFileSync('/bin/chmod', ['+a', 'group:everyone allow execute', target], config)
  protectedEdit()
  execFileSync('/bin/chmod', ['-N', target], config)
  chmodSync(target, 0o4600)
  assert.equal(statSync(target).mode & 0o4000, 0o4000)
  protectedEdit()
  chmodSync(target, 0o600)
  assert.deepEqual(JSON.parse(call('list', '文档')), ['记录.txt'])
  call('read', note, undefined, 1, { inode: identity.ino + 1n })
  call('read', note, undefined, 1, { device: identity.dev + 1n })
  symlinkSync(project, join(temp, 'alias'))
  call('read', note, undefined, 1, { root: join(temp, 'alias') })

  // Hold stdin before sealing a replacement. A failed shared flock confirms the child opened the old inode.
  async function race(switchEntry) {
    const proc = spawn(executable, args('replace', note), config)
    const result = once(proc, 'exit')
    try {
      let locked = false
      for (let i = 0; i < 100 && !locked; i++) {
        await delay(5)
        locked = spawnSync(executable, args('read', note), config).status === 1
      }
      assert.ok(locked)
      switchEntry()
    } finally { proc.stdin.end(frame('新\n', 'no')) }
    assert.deepEqual(await result, [1, null])
    assert.equal(readFileSync(secret, 'utf8'), '外部')
  }
  await race(() => { renameSync(dir, join(project, 'moved')); symlinkSync(outside, dir) })
  unlinkSync(dir)
  renameSync(join(project, 'moved'), dir)
  await race(() => { renameSync(target, target + '.old'); writeFileSync(target, '新\n') })
  assert.equal(readFileSync(target, 'utf8'), '新\n')
  unlinkSync(target + '.old')
  await race(() => linkSync(target, join(outside, 'new-link')))
  unlinkSync(join(outside, 'new-link'))
  await race(() => xattr('-w', 'user.chonkyfish.racing', 'changed'))
  assert.equal(xattr('-p', 'user.chonkyfish.racing').trim(), 'changed')
  await race(() => writeFileSync(target, '改\n'))
  assert.equal(readFileSync(target, 'utf8'), '改\n')
  assert.deepEqual(readdirSync(dir), ['记录.txt'])
  console.log('PASS native project operations, modes, ACLs, xattrs, denied metadata, links and concurrent replacements')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
