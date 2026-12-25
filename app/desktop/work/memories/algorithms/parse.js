import { redactSecrets } from './redact.js'
import { validModelPreferences } from './model-preferences.js'

const invalid = '记忆模型返回的 JSON 格式无效。'

function stripJsonFence(text) {
  const trimmed = String(text ?? '').trim()
  const match = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?```$/i.exec(trimmed)
  return match ? match[1].trim() : trimmed
}

function objectWithKeys(text, keys) {
  let value
  try { value = JSON.parse(stripJsonFence(text)) } catch { throw new Error(invalid) }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    throw new Error(invalid)
  }
  return value
}

function clean(value) {
  if (typeof value !== 'string') throw new Error(invalid)
  return redactSecrets(value.replace(/\0/g, '').replace(/\r\n?/g, '\n')).trim()
}

export function truncateUtf8(text, maxBytes) {
  let bytes = 0, end = 0
  for (const character of text) {
    bytes += Buffer.byteLength(character)
    if (bytes > maxBytes) break
    end += character.length
  }
  return text.slice(0, end)
}

export function parseStage1(text, { maxSummaryBytes, maxRawMemoryBytes, maxSlugChars }) {
  const value = objectWithKeys(text, ['rollout_summary', 'rollout_slug', 'raw_memory'])
  const rolloutSummary = truncateUtf8(clean(value.rollout_summary), maxSummaryBytes).trimEnd()
  const rawMemory = truncateUtf8(clean(value.raw_memory), maxRawMemoryBytes).trimEnd()
  const slug = clean(value.rollout_slug)
  if (!rolloutSummary && !rawMemory && !slug) return { rolloutSummary, rawMemory, rolloutSlug: '', noOp: true }
  if (!rolloutSummary && !rawMemory) throw new Error(invalid)

  const rolloutSlug = slug.replaceAll('[REDACTED_SECRET]', '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, maxSlugChars).replace(/-+$/, '') || 'memory'
  return { rolloutSummary, rawMemory, rolloutSlug, noOp: false }
}

export function parseStage2(text, { maxMemoryMdBytes, maxSummaryMdBytes }) {
  let value
  try { value = JSON.parse(stripJsonFence(text)) } catch { throw new Error(invalid) }
  const keys = ['noOp', 'memoryMd', 'memorySummaryMd']
  const optional = ['modelPreferences', 'roleHandbooks']
  const allowed = new Set([...keys, ...optional])
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length < 3 || Object.keys(value).length > 5 || Object.keys(value).some(key => !allowed.has(key)) ||
      keys.some(key => !Object.hasOwn(value, key)) ||
      (Object.hasOwn(value, 'modelPreferences') && !validModelPreferences(value.modelPreferences)) ||
      (Object.hasOwn(value, 'roleHandbooks') && (!Array.isArray(value.roleHandbooks) || value.roleHandbooks.some(item =>
        !item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !['roleId', 'projectId', 'topic', 'evidence'].includes(key)) ||
        ['roleId', 'projectId', 'topic', 'evidence'].some(key => typeof item[key] !== 'string' || !item[key].trim()) ||
        !/^[a-z0-9][a-z0-9-]{0,47}$/.test(item.topic))))) throw new Error(invalid)
  const { noOp, memoryMd: index, memorySummaryMd: summary, modelPreferences, roleHandbooks } = value
  const memoryMd = truncateUtf8(clean(index), maxMemoryMdBytes).trimEnd()
  const memorySummaryMd = truncateUtf8(clean(summary), maxSummaryMdBytes).trimEnd()
  if (typeof noOp !== 'boolean' || (noOp ? memoryMd || memorySummaryMd : !memoryMd || !memorySummaryMd)) {
    throw new Error(invalid)
  }
  return { noOp, memoryMd, memorySummaryMd,
    ...(Object.hasOwn(value, 'modelPreferences') && { modelPreferences }),
    ...(Object.hasOwn(value, 'roleHandbooks') && { roleHandbooks: roleHandbooks.map(item => ({
      roleId: clean(item.roleId), projectId: clean(item.projectId), topic: clean(item.topic), evidence: clean(item.evidence),
    })) }) }
}
