/** Windows-only packaging. The Mac and DSH build pipelines never import this file. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { ASSETS, DESKTOP } from '../../core/contracts/spec.js'
import { MENUS } from '../desktop/nav.js'
import { activationRequirements } from '../desktop/plugin-host.js'
import { cuaRoutes } from '../desktop/modules/cua-routes.js'
import { workMcpRoutes } from '../desktop/modules/mcp-routes.js'
import { buildVoiceBundle } from '../desktop/voice-bundle.js'
import { windowsPlugins } from './host/plugins.js'
import { buildAppearance } from '../desktop/ui/appearance/build.mjs'
import { buildWelcome } from '../desktop/ui/welcome/build.mjs'
import { visualHead } from '../desktop/ui/work/visual-head.mjs'
import { commands } from '../desktop/work/commands.js'
import { buildWorkIssue } from '../desktop/work/tools/build-work-issue.mjs'
import { buildWorkTask, buildWorkPanel } from '../desktop/work/tools/build-work-task.mjs'
import { buildWorkBrowser } from '../desktop/work/tools/build-work-browser.mjs'
import { buildWorkWait } from '../desktop/work/tools/build-work-wait.mjs'
import { buildWorkAgent } from '../desktop/work/tools/build-work-agent.mjs'
import { buildWindowsWorkPage } from './build-work.mjs'
import { copyJevRuntime } from './build-jev.mjs'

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

// Build the installer outside the checkout. A low-integrity checkout passes its
// label on to new executables, preventing Setup from writing to the user's profile.
export const installerPath = join(cache, 'installers', 'ChonkyFish-' + pkg.version + '-win-x64-Setup.exe')
const uninstallPath = installerPath.replace(/-Setup\.exe$/, '-Uninstall.exe')

function showInstallers() {
  const folder = dirname(installerPath)
  if (!existsSync(folder)) throw new Error('尚未生成安装包，请先运行「生成 Windows 安装包」。')
  const target = existsSync(installerPath) ? '/select,' + installerPath : folder
  console.log('安装包目录  ' + folder)
  const explorer = spawn(join(process.env.SystemRoot, 'explorer.exe'), [target], { stdio: 'ignore', detached: true })
  explorer.once('error', () => console.warn('无法打开资源管理器，请手动打开 ' + folder))
  explorer.unref()
}
export function nsisCompiler() {
  const programs = process.env['ProgramFiles(x86)'] || process.env.ProgramFiles
  return process.env.MAKENSIS || (programs && optionalTool(join(programs, 'NSIS', 'makensis.exe'), null)) || 'makensis'
}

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
    ...windows, pages, factories, avatar, chat, appearance: DESKTOP.appearance, welcome: DESKTOP.welcome, turn: routes.turn,
    chatSend: routes.chatSend, chatStream: routes.chatStream, chatStop: routes.chatStop,
    noticeCooldownMs: work.noticeCooldownMs, availabilityTimeoutMs: work.availabilityTimeoutMs,
    work: { maxRequestBytes: work.maxRequestBytes, maxResponseBytes: work.maxResponseBytes, maxNoticeBytes: work.maxNoticeBytes,
      commands: [...commands.keys()].filter(key => key !== 'openProject'),
      providers: windowsPlugins.filter(p => p.id === 'work.' + p.native).map(p => p.id),
      cuaRoutes: workMcpRoutes(cuaRoutes), cuaRequestBytes: DESKTOP.cua.requestBytes, cuaTimeout: DESKTOP.cua.settingsTimeoutSeconds,
      mcpRoutes: workMcpRoutes(), mcpRequestBytes: DESKTOP.mcp.requestBytes, mcpTimeout: DESKTOP.mcp.settingsTimeoutSeconds,
      maxFileBytes: work.maxFileBytes, shell: windows.workTools.shell,
      terminal: work.terminal, composer: work.composer, attachments: DESKTOP.files.workAttachments,
      visualPreview: work.visualPreview, visualScheme: work.visualScheme, visualMaxBytes: work.visualMaxBytes, visualHead: visualHead(),
      maxEntries: work.maxEntries, maxPathChars: work.maxPathChars,
      browserControl: work.browserControl, maxImageBytes: work.maxImageBytes,
      browserScript: readFileSync(join(root, 'app/desktop/work/algorithms/browser-page.js'), 'utf8'),
      maxRequestIdChars: work.maxRequestIdChars, browserMaxTabs: work.browserMaxTabs,
      browserMaxUrl: work.browserMaxUrl, inspectorToolbarHeight: work.inspectorToolbarHeight },
  }
}

// Use the same square artwork as the Mac Dock, including its padding.
// WPF decodes each requested size directly from the master PNG.
export function buildAppIcon(path) {
  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
  const shell = join(process.env.SystemRoot, 'System32', DESKTOP.windows.workTools.shell)
  const frames = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName PresentationCore
    foreach ($size in @(${sizes.join(',')})) {
      $image = [Windows.Media.Imaging.BitmapImage]::new()
      $image.BeginInit()
      $image.UriSource = [Uri]::new($env:CHONKYFISH_APP_ICON)
      $image.DecodePixelWidth = $size
      $image.EndInit()
      $png = [Windows.Media.Imaging.PngBitmapEncoder]::new()
      $png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($image))
      $stream = [IO.MemoryStream]::new()
      $png.Save($stream)
      [Console]::WriteLine([Convert]::ToBase64String($stream.ToArray()))
      $stream.Dispose()
    }
  `], { encoding: 'utf8', windowsHide: true,
    env: { ...process.env, CHONKYFISH_APP_ICON: join(root, 'app/desktop/ui/AppIcon.png') },
  }).trim().split(/\r?\n/).map(data => Buffer.from(data, 'base64'))
  const header = Buffer.alloc(6 + sizes.length * 16)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  for (const [i, size] of sizes.entries()) {
    const png = frames[i]
    if (png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) throw new Error('应用图标尺寸不正确')
    const entry = 6 + 16 * i
    header[entry] = header[entry + 1] = size === 256 ? 0 : size
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(png.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += png.length
  }
  writeFileSync(path, Buffer.concat([header, ...frames]))
}

export function copyRuntime(stage, config) {
  const res = join(stage, 'resources')
  const copy = (path, dest = path) => cpSync(join(root, path), join(res, dest), {
    recursive: true, filter(src) {
      const item = relative(root, src).replaceAll('\\', '/')
      if (['app/desktop/ui/work', 'app/desktop/ui/appearance', 'app/desktop/ui/welcome', 'app/desktop/ui/settings', 'app/desktop/work/tools', 'app/desktop/ui/AppIcon.png'].includes(item)) return false
      return !/(^|\/)(?:tests?|\.build|\.git|\.env.*|native|__snapshots__)(\/|$)/.test(item) &&
        !/\.(?:log|pem|key|sqlite|bak|pfx|zip|tgz)$/i.test(item)
    },
  })
  // Only the existing desktop template and runtime are required from the DSH client.
  for (const path of ['core', 'app/shared', 'app/desktop', 'app/windows/host',
    'app/dsh/ui/original.html', 'app/dsh/ui/runtime.js', ASSETS.file, 'assets/avatar/random']) copy(path)
  if (existsSync(join(here, 'work'))) copy('app/windows/work')
  copy('app/desktop/ui/work/folder.svg')
  copy('app/desktop/ui/work/T3-LICENSE.txt', 'notices/T3-LICENSE.txt')
  copyJevRuntime(res, cache)
  for (const build of [buildWorkIssue, buildWorkTask, buildWorkPanel, buildWorkBrowser, buildWorkWait, buildWorkAgent]) build(res)
  writeFileSync(join(res, DESKTOP.files.workVisual), "import './app/windows/work/visual-cli.js'\n")
  buildAppearance(res, readFileSync(join(here, 'ui/appearance.js'), 'utf8'))
  buildWelcome(res, readFileSync(join(here, 'ui/welcome.js'), 'utf8'))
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
  buildAppIcon(ico)
  const stage = mkdtempSync(join(buildDir, 'stage-'))
  try {
    execFileSync(dotnet, ['publish', join(here, 'native/ChonkyFish.csproj'), '-c', 'Release', '-r', 'win-x64',
      '--self-contained', 'true', '--disable-build-servers', '-p:UseSharedCompilation=false',
      '-p:DebugType=None', '-p:ApplicationIcon=' + ico, '-p:Version=' + pkg.version,
      '--nologo', '-o', stage], {
      stdio: 'inherit',
      env: { ...process.env, DOTNET_CLI_DO_NOT_USE_MSBUILD_SERVER: '1', MSBUILDDISABLENODEREUSE: '1' },
    })
    cpSync(ico, join(stage, 'ChonkyFish.ico'))
    copyRuntime(stage, config)
    const old = join(buildDir, 'previous-' + Date.now())
    if (existsSync(target)) renameSync(target, old)
    try { renameSync(stage, target) }
    catch (error) { if (existsSync(old)) renameSync(old, target); throw error }
    await rm(old, { recursive: true, force: true, maxRetries: 6 })
  } finally { await rm(stage, { recursive: true, force: true, maxRetries: 6 }) }
  console.log('主程序（供本地调试）  ' + join(target, 'ChonkyFish.exe'))
}

function installer() {
  const nsis = nsisCompiler()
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
  mkdirSync(dirname(installerPath), { recursive: true })
  execFileSync(nsis, ['/V2', '/INPUTCHARSET', 'UTF8', '/DVERSION=' + pkg.version, '/DBOOTSTRAP=' + resolve(bootstrap),
    '/DSETUP_OUT=' + installerPath,
    join(here, 'setup.nsi')], { cwd: here, stdio: 'inherit' })
  console.log('安装包（双击安装或升级）  ' + installerPath)
  execFileSync(nsis, ['/V2', '/INPUTCHARSET', 'UTF8', '/DVERSION=' + pkg.version, '/DUNINSTALL_OUT=' + uninstallPath,
    join(here, 'uninstall.nsi')], { cwd: here, stdio: 'inherit' })
  console.log('卸载助手（仅卸载时使用）  ' + uninstallPath)
  console.log('打包完成，文件夹  ' + dirname(installerPath))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const reveal = process.argv.includes('--show-installers')
  const packaging = process.argv.includes('--package')
  if (packaging || !reveal) await publish()
  if (packaging) installer()
  if (reveal) showInstallers()
}
