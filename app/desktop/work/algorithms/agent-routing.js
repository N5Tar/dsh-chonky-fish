export const defaultAgentRoles = Object.freeze([
  Object.freeze({ id: 'coding', title: '主力编码', whenToUse: '复杂代码实现、重构、调试与测试修复' }),
  Object.freeze({ id: 'ui', title: 'UI 与前端', whenToUse: '界面设计、视觉布局、样式打磨与前端交互' }),
  Object.freeze({ id: 'review', title: '独立审查', whenToUse: '只读 Code Review、方案挑刺与边缘问题排查（优先选与当前主会话不同的可用 CLI）' }),
  Object.freeze({ id: 'fast', title: '快速检索', whenToUse: '批量读文件、资料整理与信息摘要' }),
])

export function normalizeAgentRole(role, { now, driverOf, resolveProvider, models, isEffort }) {
  if (!role || typeof role !== 'object' || Array.isArray(role)) return null
  const id = String(role.id ?? '').toLowerCase()
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) return null
  const text = value => typeof value === 'string' && value.isWellFormed() && !/[\x00-\x1f\x7f]/.test(value)
  if (!text(role.title) || !role.title.trim() || role.title.length > 80 ||
      !text(role.whenToUse) || role.whenToUse.length > 1000) return null
  if (typeof role.providerId !== 'string' || typeof role.model !== 'string' || typeof role.effort !== 'string') return null
  let providerId = role.providerId
  if (providerId) {
    const resolved = resolveProvider(providerId)
    if (!resolved) return null
    providerId = resolved
  }
  if (!providerId) return { id, title: role.title.trim(), providerId: '', model: '', effort: '',
    whenToUse: role.whenToUse.trim(), locked: role.locked === false || role.locked === 0 ? 0 : 1, updatedAt: now() }
  const driver = driverOf(providerId)
  const availableModels = models(providerId)
  const requested = typeof role.model === 'string' ? role.model : ''
  const model = availableModels.some(item => item.id === requested) ? requested : ''
  const effort = driver === 'codex' && model && typeof role.effort === 'string' && isEffort(role.effort) ? role.effort : ''
  return { id, title: role.title.trim(), providerId, model, effort, whenToUse: role.whenToUse.trim(),
    locked: role.locked === false || role.locked === 0 ? 0 : 1, updatedAt: now() }
}

export function mergeModelPreferences(existing, preferences, { normalize, maxRoles, now }) {
  const rows = new Map(existing.map(row => [row.id, row]))
  const desired = new Map()
  for (const preference of preferences) {
    const role = normalize(preference)
    if (!role) continue
    desired.set(role.id, role)
  }
  for (const [id, row] of rows) {
    if (row.locked) { desired.delete(id); continue }
    const next = desired.get(id)
    if (next) rows.set(id, { ...row, ...next, locked: 0 })
    else if (defaultAgentRoles.some(item => item.id === id)) {
      rows.set(id, { ...row, providerId: '', model: '', effort: '', locked: 0, updatedAt: now() })
    } else rows.delete(id)
    desired.delete(id)
  }
  for (const [id, role] of desired) {
    if (rows.size >= maxRoles) break
    rows.set(id, { ...role, locked: 0 })
  }
  return [...rows.values()]
}
