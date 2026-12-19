/**
 * 当 DSH 正在运行时，为桌面端提供零写入的实时只读视图（ABS、社交、感知事件）。
 * 绝不写 SQLite WAL、绝不启动 ABS 定时器、绝不拉起钉钉/Discord 连接。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ABS_HISTORY_INTENTS, actionSignals as describeActionSignals } from '../../core/modules/abs/actions.js'
import { createAbsClock } from '../../core/modules/abs/clock.js'
import { sanitizeAbsConfig } from '../../core/modules/abs/config.js'
import { createState, updateState } from '../../core/modules/abs/core.js'
import { nextAwakeTime, restWindow } from '../../core/modules/abs/rest.js'
import { publicConfig } from '../../core/modules/social/config.js'
import { createAbsActivitiesHttpHandler } from '../shared/adapters/abs/http.js'
import { createAbsActivityRepository } from '../shared/storage/abs/sqlite.js'

const READ_ONLY_ABS_REASON = 'DSH 正在运行并托管 ABS，桌面端当前为实时只读观察模式（关闭 DSH 并重启桌面端后自动接管控制）。'
const READ_ONLY_SOCIAL_REASON = 'DSH 正在运行并托管社交连接，桌面端当前为只读视图（关闭 DSH 并重启桌面端后可编辑连接）。'

function sendJson(response, request, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(request.method === 'HEAD' ? undefined : JSON.stringify(body))
}

async function readJsonBody(request, limit) {
  let bytes = 0
  const chunks = []
  for await (const chunk of request) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > limit) {
      const error = new Error('BODY_TOO_LARGE')
      error.status = 413
      throw error
    }
    chunks.push(Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

function readAbsDiskSnapshot(absDir, getConfig, now = Date.now) {
  const realNow = now()
  const cfg = sanitizeAbsConfig(getConfig())
  let state = null
  const snapshotPath = join(absDir, 'state.json')
  if (existsSync(snapshotPath)) {
    try { state = JSON.parse(readFileSync(snapshotPath, 'utf8')) } catch { state = null }
  }
  if (!state) state = createState(new Date(realNow).toISOString(), cfg)

  let records = []
  const auditPath = join(absDir, 'audit.jsonl')
  if (existsSync(auditPath)) {
    try {
      records = readFileSync(auditPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .slice(-200)
        .map(line => { try { return JSON.parse(line) } catch { return null } })
        .filter(Boolean)
    } catch {
      records = []
    }
  }

  const clock = createAbsClock({
    realNow: () => realNow,
    snapshot: state.clock ?? null,
    initialVirtualMs: Math.max(realNow, Date.parse(state.updatedAt || 0) || realNow),
    scale: cfg.timeScale,
  })
  const virtualNow = clock.now()
  const wait = state.mode === 'off' || !state.nextWakeAt ? null : clock.delayUntil(Date.parse(state.nextWakeAt))
  const target = wait === null || !Number.isFinite(wait) || realNow + wait > 8640000000000000
    ? null
    : nextAwakeTime(realNow + Math.ceil(wait), cfg.restHours)
  const clockView = {
    timeScale: clock.timeScale,
    realNow: new Date(realNow).toISOString(),
    virtualNow: new Date(virtualNow).toISOString(),
    paused: clock.timeScale === 0,
    rest: restWindow(realNow, cfg.restHours),
    realWaitMs: target === null ? null : target - realNow,
    nextWakeRealAt: target === null ? null : new Date(target).toISOString(),
  }
  return { state: { ...state, config: cfg, clockView }, records, cfg, realNow }
}

export function createReadOnlyAbsHandlers({ resources, DatabaseSync, maxBodyBytes = 16384, now = Date.now }) {
  function withActivityRepo(fn) {
    if (!existsSync(resources.paths.absActivityDatabase)) return null
    const repo = createAbsActivityRepository({
      dbPath: resources.paths.absActivityDatabase,
      DatabaseSync,
      readOnly: true,
    })
    try { return fn(repo) } finally { repo.close() }
  }

  function inspectSnapshot() {
    const { state, records, cfg, realNow } = readAbsDiskSnapshot(resources.paths.abs, () => resources.getConfig().abs, now)
    let actionSignals = []
    try {
      const lastEnqueued = withActivityRepo(repo =>
        Object.fromEntries(ABS_HISTORY_INTENTS.map(intent => [intent, repo.lastEnqueued(intent)])),
      ) || Object.fromEntries(ABS_HISTORY_INTENTS.map(intent => [intent, null]))
      actionSignals = describeActionSignals({ now: realNow, lastEnqueued }, cfg.actionPolicy)
    } catch {
      actionSignals = []
    }
    return { state: { ...state, actionSignals }, records }
  }

  const readOnlyActivitiesService = {
    activities(query) {
      const result = withActivityRepo(repo => repo.query(query))
      if (result) return { ...result, readOnly: true, hostOwner: 'dsh' }
      const from = query.from
      const to = query.to
      return {
        readOnly: true,
        hostOwner: 'dsh',
        window: { from, to, requestedTo: to, timeZone: 'Asia/Shanghai', coverageStart: null, coverageEnd: null, observedThrough: null, runtimeWindows: [], coveredMs: 0, gaps: [], complete: false },
        summary: { episodes: 0, opportunities: 0, totalWakes: 0, notStarted: 0, verified: 0, failed: 0, noAction: 0, unknown: 0, actionSelections: { total: 0, byIntent: {}, byStatus: {} } },
        episodes: [],
        page: { limit: query.limit ?? 100, total: 0, hasMore: false, snapshotAt: query.snapshotAt, snapshotSeq: 0, outcome: query.outcome ?? null, nextCursor: null },
      }
    },
    annotateActivity() {
      throw new Error('ABS_HOSTED_BY_DSH')
    },
  }

  const baseActivitiesHandler = createAbsActivitiesHttpHandler({
    service: readOnlyActivitiesService,
    maxBodyBytes,
    now,
  })

  const absHandler = async (request, response) => {
    try {
      if (request.method === 'GET' || request.method === 'HEAD') {
        const { state, records } = inspectSnapshot()
        return sendJson(response, request, 200, {
          ok: true,
          readOnly: true,
          hostOwner: 'dsh',
          readOnlyReason: READ_ONLY_ABS_REASON,
          state,
          environment: {
            ownerSession: { available: false, reason: 'dsh-host-active' },
            search: { available: true },
          },
          records: records.slice(-100),
        })
      }
      if (request.method !== 'POST') {
        return sendJson(response, request, 405, { ok: false, error: 'ABS_METHOD_NOT_ALLOWED' })
      }
      let input
      try { input = await readJsonBody(request, maxBodyBytes) } catch (error) {
        return sendJson(response, request, error.status || 400, { ok: false, error: error.status === 413 ? 'ABS_BODY_TOO_LARGE' : 'ABS_INVALID_JSON' })
      }
      if (input?.action === 'export') {
        const { records } = inspectSnapshot()
        return sendJson(response, request, 200, {
          ok: true,
          result: {
            format: 'jsonl',
            scope: 'recent-bounded-audit',
            content: records.map(row => JSON.stringify(row)).join('\n') + '\n',
          },
        })
      }
      if (input?.action === 'replay') {
        if (typeof input.hours !== 'number' || !Number.isFinite(input.hours) || input.hours < 0 || input.hours > 720) {
          return sendJson(response, request, 409, { ok: false, error: 'ABS_INVALID_REPLAY_HOURS' })
        }
        const { state } = inspectSnapshot()
        const snapshot = structuredClone(state)
        const config = sanitizeAbsConfig(snapshot.config)
        const at = new Date(Date.parse(snapshot.clockView?.virtualNow ?? snapshot.updatedAt) + input.hours * 3600000).toISOString()
        updateState(snapshot, at, config)
        return sendJson(response, request, 200, { ok: true, result: { isolated: true, at, drives: snapshot.drives } })
      }
      return sendJson(response, request, 409, {
        ok: false,
        error: 'ABS_HOSTED_BY_DSH',
        reason: READ_ONLY_ABS_REASON,
      })
    } catch (error) {
      return sendJson(response, request, 500, { ok: false, error: String(error?.message ?? error) })
    }
  }

  const absActivitiesHandler = async (request, response) => {
    if (request.method === 'POST') {
      return sendJson(response, request, 409, {
        ok: false,
        error: 'ABS_HOSTED_BY_DSH',
        reason: READ_ONLY_ABS_REASON,
      })
    }
    return baseActivitiesHandler(request, response)
  }

  return { absHandler, absActivitiesHandler }
}

export function createReadOnlySocialHandler({ paths }) {
  return async (request, response) => {
    if (request.method === 'GET' || request.method === 'HEAD') {
      let rawConfig = { version: 1, connections: [] }
      let configError = null
      if (existsSync(paths.socialConfig)) {
        try { rawConfig = JSON.parse(readFileSync(paths.socialConfig, 'utf8')) }
        catch (error) { configError = String(error?.message ?? error) }
      }
      let safeConfig = { version: 1, connections: [] }
      try { safeConfig = publicConfig(rawConfig) } catch { safeConfig = { version: 1, connections: [] } }
      let identities = []
      if (existsSync(paths.socialIdentities)) {
        try {
          const parsed = JSON.parse(readFileSync(paths.socialIdentities, 'utf8'))
          if (Array.isArray(parsed?.identities)) identities = parsed.identities
          else if (parsed && typeof parsed === 'object') identities = Object.values(parsed)
        } catch { identities = [] }
      }
      const connections = (safeConfig.connections || []).map(conn => ({
        id: conn.id,
        platform: conn.platform,
        provider: conn.provider,
        status: 'hosted-by-dsh',
        reason: 'DSH_HOST_ACTIVE',
        config: conn,
      }))
      return sendJson(response, request, 200, {
        ok: true,
        readOnly: true,
        hostOwner: 'dsh',
        readOnlyReason: READ_ONLY_SOCIAL_REASON,
        connections,
        notices: [],
        inferenceOnArrival: false,
        ...(configError ? { configError } : {}),
        config: safeConfig,
        identities,
        bridge: { available: false, reason: 'DSH_HOST_ACTIVE' },
      })
    }
    if (request.method !== 'POST') {
      return sendJson(response, request, 405, { ok: false, error: 'SOCIAL_METHOD_NOT_ALLOWED' })
    }
    return sendJson(response, request, 409, {
      ok: false,
      error: 'SOCIAL_HOSTED_BY_DSH',
      reason: READ_ONLY_SOCIAL_REASON,
    })
  }
}
