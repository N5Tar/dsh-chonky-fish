import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { isSafeCacheFilename } from './algorithms/usage.js'

const limits = DESKTOP.storage

function diskBytes(stat) {
  // Prefer actual allocated disk blocks on POSIX (matches du / sparse files); fall back to logical size.
  if (typeof stat.blocks === 'number' && Number.isFinite(stat.blocks) && stat.blocks >= 0) {
    if (stat.blocks > 0 || stat.size === 0) return stat.blocks * 512
  }
  return Math.max(0, stat.size || 0)
}

async function scanTree(root, { excludeSet, seenInodes, deadline, maxEntries }) {
  let bytes = 0
  let files = 0
  let entries = 0
  let partial = false
  let exists = false

  let rootStat
  try {
    rootStat = await lstat(root)
    exists = true
  } catch {
    return { bytes: 0, files: 0, exists: false, partial: false, entries: 0 }
  }
  if (rootStat.isSymbolicLink()) {
    return { bytes: 0, files: 0, exists: true, partial: false, entries: 1 }
  }
  if (rootStat.isFile()) {
    const key = rootStat.nlink > 1 ? `${rootStat.dev}:${rootStat.ino}` : ''
    if (!key || !seenInodes.has(key)) {
      if (key) seenInodes.add(key)
      bytes += diskBytes(rootStat)
      files += 1
    }
    return { bytes, files, exists: true, partial: false, entries: 1 }
  }
  if (!rootStat.isDirectory()) {
    return { bytes: 0, files: 0, exists: true, partial: false, entries: 1 }
  }

  const stack = [root]
  while (stack.length) {
    if (Date.now() >= deadline || entries >= maxEntries) {
      partial = true
      break
    }
    const current = stack.pop()
    if (excludeSet.has(current)) continue
    let items
    try {
      items = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of items) {
      if (Date.now() >= deadline || entries >= maxEntries) {
        partial = true
        break
      }
      entries++
      const full = join(current, dirent.name)
      if (excludeSet.has(full)) continue
      if (dirent.isSymbolicLink()) continue
      if (dirent.isDirectory()) {
        stack.push(full)
        continue
      }
      if (!dirent.isFile()) continue
      let st
      try { st = await lstat(full) } catch { continue }
      if (!st.isFile() || st.isSymbolicLink()) continue
      const key = st.nlink > 1 ? `${st.dev}:${st.ino}` : ''
      if (key) {
        if (seenInodes.has(key)) continue
        seenInodes.add(key)
      }
      bytes += diskBytes(st)
      files += 1
    }
  }
  return { bytes, files, exists, partial, entries }
}

async function scanCategory(category, seenInodes, deadline, maxEntries, topLimit) {
  const excludeSet = new Set(category.excludeRoots || [])
  let totalBytes = 0
  let totalFiles = 0
  let anyExists = false
  let partial = false
  const topCandidates = []

  for (const root of category.roots || []) {
    if (Date.now() >= deadline) { partial = true; break }
    let rootStat
    try { rootStat = await lstat(root) } catch { continue }
    anyExists = true
    if (rootStat.isSymbolicLink()) continue

    if (category.topChildren && rootStat.isDirectory()) {
      let children
      try { children = await readdir(root, { withFileTypes: true }) } catch { continue }
      let remaining = maxEntries
      for (const child of children) {
        if (Date.now() >= deadline || remaining <= 0) { partial = true; break }
        const childPath = join(root, child.name)
        if (excludeSet.has(childPath) || child.isSymbolicLink()) continue
        const sub = await scanTree(childPath, { excludeSet, seenInodes, deadline, maxEntries: remaining })
        remaining = Math.max(0, remaining - sub.entries)
        totalBytes += sub.bytes
        totalFiles += sub.files
        if (sub.partial) partial = true
        if (sub.bytes > 0) {
          topCandidates.push({ name: child.name, bytes: sub.bytes, files: sub.files, isDirectory: child.isDirectory() })
        }
      }
    } else {
      const res = await scanTree(root, { excludeSet, seenInodes, deadline, maxEntries })
      totalBytes += res.bytes
      totalFiles += res.files
      if (res.partial) partial = true
    }
  }

  topCandidates.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
  return {
    id: category.id,
    bytes: totalBytes,
    files: totalFiles,
    exists: anyExists,
    partial,
    sharedWithDsh: Boolean(category.sharedWithDsh),
    manageSection: category.manageSection || '',
    cleanable: Boolean(category.cleanable),
    color: category.color,
    topItems: topCandidates.slice(0, topLimit),
  }
}

async function measureReclaimable(plan) {
  let bytes = 0
  let files = 0
  const scopes = [
    [plan.workDataDir, 'work'],
    [plan.memoriesDir, 'memories'],
    [plan.desktopDir, 'desktop'],
  ]
  for (const [dir, scope] of scopes) {
    if (!dir) continue
    let items
    try { items = await readdir(dir, { withFileTypes: true }) } catch { continue }
    for (const item of items) {
      if (!item.isFile() || item.isSymbolicLink()) continue
      if (!isSafeCacheFilename(item.name, scope)) continue
      try {
        const st = await lstat(join(dir, item.name))
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) continue
        bytes += diskBytes(st)
        files += 1
      } catch { /* vanished */ }
    }
  }
  return { reclaimableBytes: bytes, reclaimableFiles: files }
}

async function run() {
  const { plan, timeoutMs, maxEntriesPerCategory, topItems } = workerData
  const started = Date.now()
  const deadline = started + Math.max(1000, timeoutMs || limits.scanTimeoutMs)
  const maxEntries = Math.max(1000, maxEntriesPerCategory || limits.maxEntriesPerCategory)
  const topLimit = Math.max(1, topItems || limits.topItems)
  const seenInodes = new Set()
  const categories = []
  // Scan lighter categories before large trees (e.g. worktrees) so a huge repo tree
  // never starves smaller categories of the shared scan deadline budget.
  const scanPriority = ['other', 'appearance', 'attachments', 'browserCache', 'workData', 'jevModel', 'scratch', 'companion', 'worktrees']
  const ordered = [...(plan.categories || [])].sort((a, b) => {
    const ai = scanPriority.indexOf(a.id)
    const bi = scanPriority.indexOf(b.id)
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi)
  })
  for (const category of ordered) {
    categories.push(await scanCategory(category, seenInodes, deadline, maxEntries, topLimit))
  }
  const reclaimable = await measureReclaimable(plan)
  parentPort.postMessage({
    ok: true,
    categories,
    ...reclaimable,
    scannedAt: Date.now(),
    durationMs: Date.now() - started,
  })
}

run().catch(error => {
  parentPort.postMessage({ ok: false, error: error?.message || 'storage scan failed' })
})
