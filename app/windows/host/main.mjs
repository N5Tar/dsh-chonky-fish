/** Only the Windows parent starts this entry. The existing Mac entry keeps its own defaults. */
import { Console } from 'node:console'
import { readFileSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runDesktopParent } from '../../desktop/page-server.js'
import { requireWindowsDesktopHome } from '../../shared/platform/windows-desktop-home.js'
import { createAvatarPlayer } from '../../../core/modules/avatar/algorithms/player.js'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { windowsPlugins } from './plugins.js'

// Folder artwork for the Windows home page, independent of the Mac bundle.
const workIcon = `<svg class="folio" viewBox="0 0 290 210" aria-hidden="true">
  <defs>
    <linearGradient id="folder-front" x1="0" y1="0" x2=".3" y2="1">
      <stop stop-color="#ffe292"/><stop offset="1" stop-color="#f5aa33"/>
    </linearGradient>
    <linearGradient id="folder-shadow" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#e48f23"/><stop offset="1" stop-color="#c57623"/>
    </linearGradient>
  </defs>
  <ellipse cx="146" cy="179" rx="89" ry="8" fill="#8291ad" opacity=".17"/>
  <g transform="rotate(-5 142 110)">
    <path d="M60 63Q60 50 74 50H123L138 64H215Q229 64 229 79V157Q229 172 215 172H73Q60 172 60 158Z" fill="url(#folder-shadow)"/>
    <g transform="rotate(13 150 110)">
      <rect x="88" y="45" width="122" height="103" rx="7" fill="#d2e6ff"/>
      <rect x="78" y="54" width="126" height="97" rx="7" fill="white"/>
      <path d="M95 72H166M95 83H143" stroke="#98b7e1" stroke-width="5" stroke-linecap="round"/>
    </g>
    <path d="M56 95Q56 86 68 86H222Q236 86 235 100L229 163Q228 175 216 175H74Q62 175 61 163Z" fill="url(#folder-front)" stroke="#fff1bd" stroke-width="2"/>
    <path d="M120 130Q138 111 158 130Q138 149 120 130L110 140V120Z" fill="#fff8da"/>
    <circle cx="147" cy="129" r="2" fill="#d39a34"/>
  </g>
</svg>`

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
  return {
    homeRoot: requireWindowsDesktopHome(env),
    definitions: windowsPlugins,
    logger: new Console({ stdout: process.stderr, stderr: process.stderr }),
    shell: {
      name: 'Windows', webview2: true, workIcon, attach, allowRequest,
      maxControlBytes: DESKTOP.windows.maxControlBytes,
      requirePanelSession: true,
      clearRunningMarker(path) {
        // Node 24.10 on Windows can silently leave a marker beneath a non-ASCII
        // path when using rmSync(force). Only ignore a genuinely missing file.
        try { unlinkSync(path) } catch (error) { if (error.code !== 'ENOENT') throw error }
      },
      noticeLabel: '本机权限',
      notice: '陪伴使用独立资料目录，未启用通用文件与命令工具。工作台的只读 Codex 执行器需另行授权，工作内容可能发送给模型。',
      permissionLabels: { 'work.projects': '选择本机项目文件夹' },
      codexNotice: '沿用本机 Codex 登录，以只读模式运行，可读取本机文件并把工作内容发送给模型。请只打开可信项目。',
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
