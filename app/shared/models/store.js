/**
 * 模型厂商登记。只保存 OpenAI 兼容接口的接入参数和当前选中的默认模型，不发起请求。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

function readRawObject(file) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
    return { providers: [], activeId: '' }
  } catch {
    return { providers: [], activeId: '' }
  }
}

function cleanModelsList(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const item of list) {
    const id = typeof item === 'string' ? item.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out.slice(0, 200)
}

function clean(row, existingById) {
  if (!row || typeof row !== 'object') return null
  const name = typeof row.name === 'string' ? row.name.trim() : ''
  const baseUrl = typeof row.baseUrl === 'string' ? row.baseUrl.trim().replace(/\/$/, '') : ''
  const model = typeof row.model === 'string' ? row.model.trim() : ''
  const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : randomUUID()
  const prev = existingById?.get(id)
  let apiKey = typeof row.apiKey === 'string' ? row.apiKey.trim() : ''
  if (!apiKey && prev?.apiKey && row.clearKey !== true) {
    apiKey = prev.apiKey
  }
  if (!name || !baseUrl || !model) return null
  let url
  try { url = new URL(baseUrl) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const models = cleanModelsList(row.models !== undefined ? row.models : prev?.models)
  return { id, name, baseUrl, model, apiKey, ...(models.length ? { models } : {}) }
}

function writeAtomic(file, payload) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n')
  renameSync(tmp, file)
}

export function readModelsState(file) {
  const raw = readRawObject(file)
  const providers = (Array.isArray(raw.providers) ? raw.providers : []).map(row => clean(row)).filter(Boolean)
  const rawActive = typeof raw.activeId === 'string' ? raw.activeId.trim() : ''
  const activeId = providers.some(item => item.id === rawActive)
    ? rawActive
    : (providers[0]?.id || '')
  return { providers, activeId }
}

export function listProviders(file) {
  return readModelsState(file).providers
}

export function getActiveProvider(file) {
  const { providers, activeId } = readModelsState(file)
  return providers.find(item => item.id === activeId) || providers[0] || null
}

export function saveModelsState(file, { providers, activeId } = {}) {
  const current = readModelsState(file)
  const existingById = new Map(current.providers.map(item => [item.id, item]))
  const nextList = providers !== undefined
    ? (Array.isArray(providers) ? providers : []).map(row => clean(row, existingById)).filter(Boolean)
    : current.providers
  const candidateActive = typeof activeId === 'string' ? activeId.trim() : current.activeId
  const resolvedActive = nextList.some(item => item.id === candidateActive)
    ? candidateActive
    : (nextList[0]?.id || '')
  writeAtomic(file, { providers: nextList, activeId: resolvedActive })
  return { providers: nextList, activeId: resolvedActive }
}

export function saveProviders(file, providers) {
  return saveModelsState(file, { providers }).providers
}

export function maskApiKey(key) {
  const value = typeof key === 'string' ? key.trim() : ''
  if (!value) return ''
  if (value.length <= 8) return value.slice(0, 2) + '…' + value.slice(-2)
  return value.slice(0, 4) + '…' + value.slice(-4)
}

export function publicProvider(provider) {
  if (!provider) return null
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    model: provider.model,
    hasApiKey: Boolean(provider.apiKey),
    ...(provider.apiKey ? { apiKeyMask: maskApiKey(provider.apiKey) } : {}),
    ...(Array.isArray(provider.models) && provider.models.length ? { models: provider.models } : {}),
  }
}
