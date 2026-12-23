import { dirname, join, resolve } from 'node:path'
import { DESKTOP, HOME_DIR } from '../../../../core/contracts/spec.js'

const { files, work, appearance, storage: defaults } = DESKTOP

const categoryPalette = Object.freeze({
  worktrees: '#3b82f6',
  companion: '#8b5cf6',
  jevModel: '#10b981',
  scratch: '#f59e0b',
  workData: '#06b6d4',
  browserCache: '#ec4899',
  attachments: '#6366f1',
  appearance: '#14b8a6',
  other: '#94a3b8',
})

export const STORAGE_CATEGORY_ORDER = Object.freeze([
  'worktrees',
  'companion',
  'jevModel',
  'scratch',
  'workData',
  'browserCache',
  'attachments',
  'appearance',
  'other',
])

export function formatBytes(bytes = 0) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${Number(value.toFixed(digits))} ${units[unit]}`
}

function normalizePath(value, canonicalize) {
  if (typeof value !== 'string' || !value.trim()) return ''
  const resolved = resolve(value.trim())
  if (typeof canonicalize === 'function') {
    try { return canonicalize(resolved) || resolved } catch { return resolved }
  }
  return resolved
}

function uniquePaths(values, canonicalize) {
  const out = []
  const seen = new Set()
  for (const raw of values || []) {
    const p = normalizePath(raw, canonicalize)
    if (!p || seen.has(p)) continue
    seen.add(p)
    out.push(p)
  }
  return out
}

function isNested(parent, child) {
  if (!parent || !child || parent === child) return false
  const prefix = parent.endsWith('/') || parent.endsWith('\\') ? parent : parent + '/'
  const normParent = prefix.replaceAll('\\', '/')
  const normChild = child.replaceAll('\\', '/')
  return normChild.startsWith(normParent)
}

// Strict allowlist for safe, 100% rebuildable ChonkyFish cache/temporary files.
// Never matches workspace.sqlite, chat-session.json, memories/*.md, worktrees, or user data.
export function isSafeCacheFilename(name, scope = 'work') {
  if (typeof name !== 'string' || !name) return false
  if (scope === 'work') {
    if (name === files.workUsageCache ||
      name === `${files.workUsageCache}-wal` ||
      name === `${files.workUsageCache}-shm`) return true
    if (name.endsWith(files.workModelCacheSuffix) || name.includes(`${files.workModelCacheSuffix}.`)) return true
    if (name.endsWith('.tmp')) return true
    return false
  }
  if (scope === 'memories') {
    return name.startsWith(files.workMemoryFiles.temporaryPrefix) || name.endsWith('.tmp')
  }
  if (scope === 'desktop') {
    return name.endsWith('.tmp')
  }
  return false
}

// Build canonical, non-overlapping storage scan targets covering ONLY ChonkyFish's own data.
export function buildStoragePlan({
  desktopDir,
  homeRoot,
  sharedWithDsh = false,
  quickHome,
  appearanceDir,
  attachmentsDir,
  cacheDirs = [],
  canonicalize,
} = {}) {
  const desktop = normalizePath(desktopDir, canonicalize)
  const container = desktop ? dirname(desktop) : ''
  const companionPath = homeRoot ? normalizePath(join(homeRoot, HOME_DIR), canonicalize) : ''
  const worktreesPath = container ? normalizePath(join(container, files.worktrees), canonicalize) : ''
  const scratchPath = container ? normalizePath(join(container, files.workScratch), canonicalize) : ''
  const workDataPath = desktop ? normalizePath(join(desktop, files.workDirectory), canonicalize) : ''
  const jevBase = quickHome ? normalizePath(quickHome, canonicalize) : desktop
  const jevModelPath = jevBase ? normalizePath(join(jevBase, work.jevModel.directory), canonicalize) : ''
  const appearancePath = appearanceDir
    ? normalizePath(appearanceDir, canonicalize)
    : container ? normalizePath(join(container, 'appearance'), canonicalize) : ''
  const attachmentsPaths = uniquePaths(attachmentsDir ? [attachmentsDir] : [], canonicalize)
  const browserCachePaths = uniquePaths(cacheDirs, canonicalize)

  const definitions = [
    {
      id: 'worktrees',
      roots: worktreesPath ? [worktreesPath] : [],
      topChildren: true,
      manageSection: 'worktrees',
      color: categoryPalette.worktrees,
    },
    {
      id: 'companion',
      roots: companionPath ? [companionPath] : [],
      topChildren: true,
      sharedWithDsh: Boolean(sharedWithDsh),
      color: categoryPalette.companion,
    },
    {
      id: 'jevModel',
      roots: jevModelPath ? [jevModelPath] : [],
      topChildren: false,
      manageSection: 'quickDecision',
      color: categoryPalette.jevModel,
    },
    {
      id: 'scratch',
      roots: scratchPath ? [scratchPath] : [],
      topChildren: true,
      color: categoryPalette.scratch,
    },
    {
      id: 'workData',
      roots: workDataPath ? [workDataPath] : [],
      topChildren: true,
      manageSection: 'memories',
      cleanable: true,
      color: categoryPalette.workData,
    },
    {
      id: 'browserCache',
      roots: browserCachePaths,
      topChildren: false,
      color: categoryPalette.browserCache,
    },
    {
      id: 'attachments',
      roots: attachmentsPaths,
      topChildren: false,
      color: categoryPalette.attachments,
    },
    {
      id: 'appearance',
      roots: appearancePath ? [appearancePath] : [],
      topChildren: false,
      manageSection: 'appearance',
      color: categoryPalette.appearance,
    },
    {
      id: 'other',
      roots: desktop ? [desktop] : [],
      topChildren: false,
      color: categoryPalette.other,
    },
  ]

  // Deduplicate exact roots across categories (first category wins) and compute
  // excludeRoots so parent directories (like `other` = desktopDir) never double-count nested categories.
  const claimed = new Set()
  for (const cat of definitions) {
    cat.roots = cat.roots.filter(r => {
      if (claimed.has(r)) return false
      claimed.add(r)
      return true
    })
  }
  const allClaimed = [...claimed]
  for (const cat of definitions) {
    const exclude = []
    for (const root of cat.roots) {
      for (const candidate of allClaimed) {
        if (isNested(root, candidate)) exclude.push(candidate)
      }
    }
    cat.excludeRoots = [...new Set(exclude)]
  }

  return {
    desktopDir: desktop,
    workDataDir: workDataPath,
    memoriesDir: workDataPath ? join(workDataPath, files.workMemories) : '',
    sharedWithDsh: Boolean(sharedWithDsh),
    categories: definitions,
  }
}

export function buildSegmentedBar(categories, totalBytes, limits = defaults) {
  if (!totalBytes || totalBytes <= 0) return []
  const minPct = limits.barMinPercent ?? defaults.barMinPercent
  const maxSeg = limits.barMaxSegments ?? defaults.barMaxSegments
  const nonEmpty = categories.filter(c => c.bytes > 0)
  const segments = []
  let otherBytes = 0
  for (const item of nonEmpty) {
    const pct = (item.bytes / totalBytes) * 100
    if (segments.length < maxSeg && pct >= minPct && item.id !== 'other') {
      segments.push({
        id: item.id,
        bytes: item.bytes,
        percent: Number(pct.toFixed(1)),
        color: item.color || categoryPalette[item.id] || categoryPalette.other,
      })
    } else {
      otherBytes += item.bytes
    }
  }
  if (otherBytes > 0) {
    segments.push({
      id: 'other',
      bytes: otherBytes,
      percent: Number(((otherBytes / totalBytes) * 100).toFixed(1)),
      color: categoryPalette.other,
    })
  }
  return segments
}

export function aggregateStorageReport(scannedCategories, {
  sharedWithDsh = false,
  reclaimableBytes = 0,
  reclaimableFiles = 0,
  scannedAt = Date.now(),
  durationMs = 0,
  limits = defaults,
} = {}) {
  const list = (scannedCategories || []).map(item => ({
    id: item.id,
    bytes: Math.max(0, Number(item.bytes) || 0),
    files: Math.max(0, Number(item.files) || 0),
    exists: Boolean(item.exists),
    partial: Boolean(item.partial),
    sharedWithDsh: Boolean(item.sharedWithDsh),
    manageSection: item.manageSection || '',
    cleanable: Boolean(item.cleanable),
    color: item.color || categoryPalette[item.id] || categoryPalette.other,
    topItems: Array.isArray(item.topItems) ? item.topItems : [],
  }))
  const totalBytes = list.reduce((sum, item) => sum + item.bytes, 0)
  const totalFiles = list.reduce((sum, item) => sum + item.files, 0)
  list.sort((a, b) => b.bytes - a.bytes || STORAGE_CATEGORY_ORDER.indexOf(a.id) - STORAGE_CATEGORY_ORDER.indexOf(b.id))
  for (const item of list) {
    item.percent = totalBytes > 0 ? Number(((item.bytes / totalBytes) * 100).toFixed(1)) : 0
  }
  return {
    totalBytes,
    totalFiles,
    reclaimableBytes: Math.max(0, Number(reclaimableBytes) || 0),
    reclaimableFiles: Math.max(0, Number(reclaimableFiles) || 0),
    sharedWithDsh: Boolean(sharedWithDsh),
    partial: list.some(item => item.partial),
    scannedAt,
    durationMs: Math.max(0, Math.round(durationMs)),
    segments: buildSegmentedBar(list, totalBytes, limits),
    categories: list,
  }
}
