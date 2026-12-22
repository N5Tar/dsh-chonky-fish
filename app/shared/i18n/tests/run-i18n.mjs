import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createI18n, dictionaries, extractPlaceholders, isLocalePreference, resolveLocale } from '../index.js'
import { readLocalePreference, readResolvedLocale, writeLocalePreference } from '../storage.js'

test('resolveLocale resolves explicit and system locales cleanly', () => {
  assert.equal(resolveLocale('zh-CN', 'en-US'), 'zh-CN')
  assert.equal(resolveLocale('en', 'zh-CN'), 'en')
  assert.equal(resolveLocale('system', 'zh-Hans-CN'), 'zh-CN')
  assert.equal(resolveLocale('system', 'zh_TW.UTF-8'), 'zh-CN')
  assert.equal(resolveLocale('system', 'en-US'), 'en')
  assert.equal(resolveLocale('system', 'ja-JP'), 'en')
  assert.equal(resolveLocale('invalid', 'zh-CN'), 'zh-CN')
  assert.equal(isLocalePreference('system'), true)
  assert.equal(isLocalePreference('zh-CN'), true)
  assert.equal(isLocalePreference('en'), true)
  assert.equal(isLocalePreference('fr'), false)
})

test('zh-CN and en dictionaries have identical keys and placeholder sets', () => {
  const zhKeys = Object.keys(dictionaries['zh-CN']).sort()
  const enKeys = Object.keys(dictionaries.en).sort()
  assert.deepEqual(enKeys, zhKeys, 'zh-CN and en keys must stay 100% aligned')
  for (const key of zhKeys) {
    const zh = dictionaries['zh-CN'][key]
    const en = dictionaries.en[key]
    assert.equal(typeof zh, 'string', `zh-CN.${key} must be string`)
    assert.equal(typeof en, 'string', `en.${key} must be string`)
    assert.ok(zh.length > 0, `zh-CN.${key} must not be empty`)
    if (key !== 'draft.suffix') assert.ok(en.length > 0, `en.${key} must not be empty`)
    assert.deepEqual(extractPlaceholders(en), extractPlaceholders(zh), `placeholders mismatch on ${key}`)
  }
})

test('createI18n formats parameters and falls back safely', () => {
  const zh = createI18n('zh-CN')
  const en = createI18n('en')
  assert.equal(zh.t('settings.worktrees.cleanSelectedCount', { count: 3 }), '清理所选（3）')
  assert.equal(en.t('settings.worktrees.cleanSelectedCount', { count: 3 }), 'Clean selected (3)')
  assert.equal(en.t('nonexistent.key'), 'nonexistent.key')
})

test('locale storage persists atomically and falls back on missing or corrupt files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-locale-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'locale.json')
  assert.equal(readLocalePreference(file), 'system')
  assert.deepEqual(readResolvedLocale(file, 'en-US'), { locale: 'system', resolvedLocale: 'en' })
  writeLocalePreference(file, 'en')
  assert.equal(readLocalePreference(file), 'en')
  assert.deepEqual(readResolvedLocale(file, 'zh-CN'), { locale: 'en', resolvedLocale: 'en' })
  writeFileSync(file, '{broken')
  assert.equal(readLocalePreference(file), 'system')
  writeFileSync(file, JSON.stringify({ version: 1, locale: 'klingon' }))
  assert.equal(readLocalePreference(file), 'system')
})
