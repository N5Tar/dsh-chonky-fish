/** Isolated integration check. Requires a logged-in macOS session, never activates a visible window. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { createResources } from '../../shared/resources/index.js'
import { startPageServer } from '../../desktop/page-server.js'
import { petBuildConfig } from '../native-plugin-config.mjs'

if (process.platform !== 'darwin') {
  console.log('SKIP macOS plugin window')
  process.exit(0)
}
const root = fileURLToPath(new URL('../../../', import.meta.url))
const src = join(root, 'app/macos/Sources/Pet')
const temp = mkdtempSync(join(realpathSync(tmpdir()), 'chonkyfish-window-'))
const home = join(temp, 'home'), data = join(temp, 'data'), dsh = join(temp, 'dsh')
const local = join(data, DESKTOP.dataDir), shared = join(home, ...DESKTOP.sharedDataDir)
const preferences = JSON.stringify({ preventIdleSleep: false })
const stateFile = join(local, DESKTOP.files.pluginState)

function run(mode, readOnly = false) {
  const directory = readOnly ? shared : local
  execFileSync(join(temp, 'window'), [mode], {
    cwd: temp, timeout: 45000, stdio: 'inherit',
    env: {
      HOME: home, CFFIXED_USER_HOME: home, DSH_HOME: dsh, CHONKYFISH_DESKTOP_HOME: readOnly ? dsh : data,
      TMPDIR: temp + '/', PATH: temp + ':/usr/bin:/bin',
    },
  })
  assert.equal(existsSync(join(directory, DESKTOP.files.running)), false, 'host did not drain')
  assert.equal(readFileSync(join(directory, DESKTOP.files.preferences), 'utf8'), preferences)
}

try {
  for (const dir of [local, shared, dsh]) mkdirSync(dir, { recursive: true })
  for (const dir of [local, shared]) writeFileSync(join(dir, DESKTOP.files.preferences), preferences)
  // Simulate DSH process detection only for the shared temporary root. No real DSH instance is involved.
  writeFileSync(join(temp, 'pgrep'), '#!/bin/sh\necho $$\n', { mode: 0o700 })
  writeFileSync(join(temp, 'PetBuildConfig.h'), petBuildConfig())
  buildSync({
    entryPoints: [join(root, 'core/modules/avatar/algorithms/player.js')],
    bundle: true, platform: 'neutral', format: 'iife', globalName: 'ChonkyFishAvatar',
    outfile: join(temp, 'avatar-player.js'),
  })
  symlinkSync(join(root, 'assets/avatar/random'), join(temp, 'random'))
  execFileSync('clang', [
    '-fobjc-arc', '-Wall', '-Werror', '-mmacosx-version-min=14.0', '-I', src, '-I', temp,
    ...['Cocoa', 'WebKit', 'QuartzCore', 'JavaScriptCore', 'IOKit', 'Intents', 'CoreGraphics', 'ImageIO', 'UniformTypeIdentifiers', 'QuickLookUI', 'AVFoundation', 'Speech', 'Accelerate'].flatMap(name => ['-framework', name]),
    '-larchive', join(src, 'WorkPreviewOffice.m'),
    '-o', join(temp, 'window'), join(root, 'app/macos/tests/plugin-window.m'),
    ...['WorkWindow', 'WorkApplicationIcon', 'WorkTerminal', 'WorkTabMenu', 'WorkBrowser', 'WorkMiniPlayer', 'WorkComposer', 'WorkDetails', 'PanelAppearance', 'PanelWelcome', 'WorkDictation', 'WorkFilePanel', 'WorkPreviewFiles', 'WorkVisualStore', 'WorkHostProcess', 'PetWindow', 'PetBubbleController', 'PetView', 'PetQuickInputView', 'PetSpeechBubbleView',
      'PetPowerGuard', 'PetHostProcess', 'PetOverlayLayout', 'PetChatClient'].map(name => join(src, name + '.m')),
  ], { stdio: 'inherit' })

  writeFileSync(stateFile, JSON.stringify({ schema: DESKTOP.plugins.schema, revision: 'fresh', selection: {} }))
  run('management')
  run('restart')
  const host = await startPageServer({ homeRoot: data, dshRunning: false })
  try {
    for (const id of ['desktop.preferences', 'companion.state', 'companion.persona', 'companion.chat', 'pet.quick-chat']) {
      host.setEnabled({ id, enabled: true, revision: host.catalog.revision })
    }
  } finally {
    await host.close()
  }
  run('chat')

  // Upgrade an existing profile with no plugin selection. Keep the shared data and old private preference intact.
  const oldState = createResources({ env: {}, homeRoot: dsh }).paths.state
  mkdirSync(dirname(oldState), { recursive: true })
  const ownerData = JSON.stringify({ name: '隔离测试鱼' })
  writeFileSync(oldState, ownerData)
  run('readOnly', true)
  assert.equal(readFileSync(oldState, 'utf8'), ownerData)
  const upgraded = JSON.parse(readFileSync(join(shared, DESKTOP.files.pluginState), 'utf8'))
  assert.equal(upgraded.schema, DESKTOP.plugins.schema)
  assert.ok(upgraded.selection['pet.avatar'])
  assert.ok(upgraded.selection['desktop.preferences'])
  console.log('PASS macOS plugin window, restart, active chat without home, shared read-only upgrade and drain')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
