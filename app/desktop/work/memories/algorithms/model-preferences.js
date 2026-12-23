import { redactSecrets } from './redact.js'

export function validModelPreferences(value) {
  if (!Array.isArray(value)) return false
  const fields = new Set(['role', 'title', 'providerId', 'model', 'effort', 'whenToUse'])
  return value.every(item => item && typeof item === 'object' && !Array.isArray(item) &&
    Object.keys(item).every(key => fields.has(key)) &&
    ['role', 'title', 'providerId'].every(key => typeof item[key] === 'string') &&
    ['model', 'effort', 'whenToUse'].every(key => !Object.hasOwn(item, key) || typeof item[key] === 'string'))
}

export function cleanModelPreferences(value) {
  return value.map(item => {
    const clean = value => redactSecrets(value)
    const role = clean(item.role)
    return { role, id: role, title: clean(item.title), providerId: clean(item.providerId),
      model: clean(item.model ?? ''), effort: clean(item.effort ?? ''), whenToUse: clean(item.whenToUse ?? '') }
  })
}
