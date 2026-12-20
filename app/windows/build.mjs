/** Windows-only packaging. The Mac and DSH build pipelines never import this file. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { ASSETS, DESKTOP } from '../../core/contracts/spec.js'
import { MENUS } from '../desktop/nav.js'
import { activationRequirements } from '../desktop/plugin-host.js'
import { buildVoiceBundle } from '../desktop/voice-bundle.js'
import { windowsPlugins } from './host/plugins.js'
import { buildWindowsWorkPage } from './build-work.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const buildDir = join(here, '.build')
const target = join(buildDir, 'win-x64')
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const pkg = read(join(root, 'package.json'))
const cache = join(process.env.LOCALAPPDATA || buildDir, 'ChonkyFishBuild')
// Verified against node-v24.24.0-win-x64.zip from nodejs.org/dist/v24.24.0.
const nodeVersion = '24.24.0'
const nodeDigest = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
const optionalTool = (path, fallback) => existsSync(path) ? path : fallback

export function shellConfig() {
  const { routes, windows, chat, work } = DESKTOP
  const views = new Set(windowsPlugins.flatMap(p => p.views))
  const pages = { home: routes.page }
  for (const [id, , , , href] of MENUS) {
    if (views.has(id)) pages[id] = href || routes.page + '?view=' + id
  }
  const factories = Object.fromEntries(windowsPlugins.filter(p => p.native).map(p => [p.id, {
    native: p.native, version: p.version, requires: activationRequirements(p, windowsPlugins),
  }]))
  const avatar = read(join(root, 'assets/avatar/random/manifest.json'))
  return {
    ...windows, pages, factories, avatar, chat, turn: routes.turn,
    chatSend: routes.chatSend, chatStream: routes.chatStream, chatStop: routes.chatStop,
    noticeCooldownMs: work.noticeCooldownMs, availabilityTimeoutMs: work.availabilityTimeoutMs,
    work: { maxRequestBytes: work.maxRequestBytes, maxResponseBytes: work.maxResponseBytes, maxNoticeBytes: work.maxNoticeBytes,
      maxRequestIdChars: work.maxRequestIdChars, browserMaxTabs: work.browserMaxTabs,
      browserMaxUrl: work.browserMaxUrl, inspectorToolbarHeight: work.inspectorToolbarHeight },
  }
}

function icon(path, avatar) {
  const frame = avatar.frames[avatar.idleFrame]
  const png = readFileSync(join(root, 'assets/avatar/random', frame.file))
  const header = Buffer.alloc(22)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(1, 4)
  header[6] = png.readUInt32BE(16)
  header[7] = png.readUInt32BE(20)
  header.writeUInt16LE(1, 10)
  header.writeUInt16LE(32, 12)
  header.writeUInt32LE(png.length, 14)
  header.writeUInt32LE(header.length, 18)
  writeFileSync(path, Buffer.concat([header, png]))
}

function copyRuntime(stage, config) {
  const res = join(stage, 'resources')
  const copy = (path, dest = path) => cpSync(join(root, path), join(res, dest), {
    recursive: true, filter(src) {
      const item = relative(root, src).replaceAll('\\', '/')
      return !/(^|\/)(?:tests?|\.build|\.git|\.env.*|native|__snapshots__)(\/|$)/.test(item) &&
        !/\.(?:log|pem|key|sqlite|bak|pfx|zip|tgz)$/i.test(item)
    },
  })
  // Only the existing desktop template and runtime are required from the DSH client.
  for (const path of ['core', 'app/shared', 'app/desktop', 'app/windows/host',
    'app/dsh/ui/original.html', 'app/dsh/ui/runtime.js', ASSETS.file, 'assets/avatar/random']) copy(path)
  if (existsSync(join(here, 'work'))) copy('app/windows/work')
  copy('app/macos/work/T3-LICENSE.txt', 'notices/T3-LICENSE.txt')
  buildWindowsWorkPage(join(res, 'app/windows/ui/index.html'))
  // The workspace verifies selected issue excerpts using the same Markdown
  // engine as the page, including the vendored, lockfile-pinned words build.
  const { packages } = read(join(root, 'package-lock.json'))
  for (const name of ['smol-toml', 'ws', '@pierre/words', 'entities']) {
    const path = 'node_modules/' + name
    const info = read(join(root, path, 'package.json'))
    if (info.version !== packages[path].version) throw new Error('请安装锁文件指定的版本 ' + name)
    copy(path)
  }
  for (const frame of config.avatar.frames) {
    const bytes = readFileSync(join(res, 'assets/avatar/random', frame.file))
    if (createHash('sha256').update(bytes).digest('hex') !== frame.sha256) throw new Error('头像文件校验失败 ' + frame.file)
  }
  writeFileSync(join(res, 'package.json'), JSON.stringify({ type: 'module', private: true, version: pkg.version }))
  writeFileSync(join(res, 'app/windows/voice.js'), buildVoiceBundle())
  writeFileSync(join(stage, 'shell.json'), JSON.stringify(config))
  const runtime = process.env.WINDOWS_NODE_DIR || optionalTool(join(cache, 'node-v' + nodeVersion + '-win-x64'), dirname(process.execPath))
  const node = join(runtime, 'node.exe')
  if (createHash('sha256').update(readFileSync(node)).digest('hex') !== nodeDigest)
    throw new Error('请将 WINDOWS_NODE_DIR 指向官方 Node.js ' + nodeVersion + ' win-x64 解压目录')
  cpSync(node, join(stage, 'node.exe'))
  cpSync(join(runtime, 'LICENSE'), join(res, 'notices/Node-LICENSE.txt'))
}

async function publish() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || Number(process.versions.node.split('.')[0]) < 24)
    throw new Error('请使用 Windows x64 和支持 node:sqlite 的 Node 24 或更高版本')
  const dotnet = process.env.DOTNET_EXE || optionalTool(join(cache, 'dotnet/dotnet.exe'), 'dotnet')
  const config = shellConfig()
  mkdirSync(buildDir, { recursive: true })
  const ico = join(buildDir, 'pet.ico')
  icon(ico, config.avatar)
  const stage = mkdtempSync(join(buildDir, 'stage-'))
  try {
    execFileSync(dotnet, ['publish', join(here, 'native/ChonkyFish.csproj'), '-c', 'Release', '-r', 'win-x64',
      '--self-contained', 'true', '-p:DebugType=None', '-p:ApplicationIcon=' + ico, '-p:Version=' + pkg.version,
      '--nologo', '-o', stage], { stdio: 'inherit' })
    copyRuntime(stage, config)
    const old = join(buildDir, 'previous-' + Date.now())
    if (existsSync(target)) renameSync(target, old)
    try { renameSync(stage, target) }
    catch (error) { if (existsSync(old)) renameSync(old, target); throw error }
    await rm(old, { recursive: true, force: true, maxRetries: 6 })
  } finally { await rm(stage, { recursive: true, force: true, maxRetries: 6 }) }
  console.log(join(target, 'ChonkyFish.exe'))
}

function installer() {
  const nsis = process.env.MAKENSIS || 'makensis'
  const bootstrap = process.env.WEBVIEW2_BOOTSTRAPPER || join(cache, 'MicrosoftEdgeWebview2Setup.exe')
  if (!bootstrap || !existsSync(bootstrap)) throw new Error('WEBVIEW2_BOOTSTRAPPER 需指向 Microsoft 官方 Evergreen 引导程序')
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0')
  execFileSync(join(ps, 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command',
      "$s=Get-AuthenticodeSignature -LiteralPath $env:WEBVIEW2_BOOTSTRAPPER; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') {exit 1}"],
    { env: { ...process.env, WEBVIEW2_BOOTSTRAPPER: bootstrap, PSModulePath: join(ps, 'Modules') } })
  // Uninstall exactly the files this build owns, never recurse over a user directory.
  const commands = []
  function collect(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) collect(path)
      commands.push((entry.isDirectory() ? 'RMDir' : 'Delete') + ' "$INSTDIR\\' + relative(target, path).replaceAll('$', '$$$$') + '"')
    }
  }
  collect(target)
  writeFileSync(join(buildDir, 'remove-files.nsh'), '\ufeff' + commands.join('\r\n'))
  execFileSync(nsis, ['/V2', '/INPUTCHARSET', 'UTF8', '/DVERSION=' + pkg.version, '/DBOOTSTRAP=' + resolve(bootstrap),
    join(here, 'setup.nsi')], { cwd: here, stdio: 'inherit' })
  console.log(join(buildDir, 'ChonkyFish-' + pkg.version + '-win-x64-Setup.exe'))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await publish()
  if (process.argv.includes('--package')) installer()
}
