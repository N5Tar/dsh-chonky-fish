import assert from 'node:assert/strict'
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DESKTOP, HOME_DIR } from '../../../../core/contracts/spec.js'
import {
  aggregateStorageReport,
  buildSegmentedBar,
  buildStoragePlan,
  formatBytes,
  isSafeCacheFilename,
} from '../algorithms/usage.js'
import { createStorageService } from '../service.js'
import { openWorkspace } from '../../work/store.js'
import { startPageServer } from '../../page-server.js'

function writeSized(filePath, size) {
  writeFileSync(filePath, Buffer.alloc(size, 65))
}

test('storage pure algorithms format sizes, build non-overlapping plans, filter safe cache names and merge segments', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1024), '1 KB')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(1024 * 1024 * 1024), '1 GB')

  const plan = buildStoragePlan({
    desktopDir: '/tmp/cf/desktop',
    homeRoot: '/tmp/dsh',
    sharedWithDsh: true,
    quickHome: '/tmp/cf/desktop',
    appearanceDir: '/tmp/cf/appearance',
    attachmentsDir: '/tmp/app/Attachments',
    cacheDirs: ['/tmp/app/Caches', '/tmp/app/WebKit'],
  })
  const other = plan.categories.find(c => c.id === 'other')
  assert.ok(other.excludeRoots.some(p => p.endsWith('/desktop/work')))
  assert.ok(other.excludeRoots.some(p => p.endsWith('/desktop/' + DESKTOP.work.jevModel.directory)))
  const companion = plan.categories.find(c => c.id === 'companion')
  assert.equal(companion.sharedWithDsh, true)

  assert.equal(isSafeCacheFilename(DESKTOP.files.workUsageCache, 'work'), true)
  assert.equal(isSafeCacheFilename('codex' + DESKTOP.files.workModelCacheSuffix, 'work'), true)
  assert.equal(isSafeCacheFilename('codex' + DESKTOP.files.workModelCacheSuffix + '.6162', 'work'), true)
  assert.equal(isSafeCacheFilename(DESKTOP.files.workStore, 'work'), false)
  assert.equal(isSafeCacheFilename(DESKTOP.files.workProviderKey, 'work'), false)
  assert.equal(isSafeCacheFilename(DESKTOP.files.workMemoryFiles.index, 'memories'), false)
  assert.equal(isSafeCacheFilename(DESKTOP.files.workMemoryFiles.temporaryPrefix + '123', 'memories'), true)

  const segments = buildSegmentedBar([
    { id: 'worktrees', bytes: 900, color: '#3b82f6' },
    { id: 'companion', bytes: 80, color: '#8b5cf6' },
    { id: 'appearance', bytes: 5, color: '#14b8a6' },
    { id: 'other', bytes: 15, color: '#94a3b8' },
  ], 1000)
  assert.deepEqual(segments.map(s => s.id), ['worktrees', 'companion', 'other'])
  assert.equal(segments[2].bytes, 20)

  const report = aggregateStorageReport([
    { id: 'appearance', bytes: 100, files: 1, exists: true },
    { id: 'worktrees', bytes: 900, files: 10, exists: true },
  ])
  assert.equal(report.totalBytes, 1000)
  assert.equal(report.categories[0].id, 'worktrees')
  assert.equal(report.categories[0].percent, 90)
})

