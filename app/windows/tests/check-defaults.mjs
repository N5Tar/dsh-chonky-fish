/** Compare with a clean checkout with its own dependencies. No Mac SDK is required for this contract check. */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL, fileURLToPath } from 'node:url'

async function defaults(root) {
  const load = path => import(pathToFileURL(join(root, path)))
  const { DESKTOP } = await load('core/contracts/spec.js')
  const { desktopPlugins } = await load('app/desktop/modules/index.js')
  const { petBuildConfig } = await load('app/macos/native-plugin-config.mjs')
  const { createPluginHost } = await load('app/desktop/plugin-host.js')
  const dir = mkdtempSync(join(tmpdir(), 'cf-defaults-'))
  const host = (name, data) => {
    const directory = join(dir, name)
    mkdirSync(directory)
    const path = join(directory, DESKTOP.files.pluginState)
    if (data) writeFileSync(path, data)
    const instance = createPluginHost({ directory, definitions: desktopPlugins, readOnly: false })
    const selected = instance.catalog.plugins.map(p => [p.id, p.enabled, p.version, p.requires, p.permissions])
    const selection = name === 'corrupt' ? null : JSON.parse(readFileSync(path, 'utf8')).selection
    return { selected, selection, planned: [...instance.planned] }
  }
  try {
    const fresh = host('fresh')
    const selection = { ...fresh.selection, 'work.browser': false, 'work.codex': false }
    delete selection['work.cua']
    const upgrade = host('upgrade', JSON.stringify({ selection, revision: 'fixture', schema: DESKTOP.plugins.preCuaSchema }))
    assert.equal(upgrade.selection['work.codex'], false)
    const corrupt = host('corrupt', '{')
    assert.deepEqual(corrupt.planned, ['desktop.plugins'])
    const config = petBuildConfig().split('\n').filter(line => !/^#define CHONKYFISH_(NODE|PAGE_SERVER|WORK_SERVER) /.test(line))
    return { fresh, upgrade, corrupt, config }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const root = fileURLToPath(new URL('../../../', import.meta.url))
if (!process.argv[2] || resolve(process.argv[2]) === resolve(root)) throw new Error('请指定独立的基线检出目录')
const original = await defaults(resolve(process.argv[2]))
const now = await defaults(root)
assert.deepEqual(now, original)
console.log('Default desktop catalog (' + now.fresh.selected.length + '), grants, upgrade, recovery and Mac build configuration match baseline.')
