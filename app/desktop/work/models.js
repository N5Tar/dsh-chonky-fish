import { DESKTOP } from '../../../core/contracts/spec.js'
import { providers } from './manifest.js'
import { readModelCache, writeModelCache } from './model-cache.js'
import { stripVTControlCharacters } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agyModelOutput, launchCli, providerCommand } from './cli.js'
import { Connection, isEffort, isToken } from './protocol/rpc.js'

export { isEffort }

const limits = DESKTOP.work

export function isModelId(value) {
  return typeof value === 'string' && value.length <= limits.maxRequestIdChars &&
    /^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/.test(value)
}

// Keep the CLI's order, with a single entry per actual invocation ID. Only
// these bounded fields may travel over the native bridge.
function add(models, id, name, isDefault) {
  if (models.size >= limits.maxModelsPerProvider || !isModelId(id) || models.has(id)) return
  if (!name) name = id
  if (!isToken(name) || name.length > limits.maxModelNameChars || !name.trim()) return
  if (/claude[\s_.:/-]*code/i.test(id + ' ' + name)) return
  const model = { id, name: name.trim(), ...(isDefault === true && { isDefault: true }) }
  models.set(id, model)
  return model
}

function codexEfforts(model, levels, defaultEffort) {
  if (!Array.isArray(levels) || levels.length > limits.maxModelsPerProvider) return
  const efforts = [...new Set(levels.filter(isEffort))]
  if (efforts.length) model.efforts = efforts
  if (efforts.includes(defaultEffort)) model.defaultEffort = defaultEffort
}

export async function codexModels(rpc) {
  const { initializeCodex } = await import('./protocol/codex.js')
  await initializeCodex(rpc)
  return readCodexModels(rpc)
}

export async function readCodexModels(rpc) {
  const models = new Map(), seen = new Set()
  let cursor
  do {
    const page = await rpc.setup('model/list', {
      includeHidden: false, limit: limits.maxModelsPerProvider, ...(cursor && { cursor }),
    })
    if (!Array.isArray(page.data)) throw new Error()
    for (const item of page.data) {
      if (!item || item.hidden || item.available === false || item.isAvailable === false) continue
      const model = add(models, item.model ?? item.id, item.displayName, item.isDefault)
      const options = item.supportedReasoningEfforts
      if (!model || !Array.isArray(options) || options.length > limits.maxModelsPerProvider) continue
      codexEfforts(model, options.map(option => option?.reasoningEffort), item.defaultReasoningEffort)
    }
    cursor = page.nextCursor
    if (!cursor || models.size >= limits.maxModelsPerProvider) break
    if (typeof cursor !== 'string' || seen.has(cursor) || seen.size >= limits.maxModelsPerProvider) throw new Error()
    seen.add(cursor)
  } while (cursor)
  return [...models.values()]
}

export function agyModels(output) {
  const models = new Map()
  for (const line of output.split(/\r?\n/)) {
    const fields = line.split('\t')
    if (fields.length === 2 && fields[1]) add(models, fields[0], fields[1])
    if (models.size >= limits.maxModelsPerProvider) break
  }
  return agyFamilies(models)
}

function agyFamilies(models) {
  // Keep the exact invocation ID for ACP and saved threads. Both fields must
  // agree on a thought level: Orchestrator (Neon) is a model, not an effort.
  for (const model of models.values()) {
    const suffix = model.name.match(/^(.+?)\s+\((minimal|low|medium|high|xhigh|max)\)$/i)
    if (!suffix) continue
    const effort = suffix[2].toLowerCase()
    if (!model.id.endsWith('-' + effort)) continue
    const familyId = model.id.slice(0, -effort.length - 1)
    if (!isModelId(familyId) || models.has(familyId)) continue
    Object.assign(model, { familyId, familyName: suffix[1], effort })
  }
  return [...models.values()]
}

// A listing has no project, thread, prompt or account-login operation.
export function cursorModels(output) {
  const models = new Map()
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const raw = line.trim()
    const row = raw.replace(/ \((?:current(?:, default)?|default)\)$/, '')
    const match = /^([\w./:-]+)(?: - (.+))?$/.exec(row)
    if (match && (match[2] || raw !== row || match[1] === 'auto' || match[1].includes('-'))) {
      add(models, match[1], match[2], raw.endsWith('default)'))
    }
  }
  return [...models.values()]
}

export function grokModels(output) {
  const models = new Map()
  for (const match of output.matchAll(/^\s*([*-])\s+([\w./:-]+)(?:\s+\(default\))?\s*$/gm)) {
    add(models, match[2], match[2], match[1] === '*')
  }
  return [...models.values()]
}

