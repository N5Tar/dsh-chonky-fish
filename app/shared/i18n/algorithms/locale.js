// Pure locale resolution and message formatting helpers (shared by Node & browser).
export const LOCALE_OPTIONS = Object.freeze(['system', 'zh-CN', 'en'])
export const SUPPORTED_LOCALES = Object.freeze(['zh-CN', 'en'])

export function isLocalePreference(value) {
  return typeof value === 'string' && LOCALE_OPTIONS.includes(value)
}

export function resolveLocale(preference, systemLocale = 'zh-CN') {
  if (preference === 'zh-CN' || preference === 'en') return preference
  const raw = String(systemLocale || '').trim().toLowerCase()
  return raw.startsWith('zh') ? 'zh-CN' : 'en'
}

export function formatTemplate(template, params) {
  if (!params || typeof template !== 'string') return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) =>
    Object.hasOwn(params, key) && params[key] != null ? String(params[key]) : match)
}

export function extractPlaceholders(template) {
  if (typeof template !== 'string') return []
  const names = new Set()
  for (const match of template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) names.add(match[1])
  return [...names].sort()
}
