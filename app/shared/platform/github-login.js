import { chmod, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process'
import { promisify } from 'node:util'
import { resolvePosixTool } from './posix-tool.js'

const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i
const SECRET_ENV = new Set(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'])

function cleanEnvironment(source) {
  const result = {}
  for (const key of Object.keys(source)) {
    if (!SECRET_ENV.has(key.toUpperCase())) result[key] = source[key]
  }
  return result
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

async function resolveGh(platform, resolveProgram, env = process.env) {
  if (typeof resolveProgram === 'function') {
    try {
      const path = await resolveProgram('gh')
      if (typeof path === 'string' && path.trim()) return path.trim()
    } catch {
      throw Object.assign(new Error('未检测到 GitHub CLI (gh)，请安装 GitHub CLI 后再试。'), { code: 'GH_NOT_INSTALLED' })
    }
    throw Object.assign(new Error('未检测到 GitHub CLI (gh)，请安装 GitHub CLI 后再试。'), { code: 'GH_NOT_INSTALLED' })
  }
  if (platform === 'win32') throw Object.assign(new Error('未检测到 GitHub CLI (gh)，请安装 GitHub CLI 后再试。'), { code: 'GH_NOT_INSTALLED' })
  const path = await resolvePosixTool('gh', { env: cleanEnvironment(env), platform })
  if (path) return path
  throw Object.assign(new Error('未检测到 GitHub CLI (gh)，请安装 GitHub CLI 后再试。'), { code: 'GH_NOT_INSTALLED' })
}

export function createGitHubLoginLauncher({ platform = process.platform, resolveProgram, env = process.env, spawn = nodeSpawn, execFile: exec = nodeExecFile } = {}) {
  const run = promisify(exec)
  return async ({ host }) => {
    if (typeof host !== 'string' || !HOST.test(host) || host.includes('..'))
      throw Object.assign(new Error('GitHub 站点地址无效。'), { code: 'INVALID_HOST' })
    const gh = await resolveGh(platform, resolveProgram, env)
    if (platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA || ''
      const systemRoot = process.env.SystemRoot || ''
      let terminal, powershell
      try {
        if (!/^[A-Za-z]:[\\/]/.test(localAppData) || !/^[A-Za-z]:[\\/]/.test(systemRoot)) throw new Error()
        const terminalPath = join(localAppData, 'Microsoft', 'WindowsApps', 'wt.exe')
        const shellPath = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        const [terminalReal, shellReal, terminalInfo, shellInfo] = await Promise.all([
          realpath(terminalPath), realpath(shellPath), stat(terminalPath), stat(shellPath),
        ])
        if (!terminalInfo.isFile() || !shellInfo.isFile() || !isAbsolute(terminalReal) || !isAbsolute(shellReal)) throw new Error()
        terminal = terminalReal
        powershell = shellReal
      } catch { /* Windows Terminal supplies an interactive console */ }
      if (!terminal) throw Object.assign(new Error('未找到 Windows Terminal，无法启动交互式 GitHub 登录。'), { code: 'TERMINAL_UNAVAILABLE' })
      const payload = Buffer.from(JSON.stringify({ path: gh, host }), 'utf8').toString('base64')
      const script = `$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}'))|ConvertFrom-Json; Remove-Item Env:GH_TOKEN,Env:GITHUB_TOKEN,Env:GH_ENTERPRISE_TOKEN,Env:GITHUB_ENTERPRISE_TOKEN -ErrorAction SilentlyContinue; & $d.path auth login --hostname $d.host --web`
      const encoded = Buffer.from(script, 'utf16le').toString('base64')
      const child = spawn(terminal, ['-w', 'new', 'new-tab', '--', powershell, '-NoLogo', '-NoProfile', '-EncodedCommand', encoded], {
        detached: true, windowsHide: false, stdio: 'ignore',
        env: cleanEnvironment(process.env),
      })
      await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('spawn', resolve)
      })
      child.unref()
      return { started: true }
    }

    const directory = await mkdtemp(join(tmpdir(), 'chonkyfish-gh-login-'))
    const scriptPath = join(directory, 'login.command')
    const script = `#!/bin/bash\ncleanup() { local dir; dir="$(dirname -- "$0")"; rm -f -- "$0"; rmdir -- "$dir" 2>/dev/null || true; }\ntrap cleanup EXIT\nunset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN\n${shellQuote(gh)} auth login --hostname ${shellQuote(host)} --web\n`
    try {
      await writeFile(scriptPath, script, { mode: 0o700, flag: 'wx' })
      await chmod(scriptPath, 0o700)
      await run('/usr/bin/open', ['-a', 'Terminal', scriptPath], {
        timeout: 10000, maxBuffer: 8192, env: cleanEnvironment(process.env),
      })
      return { started: true }
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
      throw Object.assign(new Error('无法打开 macOS 终端来启动 GitHub 登录。'), { code: 'TERMINAL_UNAVAILABLE' })
    }
  }
}