// ACP exposes the DSH menu on session/new. Discovery must not create
// stray sessions in the user's harness or invoke project configuration.
async function discoverDsh(signal, runtime) {
  const { dshModels } = await import('./protocol/agy.js')
  const cwd = await mkdtemp(join(tmpdir(), 'fish-dsh-'))
  let cli
  try {
    cli = launchCli('dsh', cwd, signal, undefined, { binaryPath: runtime?.binaryPath, env: { DSH_HOME: cwd } })
    const result = await new Connection({ provider: 'dsh', cwd, child: cli.child, signal }).run(async rpc => {
      const hello = await rpc.setup('initialize', { protocolVersion: 1, clientCapabilities: {} })
      if (hello.protocolVersion !== 1) throw new Error()
      const session = await rpc.setup('session/new', { cwd, mcpServers: [] })
      const models = new Map()
      for (const row of dshModels(session)) add(models, row.id, row.name, row.isDefault)
      return { models: [...models.values()] }
    })
    if (!result.models?.length) throw new Error()
    return result.models
  } finally {
    await cli?.close()
    await rm(cwd, { recursive: true, force: true })
  }
}

export async function listModels(provider, parentSignal, runtime) {
  const timeout = AbortSignal.timeout(limits.modelListTimeoutMs)
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout
  if (provider === 'agy') return agyModels(await agyModelOutput(signal, runtime))
  if (provider === 'dsh') return discoverDsh(signal, runtime)
  if (provider === 'cursor') return cursorModels(await providerCommand(provider, runtime, 'models', signal))
  if (provider === 'grok') return grokModels(await providerCommand(provider, runtime, 'models', signal))
  if (provider !== 'codex') throw new Error()
  const cli = launchCli(provider, '/', signal, undefined, runtime)
  try {
    const result = await new Connection({ provider, child: cli.child, signal }).run(async rpc =>
      ({ models: await codexModels(rpc) }))
    if (!result.models) throw new Error()
    return result.models
  } finally {
    await cli.close()
  }
}

// Apply the same field whitelist and limits on both sides of the disk cache.
// Derive agy families from verified invocation IDs and names, never cached aliases.
function catalogRows(name, rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > limits.maxModelsPerProvider) return
  const models = new Map()
  for (const item of rows) {
    if (typeof item?.name !== 'string' || !item.name) return
    const model = add(models, item.id, item.name, item.isDefault)
    if (!model) return
    if (name === 'codex') codexEfforts(model, item.efforts, item.defaultEffort)
  }
  return name === 'agy' ? agyFamilies(models) : [...models.values()]
}

export function createModelCatalog(health, { directory, load = listModels, names = Object.keys(providers), driver = id => id, generation = () => undefined } = {}) {
  const cache = new Map(), pending = new Map()
  const lifetime = new AbortController()

  function entryFor(name) {
    if (!cache.has(name)) {
      const models = catalogRows(driver(name), readModelCache(directory, name, generation(name)))
      cache.set(name, models ? { models, modelsStatus: 'ready' } : { models: [], modelsStatus: 'idle' })
    }
    return cache.get(name)
  }

  function inspect(name) {
    const info = health(name)
    // CLI availability controls refresh, not visibility of the last good list.
    const entry = !lifetime.signal.aborted && entryFor(name)
    return { ...info, models: entry?.models ?? [], modelsStatus: entry?.modelsStatus ?? 'idle',
      ...(entry?.modelError && { modelError: entry.modelError }) }
  }

  // Opening the picker fills only cold groups. Refresh is deliberate, so a
  // missing or failed CLI cannot force rediscovery of its cached sibling.
  function refreshModels(onChange, onlyMissing = false, ids = names, discover = load) {
    if (lifetime.signal.aborted) return
    for (const name of ids) {
      if (pending.has(name) || !health(name).available) continue
      const entry = entryFor(name)
      if (onlyMissing && entry.modelsStatus !== 'idle') continue
      const previous = entry.models
      cache.set(name, { models: previous, modelsStatus: 'loading' })
      const request = (async () => {
        const rows = await discover(name, lifetime.signal)
        if (lifetime.signal.aborted) return
        if (!health(name).available) throw new Error()
        const models = catalogRows(driver(name), rows)
        if (!models) throw new Error()
        writeModelCache(directory, name, models, generation(name))
        cache.set(name, { models, modelsStatus: 'ready' })
      })().catch(() => {
        // Never pass through diagnostics, URLs, or partial CLI output.
        cache.set(name, { models: previous, modelsStatus: 'error', modelError: previous.length
          ? '刷新失败，仍使用上次的模型列表。' : '无法读取模型，请检查登录和网络后重试。' })
      }).finally(() => {
        pending.delete(name)
        if (!lifetime.signal.aborted) onChange?.()
      })
      pending.set(name, request)
    }
  }

  return {
    inspect, refreshModels,
    async close() {
      lifetime.abort()
      await Promise.all(pending.values())
      cache.clear()
    },
  }
}