test('storage worker scans accurately without double-counting, ignores symlinks, deduplicates hardlinks, and clearCache only removes safe caches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-storage-test-'))
  try {
    const cfRoot = join(root, '.chonkyfish')
    const desktopDir = join(cfRoot, 'desktop')
    const workDir = join(desktopDir, DESKTOP.files.workDirectory)
    const memoriesDir = join(workDir, DESKTOP.files.workMemories)
    const worktreesDir = join(cfRoot, DESKTOP.files.worktrees)
    const scratchDir = join(cfRoot, DESKTOP.files.workScratch)
    const jevDir = join(desktopDir, DESKTOP.work.jevModel.directory)
    const appearanceDir = join(cfRoot, 'appearance')
    const homeRoot = join(root, '.dsh')
    const companionDir = join(homeRoot, HOME_DIR)
    const attachmentsDir = join(root, 'Attachments')
    const cacheDir = join(root, 'Caches')
    const outsideDir = join(root, 'outside-user-repo')

    for (const d of [
      workDir, memoriesDir, join(worktreesDir, 'proj-a'), join(worktreesDir, 'proj-b'),
      join(scratchDir, 's1'), jevDir, appearanceDir, join(companionDir, '日记'),
      attachmentsDir, cacheDir, outsideDir,
    ]) {
      mkdirSync(d, { recursive: true })
    }

    // Outside user repo (50 KB) linked into worktrees via symlink: MUST NEVER be counted or touched.
    writeSized(join(outsideDir, 'huge.bin'), 50_000)
    symlinkSync(outsideDir, join(worktreesDir, 'symlink-escape'))

    // Real ChonkyFish data.
    const wtFile = join(worktreesDir, 'proj-a', 'a.bin')
    writeSized(wtFile, 32_768)
    // Hardlink in proj-b pointing to same inode: must not be double-counted.
    linkSync(wtFile, join(worktreesDir, 'proj-b', 'hardlink.bin'))
    writeSized(join(jevDir, 'turion-jev-0.8b-Q8_0.gguf'), 24_576)
    writeSized(join(companionDir, '日记', '2026-12-23.md'), 8_192)
    writeSized(join(scratchDir, 's1', 'note.txt'), 4_096)
    writeSized(join(attachmentsDir, 'img.png'), 4_096)
    writeSized(join(cacheDir, 'web.cache'), 4_096)
    writeSized(join(appearanceDir, 'bg.png'), 4_096)
    writeSized(join(desktopDir, DESKTOP.files.session), 4_096)
    // Create a real workspace.sqlite via openWorkspace so both storage protection and RPC are tested end-to-end.
    let invalidated = 0
    const service = createStorageService({
      desktopDir,
      homeRoot,
      sharedWithDsh: true,
      quickHome: desktopDir,
      appearanceDir,
      attachmentsDir,
      cacheDirs: [cacheDir],
      onClearUsageCache: async () => { invalidated++ },
    })
    const workspace = openWorkspace({ directory: desktopDir, protectedRoots: [homeRoot], storage: service })
    try {
      writeSized(join(memoriesDir, DESKTOP.files.workMemoryFiles.index), 4_096)
      // Safe rebuildable cache files: MUST be counted in reclaimableBytes and removed by clearCache.
      writeSized(join(workDir, DESKTOP.files.workUsageCache), 12_288)
      writeSized(join(workDir, 'codex' + DESKTOP.files.workModelCacheSuffix), 4_096)
      writeSized(join(memoriesDir, DESKTOP.files.workMemoryFiles.temporaryPrefix + 'abc'), 4_096)
      // Symlink pretending to be a cache file: MUST NOT be deleted.
      symlinkSync(join(outsideDir, 'huge.bin'), join(workDir, 'evil.tmp'))

      const report = await service.scan({ force: true })
      const byId = Object.fromEntries(report.categories.map(c => [c.id, c]))

      // Symlink escape must not inflate worktrees (if followed, worktrees would be >= 80 KB).
      assert.ok(byId.worktrees.bytes >= 32_768 && byId.worktrees.bytes < 60_000, 'worktrees bytes=' + byId.worktrees.bytes)
      // Hardlink counted once.
      assert.equal(byId.worktrees.files, 1)
      assert.equal(byId.worktrees.topItems[0].name, 'proj-a')
      assert.equal(byId.companion.sharedWithDsh, true)
      assert.ok(byId.jevModel.bytes >= 24_576)
      assert.ok(byId.attachments.bytes >= 4_096)
      assert.ok(byId.browserCache.bytes >= 4_096)
      // `other` must exclude nested `work` and `jevModel` directories!
      assert.ok(byId.other.bytes < 16_384, 'other must not double-count workData/jevModel, got ' + byId.other.bytes)
      assert.equal(report.reclaimableFiles, 3)
      assert.ok(report.reclaimableBytes >= 20_480)

      const cleaned = await service.clearCache()
      assert.equal(invalidated, 1)
      assert.equal(cleaned.removedCount, 3)
      assert.ok(cleaned.freedBytes >= 20_480)
      assert.equal(cleaned.report.reclaimableFiles, 0)
      assert.equal(existsSync(join(workDir, DESKTOP.files.workUsageCache)), false)
      assert.equal(existsSync(join(workDir, 'codex' + DESKTOP.files.workModelCacheSuffix)), false)
      assert.equal(existsSync(join(workDir, DESKTOP.files.workStore)), true, 'workspace.sqlite must never be deleted')
      assert.equal(existsSync(join(memoriesDir, DESKTOP.files.workMemoryFiles.index)), true, 'MEMORY.md must never be deleted')
      assert.equal(existsSync(join(outsideDir, 'huge.bin')), true, 'outside symlink target must never be touched')

      // Verify Workbench RPC integration through openWorkspace.
      const st = workspace.handle({ type: 'storage', requestId: 'req-1', input: { action: 'status' } })
      assert.equal(st.ok, true)
      assert.equal(st.data.report.reclaimableFiles, 0)

      const rescanned = await workspace.handle({ type: 'storage', requestId: 'req-2', input: { action: 'scan', force: true } })
      assert.equal(rescanned.ok, true)
      assert.ok(rescanned.data.report.totalBytes > 0)

      const bad = workspace.handle({ type: 'storage', requestId: 'req-3', input: { action: 'deleteAll' } })
      assert.equal(bad.ok, false)
    } finally {
      await workspace.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('companion HTTP /desktop/storage serves scan & clearCache with CSRF guard and renders storage section on settings page', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-storage-http-'))
  const host = await startPageServer({ homeRoot: root, dshRunning: false })
  try {
    const base = `http://127.0.0.1:${host.port}`
    const workDir = join(root, DESKTOP.dataDir, DESKTOP.files.workDirectory)
    mkdirSync(workDir, { recursive: true })
    writeSized(join(workDir, 'codex' + DESKTOP.files.workModelCacheSuffix), 8_192)

    const settingsHtml = await (await fetch(`${base}${DESKTOP.routes.settingsPage}`)).text()
    assert.match(settingsHtml, /desktop-storage-section/)
    assert.ok(settingsHtml.includes(DESKTOP.routes.storage))

    const scanRes = await fetch(`${base}${DESKTOP.routes.storage}?refresh=1`)
    assert.equal(scanRes.status, 200)
    const scanBody = await scanRes.json()
    assert.equal(scanBody.ok, true)
    assert.ok(scanBody.report.reclaimableBytes >= 8_192)

    // Cross-origin POST must be rejected with 403.
    const csrfRes = await fetch(`${base}${DESKTOP.routes.storage}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ action: 'clearCache' }),
    })
    assert.equal(csrfRes.status, 403)

    // Same-origin POST clears cache cleanly.
    const cleanRes = await fetch(`${base}${DESKTOP.routes.storage}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ action: 'clearCache' }),
    })
    assert.equal(cleanRes.status, 200)
    const cleanBody = await cleanRes.json()
    assert.equal(cleanBody.ok, true)
    assert.equal(cleanBody.removedCount, 1)
    assert.equal(cleanBody.report.reclaimableFiles, 0)
  } finally {
    await host.close()
    rmSync(root, { recursive: true, force: true })
  }
})
