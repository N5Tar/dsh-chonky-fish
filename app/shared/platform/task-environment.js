import { access, stat } from 'node:fs/promises'
import { spawn as start } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { cleanEnvironment } from './github-login.js'
import { resolvePosixTool } from './posix-tool.js'

const spec = DESKTOP.work.tasks.environment
const unavailable = () => Object.assign(new Error('无法启动安装，请尝试官网下载。'), {code:'INSTALL_UNAVAILABLE'})

export function createTaskEnvironment({ platform = process.platform, env = process.env, resolveProgram,
  spawn = start, exists = access, posix = resolvePosixTool } = {}) {
  const windows = platform === 'win32'
  const resolve = async name => {
    try {
      return await (resolveProgram ? resolveProgram(name) : windows ? '' : posix(name, { env }))
    } catch { return '' }
  }
  async function managerPath() {
    if (platform === 'darwin') return posix('brew', { env })
    if (!windows || !isAbsolute(env.LOCALAPPDATA || '')) return ''
    const path = join(env.LOCALAPPDATA, spec.winget)
    try { await exists(path); return path } catch { return '' }
  }
  let running = false, failed = false
  return async action => {
    const [git, gh, manager] = await Promise.all([resolve('git'), resolve('gh'), managerPath()])
    if (action === 'environment') {
      const name = manager ? windows ? 'winget' : 'brew' : ''
      let gitPresent = !!git
      if (!git && windows && isAbsolute(env.ProgramFiles || '')) {
        try { gitPresent = (await stat(join(env.ProgramFiles, ...DESKTOP.windows.gitBinary))).isFile() } catch {}
      }
      return { pollMs: spec.pollMs, timeoutMs: spec.timeoutMs, git: !!git, gitPresent, gh: !!gh, manager: name, running, failed: !gh && failed,
        expectedPath: windows && env.ProgramFiles ? join(env.ProgramFiles, DESKTOP.windows.workTools.gh) : '',
        platform: windows ? 'windows' : 'macos', tokenAvailable: !!env.GITHUB_TOKEN?.trim(),
        command: !name ? '' : windows ? [name, ...spec.installArgs].join(' ') : 'brew install gh' }
    }
    const install = action === 'installGh'
    if (!install && action !== 'openGhDownload') throw unavailable()
    if (install && (!manager || running || gh)) throw unavailable()
    if (windows && !isAbsolute(env.SystemRoot || '')) throw unavailable()
    const binary = install ? manager : windows ? join(env.SystemRoot, 'explorer.exe') : '/usr/bin/open'
    const args = install ? windows ? [...spec.installArgs] : ['install','gh'] : [spec.download]
    if (install) { running = true; failed = false }
    try {
      const child = spawn(binary, args, { cwd: windows ? env.SystemRoot : '/', env: cleanEnvironment(env),
        windowsHide: false, stdio: 'ignore' })
      if (install) child.once('exit', code => { running = false; failed = code !== 0 })
      await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('spawn', resolve)
      })
      child.unref()
      return { started: true }
    } catch {
      if (install) { running = false; failed = true }
      throw unavailable()
    }
  }
}
