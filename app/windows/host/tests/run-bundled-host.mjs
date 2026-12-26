/** Verify a published folder from any location. No source imports or real profile. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script } from 'node:vm'

const bundle = resolve(process.argv[2] || fileURLToPath(new URL('../../.build/win-x64', import.meta.url)))
const resources = join(bundle, 'resources')
const { DESKTOP, ROUTES } = await import(pathToFileURL(join(resources, 'core/contracts/spec.js')))
const shell = JSON.parse(readFileSync(join(bundle, 'shell.json'), 'utf8'))
assert.ok(!existsSync(join(resources, 'app/macos')))
assert.ok(!existsSync(join(resources, 'node_modules/esbuild')))
const dir = mkdtempSync(join(tmpdir(), 'cf-host-package-'))
const home = join(dir, '独立 资料')
const dsh = join(dir, 'DSH')
const profile = join(dir, 'profile')
mkdirSync(profile)
const system = process.env.SystemRoot
const child = spawn(join(bundle, 'node.exe'), [join(resources, 'app/windows/host/main.mjs')], {
  cwd: dir, windowsHide: true, timeout: shell.startupTimeoutMs + shell.shutdownTimeoutMs,
  env: {
    SystemRoot: system, WINDIR: system, PATH: join(system, 'System32'), TEMP: dir, TMP: dir,
    USERPROFILE: profile, LOCALAPPDATA: profile, APPDATA: profile, ProgramFiles: process.env.ProgramFiles,
    CHONKYFISH_DESKTOP_HOME: home, CHONKYFISH_DESKTOP_PARENT: '1', DSH_HOME: dsh,
  },
})
const closed = once(child, 'close')
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
let diagnostic = ''
child.stderr.on('data', data => { diagnostic = (diagnostic + data).slice(-2048) })
async function read(name) {
  const { done, value } = await lines.next()
  assert.ok(!done && value.startsWith(name + '='), `Missing ${name}: ${diagnostic}`)
  return value.slice(name.length + 1)
}

try {
  const catalog = JSON.parse(await read('PLUGINS'))
  const port = Number(await read('PORT'))
  assert.match(await read('PREF:preventIdleSleep'), /^[01]$/)
  assert.match(await read('PREF:locale'), /^(zh-CN|en)$/)
  assert.deepEqual(catalog.plugins.filter(p => p.enabled && !catalog.active.includes(p.id)).map(p => p.id), [])
  const origin = 'http://127.0.0.1:' + port
  async function get(path) {
    const url = new URL(path, origin)
    assert.equal(url.origin, origin)
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200, path)
    return response
  }
  const views = catalog.plugins.filter(p => catalog.active.includes(p.id)).flatMap(p => p.views)
  const registered = catalog.plugins.flatMap(p => p.views)
  assert.deepEqual(registered.sort(), Object.keys(shell.pages).sort())
  assert.equal(views.includes('cua'), catalog.active.includes('connections.cua'))
  const scripts = new Set()
  for (const [view, path] of Object.entries(shell.pages)) {
    if (!views.includes(view)) continue
    const response = await get(path)
    assert.match(response.headers.get('content-type'), /text\/html/)
    const html = await response.text()
    assert.ok(html.includes('cf-window'), view)
    assert.ok(!html.includes('window.webkit.messageHandlers'), view)
    for (const [, asset] of html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/gi)) scripts.add(asset)
    for (const [, source] of html.matchAll(/<script>([\s\S]*?)<\/script>/gi)) new Script(source, { filename: view })
  }
  for (const path of [DESKTOP.routes.runtime, DESKTOP.routes.voiceBundle, DESKTOP.routes.uiComponentsJs,
    DESKTOP.routes.uiComponentsCss, DESKTOP.routes.uiTokens]) assert.ok(scripts.has(path), path)
  for (const path of scripts) {
    const source = await (await get(path)).text()
    assert.ok(source.length > 100, path)
    if (path.endsWith('.js')) new Script(source, { filename: path })
  }
  const assetBase = ROUTES.voiceAssets + '?key='
  const manifest = await (await get(assetBase + 'manifest.json')).json()
  for (const entry of Object.values(manifest.files)) {
    const response = await get(assetBase + encodeURIComponent(entry.key))
    const data = Buffer.from(await response.arrayBuffer())
    assert.equal(data.length, entry.bytes, entry.file)
    assert.equal(createHash('sha256').update(data).digest('hex'), entry.sha256)
  }
  child.stdin.write('{"type":"shutdown"}\n')
  assert.equal(await read('SHUTDOWN'), 'OK')
  assert.equal((await closed)[0], 0)
  assert.ok(!existsSync(dsh))
  assert.ok(!existsSync(join(home, DESKTOP.dataDir, DESKTOP.files.running)))
  console.log(`Bundled host OK: ${views.length} views, ${scripts.size} static assets, ${Object.keys(manifest.files).length} verified voice assets, clean shutdown.`)
} finally {
  if (child.exitCode === null) child.kill()
  await closed
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
