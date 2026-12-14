/**
 * 桌面端与 DSH 共用数据目录时的单宿主检测。
 * 当桌面端指向 DSH 数据目录且 DSH 宿主进程正在运行时，桌面端自动进入
 * 「共用 DSH · 只读托管」模式，避免 ABS / 社交连接 / SQLite / JSON 双写冲突。
 */
import { DESKTOP } from '../../core/contracts/spec.js'
import { realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export function resolveDefaultDshHome(env = process.env) {
  const fromEnv = env && typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return fromEnv || join(homedir(), '.dsh')
}

export function resolveDesktopHomeRoot({ homeRoot, env = process.env } = {}) {
  if (typeof homeRoot === 'string' && homeRoot.trim()) return homeRoot.trim()
  const override = env && typeof env.CHONKYFISH_DESKTOP_HOME === 'string' ? env.CHONKYFISH_DESKTOP_HOME.trim() : ''
  if (override) return override
  return resolveDefaultDshHome(env)
}

export function detectDshProcess() {
  if (process.platform === 'win32') return false
  try {
    const result = spawnSync('pgrep', ['-f', 'dsh-desktop-host|DeepSeek Harness\\.app/Contents/MacOS/DeepSeek Harness'], {
      encoding: 'utf8',
      timeout: 1500,
    })
    return result.status === 0 && Boolean(result.stdout && result.stdout.trim())
  } catch {
    return false
  }
}

// The same existing data root may be selected through a symlink.
function absoluteRoot(path) {
  try { return realpathSync(path) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return resolve(path)
  }
}

export function desktopDataDirectory({ sharedWithDsh, homeRoot }) {
  return sharedWithDsh ? join(homedir(), ...DESKTOP.sharedDataDir) : join(homeRoot, DESKTOP.dataDir)
}

export function detectSharedHostMode({ homeRoot, env = process.env, dshRunning } = {}) {
  const resolvedRoot = absoluteRoot(resolveDesktopHomeRoot({ homeRoot, env }))
  const dshRoot = absoluteRoot(resolveDefaultDshHome(env))
  const sharedWithDsh = resolvedRoot === dshRoot
  const activeDsh = typeof dshRunning === 'boolean'
    ? dshRunning
    : (sharedWithDsh ? detectDshProcess() : false)
  const readOnly = Boolean(activeDsh)
  return {
    homeRoot: resolvedRoot,
    sharedWithDsh,
    dshRunning: activeDsh,
    owner: readOnly ? 'dsh' : 'desktop',
    readOnly,
    label: readOnly
      ? '共用 DSH · 只读观察'
      : sharedWithDsh
        ? '共用 DSH · 桌面托管'
        : '独立桌面数据',
    reason: readOnly
      ? 'DSH 正在运行并托管数据目录，桌面端自动切换为实时只读观察模式，避免 ABS 与社交连接冲突；关闭 DSH 后重启桌面端即可接管读写。'
      : sharedWithDsh
        ? '已共用 ~/.dsh/chonkyfish 数据目录，当前未检测到 DSH 运行，由桌面端接管读写。'
        : '当前使用独立桌面数据目录。',
  }
}
