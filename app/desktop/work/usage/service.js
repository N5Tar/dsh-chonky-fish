import { Worker } from 'node:worker_threads'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { providerNames } from '../algorithms/provider-settings.js'
import { validPrices } from '../algorithms/usage-settings.js'
import { usageStart } from './algorithms/history.js'
import { cursorHistory, hasCursorAccess } from './cursor.js'
import { readLimits } from './limits.js'
import { home } from '../provider-credentials.js'
import { usedPercent } from './algorithms/limits.js'

const { files, work } = DESKTOP
const config = work.usage
function directories(driver, runtime) {
  const paths = files.usageSources
  if (driver === 'agy') {
    const configured = runtime.env.ANTIGRAVITY_DATA_DIR ?? process.env.ANTIGRAVITY_DATA_DIR
    const roots = configured?.split(',').map(s => s.trim().replace(/^~\//, homedir() + '/')).filter(isAbsolute)
    return (roots?.length ? roots : paths.agy.map(d => join(homedir(),d))).map(dir => {
      const child = join(dir, paths.conversations)
      return existsSync(child) ? child : dir
    })
  }
  if (driver === 'codex') {
    const dir = runtime.homePath || home(runtime, 'CODEX_HOME', files.codexHome)
    return [join(dir,paths.sessions),join(dir,paths.archived)]
  }
  const dir = driver === 'dsh' ? home(runtime,'DSH_HOME',files.dshHome) : home(runtime,'GROK_HOME',files.grokHome)
  return [join(dir,paths.sessions)]
}

export function usageService(directory, { readQuota = readLimits, clock = Date.now } = {}) {
  let worker, serial = 0, closed = false
  const jobs = new Map(), cached = new Map(), controller = new AbortController()
  function history(entries, options) {
    if (!worker) {
      const active = worker = new Worker(new URL('./worker.js', import.meta.url), {
        execArgv: [], workerData: directory && join(directory, files.workDirectory, files.workUsageCache),
      })
      active.on('message', ({ token, data }) => {
        const job = jobs.get(token)
        if (data) job?.resolve(data)
        else job?.reject(new Error())
        jobs.delete(token)
      })
      active.on('error', () => {})
      active.once('exit', () => {
        if (worker !== active) return
        worker = null
        for (const job of jobs.values()) job.reject(new Error())
        jobs.clear()
      })
    }
    const token = ++serial
    return new Promise((resolve, reject) => {
      jobs.set(token, { resolve, reject })
      worker.postMessage({ entries, options, token })
    })
  }
  const summaries = new Map()
  let epoch = 0
  function quota(id, driver, runtime, force) {
    const previous = cached.get(id)
    if (previous?.pending || (!force && previous && clock() < previous.next)) return previous.pending || previous.value
    const abort = new AbortController()
    const signal = AbortSignal.any([controller.signal,abort.signal,AbortSignal.timeout(config.timeoutMs)])
    const entry = { abort, value: previous?.value }
    cached.set(id, entry)
    entry.pending = Promise.resolve().then(() => readQuota(driver, runtime(id), signal))
      .then(data => ({ ...data, checked: clock() }))
      .catch(() => ({ ...entry.value, notice: entry.value?.checked ? '更新失败，仍显示上次查询结果。' : '查询失败，请检查登录和网络后重试。' }))
      .then(value => {
        entry.value = value
        entry.next = clock() + config.limitsRefreshMs
        entry.pending = null
        return value
      })
    return entry.pending
  }

  async function query({ mode, days, prices = {}, refresh, instance, provisional }, configs, runtime) {
    if (closed || !['index','limits','history'].includes(mode) || !config.periods.includes(days) || !validPrices(prices, work.maxModelNameChars)) throw new Error()
    const now = clock(), entries = [], providers = [], remote = []
    for (const c of configs) {
      const { id, driver } = c
      if (instance && instance !== id) continue
      const info = { id, driver, name: c.name || providerNames[driver], color: c.color, access: c.usageAccess, plugin: c.plugin }
      providers.push(info)
      if (!info.access || !info.plugin) continue
      if (mode === 'history') {
        const options = runtime(id)
        if (driver === 'cursor') {
          if (hasCursorAccess(options)) remote.push({ id, driver, generation:c.generation })
          else info.notice = 'Cursor 历史用量需要在提供方环境变量中配置 CURSOR_API_KEY。'
        } else entries.push({ id, driver, generation:c.generation, dirs: directories(driver, options) })
        continue
      }
      const prior = cached.get(id)
      if (mode === 'index') {
        Object.assign(info, prior?.value, { pending: !prior || !!prior.pending || now >= prior.next })
        continue
      }
      if (!c.available && driver !== 'dsh' && driver !== 'cursor') { info.notice = c.reason || '执行器暂不可用'; continue }
      entries.push(Promise.resolve(quota(id, driver, runtime, refresh)).then(result => Object.assign(info,result)))
    }
    if (mode !== 'history') {
      await Promise.all(entries)
      return { providers, now }
    }
    // A period is shared by the cost and token tabs. Coalesce work even when
    // the original dialog closes, and keep the last answer during refresh.
    const scope = JSON.stringify([entries, remote, prices, usageStart(now, days)])
    let record = summaries.get(days)
    if (!record || record.scope !== scope) {
      record = { scope }
      summaries.set(days,record)
    }
    const current = epoch
    const opts = { days, now, prices, scope }
    if (provisional && !record.data && !record.task && directory && !remote.length) {
      record.saved ??= history([], { ...opts, saved:true }).catch(() => ({ miss:true }))
      const data = await record.saved
      if (!data.miss) record.data ??= data
    }
    if (current !== epoch || closed) throw new Error()
    if (provisional && record.data && !refresh) {
      const refreshing = !!record.task || !!record.data.refreshing || now - record.time >= config.refreshMs
      return { providers, ...record.data, refreshing }
    }
    const read = async (partial = false) => {
      const warnings = []
      const sources = partial ? [] : await Promise.all(remote.map(async ({ id,driver }) => {
        const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(config.timeoutMs)])
        try { return { id,driver,records:await cursorHistory(runtime(id), usageStart(now,days), now, signal) } }
        catch { warnings.push(id); return { id,driver,records:[] } }
      }))
      if (current !== epoch || closed) throw new Error()
      const data = await history(entries, { ...opts, remote:sources, partial:partial || !!remote.length })
      return { ...data, warnings:[...data.warnings,...warnings], refreshing:partial }
    }
    if (!record.task && (!record.data || record.data.refreshing || refresh || now - record.time >= config.refreshMs)) {
      const partial = !!(provisional && remote.length && entries.length && !record.data && !refresh)
      record.task = read(partial).then(data => {
        record.time = clock()
        return record.data = data
      }).finally(() => { record.task = null })
    }
    const data = await (record.task ?? record.data)
    if (current !== epoch || closed) throw new Error()
    if (!provisional && data.refreshing) return query({mode,days,prices,instance}, configs, runtime)
    return { providers, ...data }
  }
  return {
    query,
    usedPercent: id => usedPercent(cached.get(id)?.value?.windows),
    invalidate(id) {
      epoch++
      summaries.clear()
      for (const [key,entry] of cached) if (!id || id === key) {
        entry.abort.abort()
        cached.delete(key)
      }
      worker?.postMessage({clear:true})
    },
    async resetCache() {
      epoch++
      summaries.clear()
      const active = worker
      worker = null
      for (const job of jobs.values()) job.reject(new Error())
      jobs.clear()
      await active?.terminate()
    },
    async close() { closed = true; controller.abort(); await worker?.terminate() },
  }
}
