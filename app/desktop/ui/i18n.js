import { useEffect, useState } from 'react'
import { createI18n, resolveLocale } from '../../shared/i18n/index.js'

let active = createI18n('zh-CN')
const listeners = new Set()

export function currentLocale() {
  return active.locale
}

export function t(key, params) {
  return active.t(key, params)
}

export function applyI18n(root = document) {
  if (!root?.querySelectorAll) return
  for (const el of root.querySelectorAll('[data-i18n]')) {
    const text = active.t(el.dataset.i18n)
    if (el.dataset.i18nTarget === 'text-node') {
      const node = [...el.childNodes].find(n => n.nodeType === 3 && /\S/.test(n.data))
      if (node) node.data = text
      else el.append(text)
    } else el.textContent = text
  }
  for (const el of root.querySelectorAll('[data-i18n-aria]')) {
    el.setAttribute('aria-label', active.t(el.dataset.i18nAria))
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    el.title = active.t(el.dataset.i18nTitle)
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    el.placeholder = active.t(el.dataset.i18nPlaceholder)
  }
  for (const el of root.querySelectorAll('[data-i18n-tooltip]')) {
    el.dataset.linkTooltip = active.t(el.dataset.i18nTooltip)
  }
}

export function syncLocale(state) {
  // Keep synthetic test fixtures without locale fields pinned to zh-CN.
  const next = state?.resolvedLocale
    ? resolveLocale(state.resolvedLocale, 'zh-CN')
    : state?.locale
      ? resolveLocale(state.locale, typeof navigator !== 'undefined' ? navigator.language : 'zh-CN')
      : 'zh-CN'
  if (next === active.locale) return false
  active = createI18n(next)
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next
    document.title = active.t('app.title')
    applyI18n(document)
    document.dispatchEvent(new CustomEvent('fish-locale-change', { detail: { locale: next } }))
  }
  for (const fn of listeners) fn(next)
  return true
}

export function onLocaleChange(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useLocale() {
  const [locale, set] = useState(active.locale)
  useEffect(() => onLocaleChange(set), [])
  return locale
}
