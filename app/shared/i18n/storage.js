import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { isLocalePreference, resolveLocale } from './algorithms/locale.js'

export function detectSystemLocale() {
  const hostLocale = process.env.CHONKYFISH_SYSTEM_LOCALE || ''
  if (hostLocale && !/^(c|posix)(\.|$)/i.test(hostLocale)) return hostLocale
  const envLocale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || ''
  if (envLocale && !/^(c|posix)(\.|$)/i.test(envLocale)) return envLocale
  return DESKTOP.locale.fallback
}

export function readLocalePreference(file) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && isLocalePreference(raw.locale)) {
      return raw.locale
    }
  } catch { /* missing or malformed: fall back to default */ }
  return DESKTOP.locale.defaultPreference
}

export function writeLocalePreference(file, locale) {
  if (!isLocalePreference(locale)) throw new Error('Invalid locale preference: ' + String(locale))
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  writeFileSync(tmp, JSON.stringify({ version: 1, locale }) + '\n')
  renameSync(tmp, file)
  return locale
}

export function readResolvedLocale(file, systemLocale = detectSystemLocale()) {
  const locale = readLocalePreference(file)
  return { locale, resolvedLocale: resolveLocale(locale, systemLocale) }
}
