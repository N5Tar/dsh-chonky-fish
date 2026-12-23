/** Only the Windows parent starts this entry. The existing Mac entry keeps its own defaults. */
import { Console } from 'node:console'
import { readFileSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runDesktopParent } from '../../desktop/page-server.js'
import { requireWindowsDesktopHome } from '../../shared/platform/windows-desktop-home.js'
import { createAvatarPlayer } from '../../../core/modules/avatar/algorithms/player.js'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { windowsPlugins } from './plugins.js'

function attach(catalog, output) {
  let player, timer
  function show({ frame, dueAt }) {
    output('AVATAR', frame)
    if (dueAt !== null) timer = setTimeout(() => show(player.tick(performance.now())), dueAt - performance.now())
  }
  return {
    handle(command) {
      if (command?.type !== 'pet.motion') return false
      if (!catalog.active.includes('pet.avatar') || typeof command.enabled !== 'boolean' || Object.keys(command).length !== 2) return true
      player ??= createAvatarPlayer({
        asset: JSON.parse(readFileSync(new URL('../../../assets/avatar/random/manifest.json', import.meta.url), 'utf8')),
      })
      clearTimeout(timer)
      show(command.enabled ? player.resume(performance.now()) : player.pause())
      return true
    },
    close() {
      clearTimeout(timer)
      // A paused Windows pipe can keep Node alive until the parent also exits.
      // Release only its input side so the final shutdown ACK still reaches it.
      process.stdin.destroy()
    },
  }
}

function allowRequest(request) {
  const authority = '127.0.0.1:' + request.socket.localPort
  const { host, origin, 'sec-fetch-site': site } = request.headers
  return host === authority && (origin === undefined || origin === 'http://' + authority) &&
    (!site || site === 'none' || site === 'same-origin') &&
    request.url.startsWith('/') && !request.url.startsWith('//')
}

let voice
export function windowsHostOptions(env = process.env) {
  const homeRoot = requireWindowsDesktopHome(env)
  return {
    homeRoot,
    definitions: windowsPlugins,
    logger: new Console({ stdout: process.stderr, stderr: process.stderr }),
    shell: {
      name: 'Windows', webview2: true, attach, allowRequest,
      storageRoots: {
        quickHome: homeRoot,
        appearanceDir: join(homeRoot, DESKTOP.appearance.directory),
        attachmentsDir: join(homeRoot, DESKTOP.files.workAttachments),
        cacheDirs: [
          join(homeRoot, DESKTOP.windows.webDataDir),
          join(homeRoot, DESKTOP.windows.workWebDataDir),
          join(homeRoot, DESKTOP.windows.browserWebDataDir),
        ],
      },
      maxControlBytes: DESKTOP.windows.maxControlBytes,
      requirePanelSession: true,
      clearRunningMarker(path) {
        // Node 24.10 on Windows can silently leave a marker beneath a non-ASCII
        // path when using rmSync(force). Only ignore a genuinely missing file.
        try { unlinkSync(path) } catch (error) { if (error.code !== 'ENOENT') throw error }
      },
      noticeLabel: '本机权限',
      notice: '陪伴使用独立资料目录，未启用通用文件与命令工具。工作台的 Codex 执行器以全权限运行，可执行命令、联网和读写项目外的文件，无需逐次确认。工作内容可能发送给模型。',
      permissionLabels: { 'work.projects': '选择本机项目文件夹',
        'work.automate': '允许执行器读取、截图和操作当前会话网页、运行网页脚本。网页内容可能发送给模型，上传文件需手动选择。' },
      codexNotice: '沿用本机 Codex 登录，可执行命令、联网并读写或删除项目内外的文件，无需逐次确认。工作内容可能发送给模型。请只打开可信项目。',
      sleepDescription: '在 Windows 上保持系统运行，让锁屏或熄屏期间的日程仍可执行。手动睡眠与合盖操作遵循系统设置。',
      voiceBundle() {
        return voice ??= readFileSync(new URL('../voice.js', import.meta.url), 'utf8')
      },
    },
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.env.CHONKYFISH_DESKTOP_PARENT !== '1' || process.stdin.isTTY) throw new Error()
    await runDesktopParent(windowsHostOptions())
  } catch {
    // No local paths, account details or command arguments on the parent's pipe.
    process.stderr.write('WINDOWS_HOST_UNAVAILABLE\n')
    process.exitCode = 1
  }
}
