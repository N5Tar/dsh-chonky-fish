/** Host-only control plane. There is deliberately no HTTP mutation endpoint. */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DESKTOP } from '../../core/contracts/spec.js'

const policy = DESKTOP.plugins
const grant = entry => createHash('sha256').update(JSON.stringify([
  entry.id, entry.version, policy.api, [...entry.permissions].sort(),
])).digest('hex')

/** SQLite's OS lock is released even on SIGKILL. This file never touches shared DSH data. */
export function acquireDesktopLock(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(directory, DESKTOP.files.pluginLock))
  try {
    db.exec('BEGIN IMMEDIATE')
    return () => db.close()
  } catch (cause) {
    db.close()
    throw new Error('另一桌面宿主正在使用此目录', { cause })
  }
}

export function planPlugins(definitions) {
  const byId = new Map()
  const claims = new Set()
  const paths = [DESKTOP.routes.page, DESKTOP.routes.runtime, DESKTOP.routes.hostStatus].map(path => ({ path, kind: 'exact' }))
  for (const entry of definitions) {
    if (entry.api !== policy.api || !/^\d+\.\d+\.\d+$/.test(entry.version) || !entry.id || byId.has(entry.id)
        || typeof entry.start !== 'function' || ![entry.permissions, entry.views, entry.requires].every(Array.isArray)) {
      throw new Error(`插件清单无效或重复：${entry.id}`)
    }
    if (entry.follows && (!entry.required || !entry.requires.includes(entry.follows))) {
      throw new Error('附属插件必须依赖其授权所有者 ' + entry.id)
    }
    if (entry.required && !entry.recovery && !entry.follows) {
      throw new Error('必需插件缺少授权所有者 ' + entry.id)
    }
    byId.set(entry.id, entry)
    for (const route of entry.paths || []) {
      if (!route.path?.startsWith('/') || !['prefix', 'exact'].includes(route.kind)
          || paths.some(other => other.path === route.path
            || (other.kind === 'prefix' && route.path.startsWith(other.path))
            || (route.kind === 'prefix' && other.path.startsWith(route.path)))) {
        throw new Error('插件路由冲突或无效 ' + route.path)
      }
      paths.push(route)
    }
    const keys = [...entry.views.map(v => 'view:' + v), ...(entry.tools || []).map(t => 'tool:' + t)]
    if (entry.native) keys.push('native:' + entry.native)
    if (entry.toolPrefix) keys.push('prefix:' + entry.toolPrefix)
    for (const key of keys) {
      if (claims.has(key)) throw new Error(`插件贡献归属重复：${key}`)
      claims.add(key)
    }
  }
  const sorted = [], seen = new Set(), visiting = new Set()
  function visit(id) {
    if (seen.has(id)) return
    if (visiting.has(id)) throw new Error(`插件循环依赖：${id}`)
    visiting.add(id)
    const entry = byId.get(id)
    if (entry) {
      for (const dependency of entry.requires) visit(dependency)
      sorted.push(entry)
    }
    visiting.delete(id)
    seen.add(id)
  }
  for (const id of byId.keys()) visit(id)
  function dependsOn(entry, owner) {
    return entry?.requires.some(id => id === owner || dependsOn(byId.get(id), owner))
  }
  for (const entry of sorted) {
    if (entry.defaultWith && (!entry.defaultEnabled || entry.required ||
        !byId.has(entry.defaultWith) || !dependsOn(entry, entry.defaultWith))) {
      throw new Error('默认启用组必须属于插件依赖 ' + entry.id)
    }
  }
  return sorted
}

// The original host never stored grants for mandatory children of the workbench.
// Only migrate an intact, enabled parent. A saved optional false is an opt-out.
function upgradeLegacySelection(selection, entries) {
  const owners = new Set(entries.map(entry => entry.defaultWith).filter(Boolean))
  for (const owner of entries) {
    if (!owners.has(owner.id) || !owner.defaultEnabled || selection[owner.id] !== grant(owner)) continue
    const children = entries.filter(child => child.follows === owner.id || child.defaultWith === owner.id)
    if (children.some(child => child.follows && selection[child.id])) continue
    for (const child of children) {
      if (child.defaultEnabled && (child.follows || !Object.hasOwn(selection, child.id))) {
        selection[child.id] = grant(child)
      }
    }
  }
}

