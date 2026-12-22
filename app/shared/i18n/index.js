import zhCN from './messages/zh-CN.js'
import en from './messages/en.js'
import { formatTemplate, resolveLocale } from './algorithms/locale.js'

export { isLocalePreference, resolveLocale, formatTemplate, extractPlaceholders, LOCALE_OPTIONS, SUPPORTED_LOCALES } from './algorithms/locale.js'

export const dictionaries = Object.freeze({
  'zh-CN': zhCN,
  en,
})

export function createI18n(locale = 'zh-CN') {
  const active = resolveLocale(locale, 'zh-CN')
  const primary = dictionaries[active] || zhCN
  function t(key, params) {
    const raw = Object.hasOwn(primary, key) ? primary[key]
      : Object.hasOwn(zhCN, key) ? zhCN[key] : key
    return formatTemplate(raw, params)
  }
  return Object.freeze({
    locale: active,
    t,
    has: key => Object.hasOwn(primary, key) || Object.hasOwn(zhCN, key),
  })
}
