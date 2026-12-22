import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  PLATFORM_NAMES,
  createPlatform,
  createPosixPlatform,
  createWin32Platform,
  describePlatform,
  platform,
  platformNameFor,
} from '../index.js'
import { sameWindowsPrivateIdentity, sameWindowsPrivateSnapshot } from '../windows-work-security.js'

let passed = 0
async function test(name, fn) { await fn(); passed++; console.log(`ok ${passed} - ${name}`) }
const code = (expected) => (error) => { assert.equal(error.code, expected); return true }

const root = await mkdtemp(join(await realpath(tmpdir()), 'chonkyfish-platform-'))
try {
  await test('platform selection maps every host to exactly one module', async () => {
    assert.deepEqual(PLATFORM_NAMES, ['posix', 'win32'])
    assert.equal(platformNameFor('win32'), 'win32')
    for (const host of ['darwin', 'linux', 'freebsd', 'openbsd', 'sunos', 'aix']) assert.equal(platformNameFor(host), 'posix')
    assert.equal(platformNameFor(), process.platform === 'win32' ? 'win32' : 'posix')
    assert.equal(createPlatform('posix').name, 'posix')
    assert.equal(createPlatform('win32').name, 'win32')
    assert.throws(() => createPlatform('plan9'), TypeError)
    assert.equal(platform.name, platformNameFor())
    assert.deepEqual(describePlatform(), {
      name: platform.name,
      directorySync: platform.directorySync,
      caseInsensitivePaths: platform.caseInsensitivePaths,
    })
    assert.deepEqual(describePlatform(createWin32Platform()), { name: 'win32', directorySync: false, caseInsensitivePaths: true })
    assert.deepEqual(describePlatform(createPosixPlatform()), { name: 'posix', directorySync: true, caseInsensitivePaths: false })
  })

  await test('win32 declares no directory flush and never touches the filesystem', async () => {
    const win32 = createWin32Platform()
    assert.equal(win32.directorySync, false)
    // A path that cannot exist proves the call is a no-op instead of a swallowed error.
    await win32.syncDirectory(join(root, 'definitely', 'missing'))
    await assert.rejects(stat(join(root, 'definitely')), (error) => error.code === 'ENOENT')
  })

  await test('Windows private snapshots bind ACL approval to the same single-link file identity', async () => {
    const approved = { dev: 3, ino: 9, file: true, directory: false, nlink: 1,
      size: 20, mtimeMs: 30, ctimeMs: 40 }
    assert.equal(sameWindowsPrivateIdentity(approved, { ...approved }), true)
    assert.equal(sameWindowsPrivateIdentity(approved, { ...approved, mtimeMs: 99, ctimeMs: 100 }), true)
    assert.equal(sameWindowsPrivateIdentity(approved, { ...approved, ino: 10 }), false)
    assert.equal(sameWindowsPrivateIdentity(approved, { ...approved, file: false, directory: true }), false)
    assert.equal(sameWindowsPrivateIdentity(approved, { ...approved, nlink: 2 }), false)
    assert.equal(sameWindowsPrivateSnapshot(approved, { ...approved }), true)
    assert.equal(sameWindowsPrivateSnapshot(approved, { ...approved, size: approved.size + 1 }), false)
    assert.equal(sameWindowsPrivateSnapshot(approved, { ...approved, mtimeMs: approved.mtimeMs + 1 }), false)
    const dirApproved = { dev: 3, ino: 12, file: false, directory: true, nlink: 2,
      size: 0, mtimeMs: 30, ctimeMs: 40 }
    assert.equal(sameWindowsPrivateIdentity(dirApproved, { ...dirApproved, mtimeMs: 55, ctimeMs: 60 }), true)
    const securitySource = await readFile(new URL('../windows-work-security.js', import.meta.url), 'utf8')
    assert.match(securitySource, /requireWindowsPrivateDirectory[\s\S]*?sameWindowsPrivateIdentity\(prior, after\)/)
    assert.doesNotMatch(securitySource, /requireWindowsPrivateDirectory[\s\S]*?sameWindowsPrivateSnapshot\(prior, after\)/)
  })

  await test('posix flushes the directory handle and always closes it', async () => {
    const events = []
    const handle = { async sync() { events.push('sync') }, async close() { events.push('close') } }
    const posix = createPosixPlatform({ openFile: async (path, flags) => { events.push(`open:${flags}`); assert.equal(path, root); return handle } })
    await posix.syncDirectory(root)
    assert.deepEqual(events, ['open:r', 'sync', 'close'])

    const failing = { async sync() { throw Object.assign(new Error('io'), { code: 'EIO' }) }, async close() { events.push('close:failed') } }
    const strict = createPosixPlatform({ openFile: async () => failing })
    await assert.rejects(strict.syncDirectory(root), code('EIO'))
    assert.deepEqual(events.at(-1), 'close:failed')
  })

  await test('posix only swallows filesystems that cannot express the flush', async () => {
    for (const codeName of ['ENOTSUP', 'ENOSYS']) {
      const posix = createPosixPlatform({ openFile: async () => { throw Object.assign(new Error(codeName), { code: codeName }) } })
      await posix.syncDirectory(root)
    }
    for (const codeName of ['EPERM', 'EACCES', 'EISDIR', 'EINVAL', 'EBADF', 'EMFILE']) {
      const posix = createPosixPlatform({ openFile: async () => { throw Object.assign(new Error(codeName), { code: codeName }) } })
      await assert.rejects(posix.syncDirectory(root), code(codeName))
    }
  })

  await test('root containment and path equality share platform semantics', async () => {
    const posix = createPosixPlatform(), win32 = createWin32Platform()
    assert.equal(posix.isWithin('/', '/tmp/a'), true)
    assert.equal(posix.isWithin('/', '/'), false)
    assert.equal(posix.isSamePath('/srv/fish/', '/srv/fish'), true)
    assert.equal(posix.isSamePath('/srv/Fish', '/srv/fish'), false)
    assert.equal(win32.isSamePath('C:/Work/Fish', 'c:/work/fish/'), true)
    const { isFishHeader } = await import('../../../../core/modules/proactive/identity.js')
    const base = join(root, 'Fish')
    const cwd = platform.caseInsensitivePaths ? join(root, 'fish', 'sub') : join(base, 'sub')
    assert.equal(isFishHeader({ cwd, agentPreset: 'chonkyfish' }, { workspaceRoot: base, pathSemantics: platform }), true)
  })

  await test('path containment follows the platform rules', async () => {
    const posix = createPosixPlatform(), win32 = createWin32Platform()
    assert.equal(posix.isWithin('/srv/fish', '/srv/fish/note.md'), true)
    assert.equal(posix.isWithin('/srv/fish', '/srv/fishy/note.md'), false)
    assert.equal(posix.isWithin('/srv/fish', '/srv/fish/../fish/note.md'), true)
    assert.equal(posix.isWithin('/srv/fish', '/srv'), false)
    assert.equal(posix.isWithin('/srv/fish', '/srv/fish'), false)
    assert.equal(posix.isWithin('/srv/Fish', '/srv/fish/note.md'), false)

    assert.equal(win32.isWithin('C:\\work\\fish', 'C:\\work\\fish\\note.md'), true)
    assert.equal(win32.isWithin('C:\\work\\fish', 'C:/work/fish/note.md'), true)
    assert.equal(win32.isWithin('C:\\work\\fish', 'c:\\WORK\\FISH\\Note.MD'), true)
    assert.equal(win32.isWithin('C:\\work\\fish', 'C:\\work\\fishy\\note.md'), false)
    assert.equal(win32.isWithin('C:\\work\\fish', 'C:\\work'), false)
    assert.equal(win32.isWithin('C:\\work\\fish', 'D:\\work\\fish\\note.md'), false)
    assert.equal(win32.isWithin('C:\\', 'C:\\anywhere.md'), true)
    assert.equal(win32.isWithin('C:\\work\\fish', 'C:\\work\\fish'), false)

    assert.equal(platform.isWithin(root, join(root, 'x.md')), true)
    assert.equal(platform.isWithin(root, join(root, '..')), false)
  })

  await test('the selected module flushes a real directory on this host', async () => {
    const directory = join(root, 'real')
    await mkdir(directory)
    assert.equal(platform.name, process.platform === 'win32' ? 'win32' : 'posix')
    await platform.syncDirectory(directory)
  })

  async function sourceFiles(sourceRoot) {
    const files = []
    async function walk(directory) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const child = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
        if (entry.isDirectory()) {
          if (entry.name === 'tests' || entry.name === 'node_modules') continue
          await walk(child)
        } else if (entry.name.endsWith('.js')) files.push(child)
      }
    }
    await walk(sourceRoot)
    return files
  }

  await test('desktop and shared adapters are independent of the DSH host and platform shells', async () => {
    for (const root of ['../../../desktop/', '../../']) {
      for (const file of await sourceFiles(new URL(root, import.meta.url))) {
        const text = await readFile(file, 'utf8')
        assert.doesNotMatch(text, /(?:from\s*|import\s*\(?)['"][^'"]*\/dsh\//, file.pathname)
      }
    }
    for (const file of await sourceFiles(new URL('../../', import.meta.url))) {
      const text = await readFile(file, 'utf8')
      assert.doesNotMatch(text, /(?:from\s*|import\s*\(?)['"][^'"]*\/(?:desktop|macos|windows)\//, `${file.pathname} must not import app layer`)
      if (!file.pathname.includes('/audio/web/') && !file.pathname.endsWith('/mcp/google-oauth.js')) {
        assert.doesNotMatch(text, /<!doctype html|document\.(?:getElementById|querySelector)\(/i, `${file.pathname} must not host UI pages in app/shared`)
      }
    }
    for (const file of await sourceFiles(new URL('../../../desktop/', import.meta.url))) {
      const text = await readFile(file, 'utf8')
      assert.doesNotMatch(text, /(?:from\s*|import\s*\(?)['"][^'"]*\/(?:macos|windows)\//, `${file.pathname} must not import platform shell directories`)
    }
  })

  await test('business modules do not branch on the OS or re-implement platform rules', async () => {
    const files = await sourceFiles(new URL('../../../../core/modules/', import.meta.url))
    assert.ok(files.length > 20)
    for (const file of files) {
      const text = await readFile(file, 'utf8')
      assert.ok(!file.pathname.endsWith('/http.js'), `${file.pathname} HTTP adapter must live in app/shared/adapters/`)
      assert.doesNotMatch(text, /(?:from\s*|import\s*\()(['"])[^'"]*(?:app\/|src\/)/, `${file.pathname} must not depend on an application adapter`)
      assert.doesNotMatch(text, /(?:from\s*|import\s*\()(['"])ws\1/, `${file.pathname} must move WebSocket transport to app/shared/channels/`)
      assert.doesNotMatch(text, /platform\/(?:posix|win32)\.js/, `${file.pathname} must import only the platform entry`)
      assert.doesNotMatch(text, /startsWith\([^)]*\+\s*sep\)/, `${file.pathname} must delegate path containment`)
      assert.doesNotMatch(text, /['"](?:node:)?fs(?:\/promises)?['"]/, file.pathname + ' must use injected storage')
      assert.doesNotMatch(text, /process\.platform/, `${file.pathname} must use app/shared/platform instead of process.platform`)
      assert.doesNotMatch(text, /\b(dir|folder|directoryHandle)\.sync\(\)/, `${file.pathname} must use platform.syncDirectory`)
      assert.doesNotMatch(text, /relative\(resolve\(/, `${file.pathname} must use platform.isWithin instead of ad-hoc path checks`)
    }
    for (const implementation of ['posix.js', 'win32.js']) {
      const source = await readFile(new URL(`../${implementation}`, import.meta.url), 'utf8')
      const imports = [...source.matchAll(/(?:from\s*|import\s*\()(['"])([^'"]+)\1/g)]
      for (const match of imports) assert.ok(match[2].startsWith('node:'), `${implementation} must depend only on Node builtins`)
    }
    for (const relative of ['proactive/identity.js', 'event-engine/engine.js', 'abs/store.js']) {
      const text = await readFile(new URL(`../../../../core/modules/${relative}`, import.meta.url), 'utf8')
      assert.doesNotMatch(text, /from ['"][^'"]*app\//, `${relative} must not depend on an application adapter`)
    }
    const identity = await readFile(new URL('../../../../core/modules/proactive/identity.js', import.meta.url), 'utf8')
    assert.match(identity, /pathSemantics/)
    const engine = await readFile(new URL('../../../../core/modules/event-engine/engine.js', import.meta.url), 'utf8')
    assert.match(engine, /createTurnCollector/)
    const host = await readFile(new URL('../../../../app/dsh/adapters/abs/host.js', import.meta.url), 'utf8')
    assert.match(host, /platform\.isWithin\(/)
    assert.match(await readFile(new URL('../../storage/abs/store.js', import.meta.url), 'utf8'), /syncDirectory\(root\)/)
    const engineSource = await readFile(new URL('../../../../core/modules/event-engine/engine.js', import.meta.url), 'utf8')
    const runnerSource = await readFile(new URL('../../../../core/modules/event-engine/extraction/runner.js', import.meta.url), 'utf8')
    const skillSource = await readFile(new URL('../../../../core/modules/skills/core.js', import.meta.url), 'utf8')
    const perceptionSource = await readFile(new URL('../../../../core/modules/perception/service.js', import.meta.url), 'utf8')
    assert.doesNotMatch(engineSource, /persistence\/sqlite|node:sqlite/)
    assert.match(engineSource, /persistence,/, 'event core requires an injected storage port')
    assert.doesNotMatch(runnerSource, /sessionQuery|payload\.js/, 'event core receives history records through its port')
    assert.match(runnerSource, /readTurnRecords/, 'history reader is an explicit application port')
    assert.doesNotMatch(skillSource, /node:fs|node:path|node:crypto/)
    assert.match(skillSource, /storage\.write\(/, 'skill business rules use the storage port')
    assert.doesNotMatch(perceptionSource, /node:child_process|collector\.js/)
    assert.match(perceptionSource, /collectorFactory/, 'perception service requires an injected collector port')
    const appCollector = await readFile(new URL('../perception/collector.js', import.meta.url), 'utf8')
    assert.match(appCollector, /node:child_process/)
    const appEventStore = await readFile(new URL('../../storage/event-engine/sqlite.js', import.meta.url), 'utf8')
    assert.match(appEventStore, /node:sqlite/)
    const appSkillStore = await readFile(new URL('../../storage/skills-file.js', import.meta.url), 'utf8')
    assert.match(appSkillStore, /node:fs/)
  })

  console.log(`\n${passed} platform tests passed`)
} finally {
  await rm(root, { recursive: true, force: true })
}
