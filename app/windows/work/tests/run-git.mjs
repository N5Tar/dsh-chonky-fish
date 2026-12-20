import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { gitDetails, gitPreview } from '../git.js'

const binary = process.platform === 'win32' && process.env.ProgramFiles
  ? join(process.env.ProgramFiles, ...DESKTOP.windows.gitBinary) : ''
const supported = existsSync(binary) && DESKTOP.windows.gitSha256.includes(
  createHash('sha256').update(readFileSync(binary)).digest('hex'))

test('No preview when the Git installation cannot be verified', async () => {
  const root = process.env.ProgramFiles
  try {
    process.env.ProgramFiles = tmpdir()
    assert.match(await gitPreview(tmpdir()), /未找到受信任/)
  } finally {
    if (root) process.env.ProgramFiles = root
    else delete process.env.ProgramFiles
  }
})

test('Isolated Git preview rejects helpers, ignores inherited/local commands and never updates the repository', {
  skip: !supported && 'No supported Git for Windows binary', timeout: DESKTOP.work.gitTimeoutMs,
}, async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cf-git-test-')))
  const project = join(dir, '中文 项目')
  const admin = join(project, DESKTOP.files.gitMetadata)
  const file = '记录.txt'
  const marker = join(dir, 'external-command')
  const git = (...args) => execFileSync(binary, [
    '-c', 'user.name=Test', '-c', 'user.email=test@localhost',
    '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=NUL', ...args,
  ], {
    cwd: project, windowsHide: true, timeout: DESKTOP.work.gitTimeoutMs,
    env: { HOME: dir, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(dir, 'none'), GIT_TERMINAL_PROMPT: '0' },
  })
  const inherited = process.env.GIT_EXTERNAL_DIFF
  try {
    mkdirSync(project)
    assert.match(await gitPreview(project), /预览不可用/)
    git('init', '-b', 'main')
    writeFileSync(join(project, file), 'original\n')
    git('add', '--', file)
    const initial = await gitDetails(project, { action: 'info' })
    assert.equal(initial.git?.added, 1, initial.gitError)
    assert.equal(initial.git.branch, 'main')
    git('commit', '-m', 'initial')
    assert.match(await gitPreview(project), /没有已跟踪文件的改动/)
    appendFileSync(join(project, file), 'first change\n')
    git('add', '--', file)
    appendFileSync(join(project, file), 'second change\n')
    writeFileSync(join(project, 'untracked.txt'), 'untracked secret')
    const command = 'echo called > "' + marker.replaceAll('\\', '/') + '"'
    git('config', 'core.fsmonitor', command)
    git('config', 'diff.external', command)
    git('config', 'diff.malicious.textconv', command)
    git('config', 'filter.malicious.clean', command)
    writeFileSync(join(project, '.gitattributes'), '*.txt filter=malicious diff=malicious\n')
    process.env.GIT_EXTERNAL_DIFF = command
    const index = readFileSync(join(admin, 'index'))
    const before = readdirSync(admin, { recursive: true })
    const preview = await gitPreview(project)
    assert.match(preview, /main.*仅已跟踪文件/)
    assert.match(preview, /MM 记录\.txt/)
    assert.match(preview, /已暂存[\s\S]*\+first change[\s\S]*未暂存[\s\S]*\+second change/)
    assert.doesNotMatch(preview, /untracked secret/)
    const { git: info, gitError } = await gitDetails(project, { action: 'info' })
    assert.ok(info, gitError)
    assert.equal(info.compare, 'HEAD')
    assert.deepEqual(info.files, [{ path: file, added: 2, deleted: 0, binary: false }])
    const patch = { action: 'patch', ref: 'HEAD', version: info.version, base: info.base, path: file }
    const { text } = await gitDetails(project, patch)
    assert.match(text, /\+first change\s+\+second change/)
    for (const key of ['path', 'version', 'base']) {
      assert((await gitDetails(project, { ...patch, [key]: 'untracked.txt' })).gitError)
    }
    assert.equal(existsSync(marker), false)
    assert.deepEqual(readFileSync(join(admin, 'index')), index)
    assert.deepEqual(readdirSync(admin, { recursive: true }), before)
    writeFileSync(join(admin, 'objects/info/alternates'), join(dir, 'missing'))
    assert.match(await gitPreview(project), /预览不可用/)
    const other = join(dir, 'other')
    mkdirSync(other)
    symlinkSync(admin, join(other, DESKTOP.files.gitMetadata), 'junction')
    assert.match(await gitPreview(other), /预览不可用/)
  } finally {
    if (inherited === undefined) delete process.env.GIT_EXTERNAL_DIFF
    else process.env.GIT_EXTERNAL_DIFF = inherited
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})