function readSelection(file, entries) {
  if (!existsSync(file)) {
    const selection = Object.fromEntries(entries.map(entry => [entry.id, entry.defaultEnabled ? grant(entry) : false]))
    return { selection, revision: randomUUID(), save: true }
  }
  try {
    const { schema, revision, selection } = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof revision !== 'string' || !revision ||
        !selection || typeof selection !== 'object' || Array.isArray(selection) ||
        Object.values(selection).some(value => value !== false &&
          (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)))) throw new Error()
    // Retiring a contribution must not grant its permissions to another plugin.
    const retired = policy.retiredIds.filter(id => Object.hasOwn(selection, id))
    for (const id of retired) delete selection[id]
    // Only the desktop host under its exclusive lock may upgrade the file.
    if (schema === policy.legacySchema && entries.length) {
      upgradeLegacySelection(selection, entries)
      return { selection, revision: randomUUID(), save: true }
    }
    if ([policy.preComposerSchema, policy.preDetailsSchema, policy.preAppearanceSchema, policy.preTerminalSchema,
      policy.preUsageSchema, policy.preProvidersSchema, policy.preBackgroundSchema, policy.preCleanupSchema,
      policy.preIssuesSchema, policy.preMcpSchema, policy.preCuaSchema, policy.preTasksSchema].includes(schema) && entries.length) {
      // Only default newly introduced contributions under an intact owner.
      // Never recreate a lost grant, replace a stale fingerprint or undo an opt-out.
      for (const entry of entries) {
        if (!(entry.introducedAfter >= schema) || !entry.defaultWith || !entry.defaultEnabled ||
            Object.hasOwn(selection, entry.id)) continue
        const owner = entries.find(item => item.id === entry.defaultWith)
        if (owner && granted(selection, owner, entries)) selection[entry.id] = grant(entry)
      }
      return { selection, revision: randomUUID(), save: true }
    }
    if (schema !== policy.schema) throw new Error()
    if (entries.length && retired.length) return { selection, revision: randomUUID(), save: true }
    return { selection, revision }
  } catch {
    // Fail closed. Never reconstruct sensitive grants from defaults after corruption.
    return { selection: {}, revision: randomUUID(), recovery: true }
  }
}

// Both sides of a mandatory attachment must bind, regardless of launch order.
export function activationRequirements(entry, definitions) {
  return [...entry.requires, ...definitions.filter(child => child.follows === entry.id).map(child => child.id)]
}

// The child only receives factories bound at launch. External dependencies
// (e.g. the avatar) are resolved by the desktop host before this handoff.
export function createPluginGrantReader(directory, definitions, activated) {
  const file = join(directory, DESKTOP.files.pluginState)
  const local = new Set(definitions.map(entry => entry.id))
  const bindings = definitions.filter(entry => activated.has(entry.id)).map(entry => ({
    id: entry.id, fingerprint: grant(entry),
    requires: activationRequirements(entry, definitions).filter(id => local.has(id)),
  }))
  let last, allowed
  return entry => {
    if (!activated.has(entry.id)) return false
    // The host replaces this file atomically. Avoid parsing it and hashing
    // every manifest for each provider on each streamed work snapshot.
    let info
    try { info = statSync(file, { bigint: true }) } catch { return false }
    const key = [info.dev, info.ino, info.ctimeNs, info.size].join(':')
    if (last !== key) {
      const { selection } = readSelection(file, [])
      allowed = new Set(bindings.filter(b => selection[b.id] === b.fingerprint).map(b => b.id))
      let previous
      do {
        previous = allowed.size
        for (const binding of bindings) {
          if (binding.requires.some(id => !allowed.has(id))) allowed.delete(binding.id)
        }
      } while (previous !== allowed.size)
      last = key
    }
    return allowed.has(entry.id)
  }
}

// The parent's approval is a set of versioned permission fingerprints. Store
// them atomically. A changed mandatory contribution invalidates the whole set.
function granted(selection, entry, definitions) {
  return selection[entry.id] === grant(entry) && definitions.every(child =>
    child.follows !== entry.id || granted(selection, child, definitions))
}

