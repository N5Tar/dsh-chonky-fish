import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { DESKTOP } from '../../../../../core/contracts/spec.js'
import { parseTheme, readSnapshot, resolveTheme, selectTheme, portableTheme, variables } from '../algorithms/theme.js'

const spec = DESKTOP.appearance
const catalog = JSON.parse(readFileSync(new URL('../../../../../assets/themes/catalog.json', import.meta.url)))
const read = (state, published) => readSnapshot({ state, published }, catalog, spec)
const { builtin, state } = read()
const custom = crypto.randomUUID()

test('light and dark slots follow the system independently, with one global wallpaper override', () => {
  assert.equal(builtin.length, 5)
  const shared = selectTheme(state, builtin[2])
  assert.equal(shared.light, shared.dark)
  assert.equal(shared.light, builtin[2].id)
  const light = selectTheme(state, builtin[1], 'light')
  const both = selectTheme(light, builtin[4], 'dark')
  assert.equal(resolveTheme(both, builtin, false).asset, 'dafeiyu-armor')
  assert.equal(resolveTheme(both, builtin, true).asset, 'final-strike')
  assert.equal(resolveTheme({ ...both, wallpaper: 'none' }, builtin, false).asset, undefined)
  const fixed = read({ ...both, wallpaper: custom, mode: 'light' }).state
  assert.equal(resolveTheme(fixed, builtin, true).asset, custom)
  assert.equal(resolveTheme(fixed, builtin, true).colors.accent, builtin[1].light.accent)
  assert.deepEqual(read(JSON.parse(JSON.stringify(fixed))).state, fixed)
})

test('imported data never supplies executable styles or paths, corrupt preferences fall back', () => {
  const data = { name: '示例', appearance: 'light', canvas: '#fff123', accent: '#222333', asset: '/outside', css: 'url(https://example.org)' }
  const t = parseTheme(data, custom, null, spec)
  assert.equal(t.light.canvas, '#fff123')
  const t3 = parseTheme({ label: 'T3', appearance: 'light', colors: { canvas: '#fffabc', text: '#232323' },
    variants: { dark: { canvas: '#123abc' } } }, custom, null, spec)
  assert.equal(t3.dark.canvas, '#123abc')
  assert.equal(t3.light.ink, '#232323')
  assert.ok(!('asset' in t || 'css' in t))
  assert.equal(parseTheme({ name: 'bad', accent: 'url(x)' }, custom, null, spec), null)
  const clean = read({ ...state, custom: [null, t, t], dark: 'missing', wallpaper: '../../secret', fit: 'url(x)',
    tint: 'url(x)', blur: 900, mask: -80, glass: NaN, sidebar: '50%' }).state
  assert.deepEqual(clean, { ...state, custom: [t], blur: spec.maxBlur, mask: 0 })
  assert.deepEqual(read({ ...clean, version: -1 }).state, state)
})

test('export captures current palette, independent image and materials, with no generated styles', () => {
  const changed = { ...state, light: builtin[2].id, wallpaper: custom, blur: 8, fit: 'contain', x: 10, y: 90, card: 60 }
  const resolved = resolveTheme(changed, builtin, false)
  const exported = portableTheme(changed, resolved, spec)
  const parsed = parseTheme(exported, crypto.randomUUID(), exported.asset, spec)
  assert.deepEqual(parsed.light, builtin[2].light)
  assert.deepEqual(parsed.dark, builtin[2].dark)
  assert.equal(parsed.asset, custom)
  assert.equal(parsed.material.card, 60)
  const vars = variables(changed, resolved, 'test')
  assert.equal(vars['fish-position'], '10% 90%')
  assert.equal(vars['fish-blur'], '8px')
  assert.equal(vars['fish-fit'], 'contain')
  assert.equal(vars['fish-image'], 'url("test")')
})

test('published variants coexist with built-ins and invalid library entries are ignored', () => {
  const external = { ...catalog[0], name: '已发布的装甲', revision: 'aa1100' }
  const id = 'published-' + external.id
  const result = read({ ...state, light: id }, { [id]: external, '../bad': external })
  assert.equal(result.builtin.length, builtin.length + 1)
  const current = resolveTheme(result.state, result.builtin, false)
  assert.equal(current.theme.name, external.name)
  assert.equal(current.asset, id)
  assert.equal(current.theme.revision, external.revision)
})
