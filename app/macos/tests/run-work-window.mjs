/** Real WKWebViews and separate Node children. The folder picker, confirmation and focus are simulated. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { startPageServer } from '../../desktop/page-server.js'
import { desktopPlugins } from '../../desktop/modules/index.js'
import { petBuildConfig } from '../native-plugin-config.mjs'
import { buildAppearance } from '../../desktop/ui/appearance/build.mjs'
import { buildWelcome } from '../../desktop/ui/welcome/build.mjs'
import { buildWorkPage } from '../../desktop/ui/work/build.mjs'
import { buildWorkVisual } from '../build-work-visual.mjs'
import { buildWorkShell } from '../build-work-shell.mjs'
import { buildWorkBrowser } from '../../desktop/work/tools/build-work-browser.mjs'
import { buildWorkIssue } from '../../desktop/work/tools/build-work-issue.mjs'

if (process.platform !== 'darwin') {
  console.log('SKIP macOS work window')
  process.exit(0)
}
const src = fileURLToPath(new URL('../Sources/Pet/', import.meta.url))
const temp = mkdtempSync(join(realpathSync(tmpdir()), 'chonkyfish-work-window-'))
const home = join(temp, 'home'), data = join(temp, 'data'), dsh = join(temp, 'dsh')
const local = join(data, DESKTOP.dataDir), projects = join(temp, '独立测试项目')
const work = join(local, DESKTOP.files.workDirectory)
const selection = join(local, DESKTOP.files.pluginState)

function run(mode) {
  execFileSync(join(temp, 'work-test'), [mode, projects], {
    cwd: temp, timeout: 45000, stdio: 'inherit',
    env: {
      HOME: home, TMPDIR: temp + '/', CFFIXED_USER_HOME: home, DSH_HOME: dsh, CHONKYFISH_DESKTOP_HOME: data,
      CHONKYFISH_SYSTEM_LOCALE: 'zh-CN',
      PATH: '/usr/bin:/bin', CODEX_HOME: join(home, 'custom-codex'), COMPANION_TEST_ONLY: 'should-never-reach-work', FIXTURE_MODE: mode,
    },
  })
  assert.equal(existsSync(join(local, DESKTOP.files.running)), false)
}

function compile(config) {
  writeFileSync(join(temp, 'PetBuildConfig.h'), config)
  execFileSync('clang', [
    '-fobjc-arc', '-Wall', '-Werror', '-mmacosx-version-min=14.0', '-I', src, '-I', temp,
    ...['Cocoa', 'WebKit', 'IOKit', 'Intents', 'QuartzCore', 'CoreGraphics', 'ImageIO', 'UniformTypeIdentifiers', 'QuickLookUI', 'AVFoundation', 'Speech', 'Accelerate'].flatMap(name => ['-framework', name]),
    '-larchive', join(src, 'WorkPreviewOffice.m'), fileURLToPath(new URL('./appearance-picker.m', import.meta.url)),
    '-o', join(temp, 'work-test'), fileURLToPath(new URL('./work-window.m', import.meta.url)),
    ...['PetPowerGuard', 'PetHostProcess', 'PanelWelcome', 'WorkHostProcess', 'WorkApplicationIcon', 'WorkTerminal', 'WorkTabMenu', 'WorkVisualStore', 'WorkBrowser', 'WorkMiniPlayer', 'WorkComposer', 'WorkDictation', 'WorkFilePanel', 'WorkPreviewFiles', 'PetChatClient', 'PetOverlayLayout',
      'PetQuickInputView', 'PetSpeechBubbleView'].map(name => join(src, name + '.m')),
  ], { stdio: 'inherit' })
}

try {
  for (const dir of [local, home, dsh, projects]) mkdirSync(dir, { recursive: true })
  writeFileSync(selection, JSON.stringify({ schema: DESKTOP.plugins.schema, revision: 'initial', selection: {} }))
  buildWorkPage(join(temp, 'work.html'))
  buildAppearance(temp)
  buildWelcome(temp)
  buildWorkVisual(temp)
  buildWorkBrowser(temp)
  buildWorkIssue(temp)
  buildWorkShell(temp)
  compile(petBuildConfig())
  const configure = async (id, enabled = true) => {
    const host = await startPageServer({ homeRoot: data, dshRunning: false })
    try { host.setEnabled({ id, enabled, revision: host.catalog.revision }) }
    finally { await host.close() }
  }
  await configure('desktop.home')
  run('disabled')
  assert.equal(existsSync(work), false)
  await configure('work.workspace')
  assert.equal(existsSync(work), false)
  await configure('desktop.appearance')
  run('enabled')
  for (const id of ['companion.state', 'companion.persona', 'companion.chat']) await configure(id)
  const appearance = join(home, DESKTOP.appearance.directory)
  const published = join(appearance, DESKTOP.appearance.published)
  mkdirSync(published, { recursive: true })
  const external = JSON.parse(readFileSync(new URL('../../../assets/themes/catalog.json', import.meta.url)))[0]
  writeFileSync(join(published, external.id + '.json'), JSON.stringify(external))
  writeFileSync(join(published, external.id + '.webp'), readFileSync(join(temp, DESKTOP.appearance.resources, external.id + '.webp')))
  assert.deepEqual(readdirSync(join(appearance, DESKTOP.appearance.images)), [])
  assert.equal(JSON.parse(readFileSync(join(appearance, DESKTOP.appearance.state))).light, external.id)
  await configure('connections.mcp')
  await configure('work.mcp')
  run('restore')
  await configure('work.workspace', false)
  run('chat')
  const db = new DatabaseSync(join(work, DESKTOP.files.workStore), { readOnly: true })
  try {
    const rows = db.prepare('SELECT provider, draft, turnId FROM thread').all()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].provider, 'agy')
    assert.equal(rows[0].draft, '仅存本机 · 退出前保存')
    assert.equal(rows[0].turnId, null)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM turn').get().n, 0)
    assert.equal(db.prepare('SELECT path FROM project').get().path, projects)
    assert.equal(readFileSync(selection, 'utf8').includes('仅存本机'), false)
  } finally { db.close() }
  console.log('PASS single macOS panel with isolated companion and work pages, authorization, navigation, RPC, draft and shutdown')

  await configure('work.workspace')
  await configure('work.memories')
  run('memories')
  await configure('work.memories', false)
  await configure('work.codex', false)
  await configure('work.terminal', false)
  await configure('work.browser', false)
  run('files')
  await configure('work.files', false)
  await configure('work.attachments', false)
  await configure('work.dictation', false)
  await configure('work.issues', false)
  run('none')
  await configure('work.issues')
  await configure('work.attachments')
  await configure('work.dictation')
  await configure('work.browser')
  await configure('work.browser.automation', false)
  run('manual')
  await configure('work.codex')
  await configure('work.terminal')
  await configure('work.files')
  await configure('work.browser.automation')

  // Only this second executable uses simulated children. No live provider executable or account is accessed.
  const fixture = fileURLToPath(new URL('./work-bridge-fixture.mjs', import.meta.url))
  const plugins = desktopPlugins.filter(({ native }) => native).map(({ id, native, version }) => ({ id, native, version }))
  writeFileSync(join(home, 'plugins.json'), JSON.stringify(plugins))
  compile(petBuildConfig().replace(/^#define CHONKYFISH_(PAGE|WORK)_SERVER .+$/gm, '#define CHONKYFISH_$1_SERVER ' + JSON.stringify(fixture)))
  writeFileSync(join(temp, 'work.html'), `<script>
    window.updates = 0
    window.receiveWork = reply => {
      if (reply.type === 'update') window.updates++
      else if (reply.type === 'disconnected') window.lost = true
      else window.sample = reply
    }
  </script>`)
  run('bridge')
  const records = filename => readFileSync(join(home, filename), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const commands = records('work.log')
  const starts = commands.filter(row => row.type === 'startTurn')
  const retries = commands.filter(row => row.type === 'retryTurn')
  assert.equal(retries.length, 1)
  assert.equal(retries[0].turnId, 'turn')
  assert.equal(retries[0].expectedProvider, starts[0].expectedProvider)
  assert.equal(retries[0].expectedProjectId, starts[0].expectedProjectId)
  assert.equal(retries[0].expectedModel, starts[0].expectedModel)
  assert(!('draft' in retries[0]))
  assert.equal(commands.filter(row => row.type === 'refreshModels').length, 1)
  assert.equal(commands.find(row => row.type === 'saveSessionDraft').model, 'x'.repeat(DESKTOP.work.maxRequestIdChars))
  assert.deepEqual(starts.map(row => row.expectedProvider), ['codex', 'codex', 'agy', 'codex'])
  assert.deepEqual(starts.map(row => row.expectedEffort), ['high', '', '', ''])
  assert.deepEqual(starts.map(row => row.expectedModel), ['vendor/model_v1.0:small', 'vendor/model_v1.0:large', 'agy-model', ''])
  for (const row of starts) assert.equal(row.expectedProjectId, '8eee1187-9118-4823-a28c-50361661cd9e')
  assert.equal(commands.filter(row => row.type === 'answer').length, 1)
  assert.deepEqual(commands.filter(row => row.type === 'answerQuestions').map(row => row.answers), [[[1], '其他', null]])
  assert.equal(commands.filter(row => row.type === 'cancel').length, 2)
  assert.equal(commands.filter(row => row.type === 'resolveUnknown').length, 0)
  assert.equal(commands.at(-1).type, 'eof')
  const checks = records('companion.log')
  assert.ok(checks.length)
  for (const row of checks) {
    assert.equal(row.type, 'pet.availability')
    assert.deepEqual(Object.keys(row).sort(), ['requestId', 'type'])
    assert.match(row.requestId, /^[A-F0-9-]{36}$/i)
  }
  run('muted')
  assert.deepEqual(records('companion.log'), checks)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
