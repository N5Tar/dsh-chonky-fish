import { lstatSync, readdirSync, realpathSync, unlinkSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { aggregateStorageReport, buildStoragePlan, isSafeCacheFilename } from './algorithms/usage.js'

const limits = DESKTOP.storage

function canonicalize(path) {
  try { return realpathSync(path) } catch { return path }
}

function splitEnvPaths(value) {
  if (typeof value !== 'string' || !value.trim()) return []
  return value.split(delimiter).map(s => s.trim()).filter(Boolean)
}

export function resolveStorageRootsFromEnv(env = process.env) {
  const attachmentsDir = typeof env?.[limits.envAttachments] === 'string' ? env[limits.envAttachments].trim() : ''
  const cacheDirs = splitEnvPaths(env?.[limits.envCaches])
  return { attachmentsDir, cacheDirs }
}

export function createStorageService({
  desktopDir,
  homeRoot,
  sharedWithDsh = false,
  quickHome,
  appearanceDir,
  attachmentsDir,
  cacheDirs,
  env = process.env,
  onClearUsageCache,
  config = limits,
} = {}) {
  const fromEnv = resolveStorageRootsFromEnv(env)
  const effectiveAttachments = attachmentsDir ?? fromEnv.attachmentsDir
  const effectiveCaches = cacheDirs ?? fromEnv.cacheDirs

  let cached = null
  let active = null
  let closed = false

  function currentPlan() {
    return buildStoragePlan({
      desktopDir,
      homeRoot,
      sharedWithDsh,
      quickHome,
      appearanceDir,
      attachmentsDir: effectiveAttachments,
      cacheDirs: effectiveCaches,
      canonicalize,
    })
  }

  function status() {
    return {
      scanning: Boolean(active),
      report: cached,
    }
  }

  function cancel() {
    if (!active) return { cancelled: false, report: cached }
    const running = active
    active = null
    running.cancel()
    return { cancelled: true, report: cached }
  }

  function scan({ force = false } = {}) {
    if (closed) return Promise.reject(new Error('存储统计服务已关闭。'))
    const ttl = config.cacheTtlMs ?? limits.cacheTtlMs
    if (!force && cached && Date.now() - cached.scannedAt < ttl) {
      return Promise.resolve(cached)
    }
    if (active) {
      if (!force) return active.promise
      cancel()
    }

    const plan = currentPlan()
    let worker = null
    let settled = false
    const deferred = Promise.withResolvers()

    const finish = (ok, value) => {
      if (settled) return
      settled = true
      if (active?.promise === deferred.promise) active = null
      if (ok) deferred.resolve(value)
      else deferred.reject(value)
    }

    const job = {
      promise: deferred.promise,
      cancel() {
        const w = worker
        worker = null
        finish(false, Object.assign(new Error('已停止扫描。'), { cancelled: true }))
        w?.terminate().catch(() => {})
      },
    }
    active = job

    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), {
        execArgv: [],
        workerData: {
          plan,
          timeoutMs: config.scanTimeoutMs ?? limits.scanTimeoutMs,
          maxEntriesPerCategory: config.maxEntriesPerCategory ?? limits.maxEntriesPerCategory,
          topItems: config.topItems ?? limits.topItems,
        },
      })
    } catch (error) {
      finish(false, error)
      return deferred.promise
    }

    worker.once('message', msg => {
      worker = null
      if (!msg?.ok) {
        finish(false, new Error(msg?.error || '扫描磁盘占用失败。'))
        return
      }
      const report = aggregateStorageReport(msg.categories, {
        sharedWithDsh: plan.sharedWithDsh,
        reclaimableBytes: msg.reclaimableBytes,
        reclaimableFiles: msg.reclaimableFiles,
        scannedAt: msg.scannedAt,
        durationMs: msg.durationMs,
        limits: config,
      })
      cached = report
      finish(true, report)
    })
    worker.once('error', error => {
      worker = null
      finish(false, error)
    })
    worker.once('exit', code => {
      worker = null
      if (!settled) {
        finish(false, new Error(code ? '磁盘扫描进程异常退出。' : '已停止扫描。'))
      }
    })

    return deferred.promise
  }

  async function clearCache() {
    if (closed) throw new Error('存储统计服务已关闭。')
    cancel()
    if (typeof onClearUsageCache === 'function') {
      await onClearUsageCache()
    }
    const plan = currentPlan()
    const scopes = [
      [plan.workDataDir, 'work'],
      [plan.memoriesDir, 'memories'],
      [plan.desktopDir, 'desktop'],
    ]
    let freedBytes = 0
    let removedCount = 0
    for (const [dir, scope] of scopes) {
      if (!dir) continue
      let items
      try { items = readdirSync(dir, { withFileTypes: true }) } catch { continue }
      for (const item of items) {
        if (!item.isFile() || item.isSymbolicLink()) continue
        if (!isSafeCacheFilename(item.name, scope)) continue
        const full = join(dir, item.name)
        try {
          const st = lstatSync(full)
          if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) continue
          const fileBytes = (typeof st.blocks === 'number' && st.blocks > 0) ? st.blocks * 512 : Math.max(0, st.size || 0)
          unlinkSync(full)
          freedBytes += fileBytes
          removedCount += 1
        } catch { /* locked or vanished */ }
      }
    }
    cached = null
    const report = await scan({ force: true })
    return { freedBytes, removedCount, report }
  }

  async function close() {
    closed = true
    cancel()
  }

  return { status, scan, cancel, clearCache, close }
}