export function createPluginHost({ definitions, directory, readOnly, logger, recoveryReason }) {
  const entries = planPlugins(definitions)
  const file = join(directory, DESKTOP.files.pluginState)
  const state = readSelection(file, entries)
  function persist(selection, revision) {
    const tmp = `${file}.${revision}.tmp`
    try {
      writeFileSync(tmp, JSON.stringify({ schema: policy.schema, revision, selection }),
        { flag: 'wx', mode: 0o600, flush: true })
      renameSync(tmp, file)
    } finally { rmSync(tmp, { force: true }) }
  }
  if (state.save) persist(state.selection, state.revision)
  const active = new Map(), disposers = new Map(), lifetimes = new Set()
  const catalog = { active: [], revision: state.revision, plugins: [] }
  const rows = new Map()
  const selected = entry => (entry.required && entry.recovery) ||
    ((!entry.follows || rows.get(entry.follows)?.enabled) && granted(state.selection, entry, entries))
  function contributions(id) {
    const included = new Set([id])
    const result = []
    for (const entry of entries) {
      if (included.has(entry.follows) || (entry.defaultWith === id && !Object.hasOwn(state.selection, entry.id) &&
          entry.requires.every(key => included.has(key) || rows.get(key)?.enabled))) {
        included.add(entry.id)
        result.push(entry)
      }
    }
    return result
  }
  function updateOffers() {
    for (const row of rows.values()) {
      row.includes = row.enabled || row.required ? [] : contributions(row.id)
        .map(({ id, title, version, permissions }) => ({ id, title, version, permissions }))
    }
  }
  for (const entry of entries) {
    const { id, title, group, permissions, version, requires, views, required } = entry
    const enabled = selected(entry)
    const row = { id, title, group, native: entry.native, follows: entry.follows, permissions, version, requires, views, required, enabled, status: 'disabled' }
    if (!enabled && state.recovery) row.error = '启用记录损坏，需重新授权'
    else if (!enabled && !entry.follows && state.selection[id]) row.error = '插件版本或权限变化，需重新授权'
    rows.set(id, row)
    catalog.plugins.push(row)
  }
  updateOffers()
  const planned = new Set()
  for (const entry of entries) {
    if ((!state.recovery || entry.recovery) && selected(entry) && !(readOnly && entry.writeOnly)
        && entry.requires.every(key => planned.has(key))) planned.add(entry.id)
  }
  const original = new Map(catalog.plugins.map(row => [row.id, row.enabled]))
  function setEnabled({ id, enabled, revision }) {
    if (!started || draining) throw new Error('插件宿主未就绪')
    const row = rows.get(id)
    if (!row || row.required || typeof enabled !== 'boolean') throw new Error('无效插件或不可修改')
    if (revision !== catalog.revision) throw new Error('插件状态已变更，请刷新后重试')
    if (enabled && !row.requires.every(key => rows.get(key)?.enabled)) throw new Error('请先启用所需插件')
    if (enabled === row.enabled) return catalog.revision
    const next = { ...state.selection, [id]: enabled ? grant(row) : false }
    if (enabled) for (const child of contributions(id)) next[child.id] = grant(child)
    const nextRevision = randomUUID()
    persist(next, nextRevision)
    state.selection = next
    catalog.revision = nextRevision
    for (const entry of entries) {
      const item = rows.get(entry.id)
      item.enabled = selected(entry)
      if (item.enabled && item.status === 'disabled') delete item.error
      item.pendingRestart = item.enabled !== original.get(entry.id)
    }
    updateOffers()
    return nextRevision
  }

  async function dispose(stack) {
    while (stack.length) {
      try { await stack.pop()() } catch (error) { logger?.warn?.('插件清理失败', error) }
    }
  }
  let started = false, draining = false
  function beginDrain() {
    draining = true
    for (const lifetime of lifetimes) lifetime.abort()
  }
  async function start(context) {
    if (started || draining) throw new Error('桌面插件宿主不可重复启动')
    started = true
    for (const entry of entries) {
      const row = rows.get(entry.id)
      if (!row.enabled) continue
      const missing = entry.requires.find(key => !active.has(key))
      if (((recoveryReason || state.recovery) && !entry.recovery) || missing || (readOnly && entry.writeOnly)) {
        row.status = 'blocked'
        row.error = recoveryReason || (state.recovery && '启用记录损坏，需重新授权') || (missing ? `依赖不可用：${rows.get(missing)?.title || missing}` : '由 DSH 托管，当前不可用')
        continue
      }
      const lifetime = new AbortController()
      const stack = new Set()
      const track = release => {
        if (typeof release !== 'function') throw new TypeError('缺少清理函数')
        const once = () => {
          if (stack.delete(once)) return release()
        }
        stack.add(once)
        return once
      }
      const rollback = async () => {
        lifetime.abort()
        lifetimes.delete(lifetime)
        await dispose([...stack])
      }
      lifetimes.add(lifetime)
      try {
        const api = await entry.start({ ...context, track, active, entry, signal: lifetime.signal }) || {}
        if (api.close) track(() => api.close())
        active.set(entry.id, api)
        catalog.active.push(entry.id)
        row.status = readOnly && !entry.local ? 'readonly' : 'active'
        disposers.set(entry.id, async () => {
          active.delete(entry.id)
          disposers.delete(entry.id)
          catalog.active = [...active.keys()]
          await rollback()
        })
      } catch (error) {
        await rollback()
        row.status = 'failed'
        row.error = '加载失败，请检查本机环境后重启'
        logger?.warn?.(`[desktop] ${entry.id}`, error)
        if (entry.recovery) throw error
      }
    }
  }
  // 服务可能要等所有注册完成才能启动。屏障释放后、发布原生清单前撤销失败项及其必需下游。
  async function settle() {
    for (const [id, api] of active) {
      try {
        await api.ready
        const failure = api.getFailure?.()
        if (failure) throw failure
      } catch (error) {
        const revoked = new Set([id])
        for (const entry of entries) {
          if (entry.requires.some(dep => revoked.has(dep))) revoked.add(entry.id)
        }
        for (const key of [...revoked].reverse()) {
          if (!active.has(key)) continue
          const row = rows.get(key)
          row.status = key === id ? 'failed' : 'blocked'
          row.error = key === id ? '启动失败，请检查本机环境后重启' : '依赖启动失败：' + rows.get(id).title
          await disposers.get(key)()
        }
        logger?.warn?.('[desktop] ' + id, error)
      }
    }
  }

  let closing
  return { start, settle, active, catalog, setEnabled, beginDrain,
    needsData: entries.some(entry => !entry.local && planned.has(entry.id)),
    planned,
    layout: new Set(entries.filter(entry => entry.layout && planned.has(entry.id)).map(entry => entry.layout)),
    freeze(reason) { recoveryReason = reason },
    close() {
      beginDrain()
      return closing ??= dispose([...disposers.values()])
    },
  }
}
