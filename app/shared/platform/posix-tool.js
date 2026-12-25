import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

const TOOL_NAME = /^[A-Za-z0-9._-]+$/
const DEFAULT_POSIX_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']

/**
 * Resolve a POSIX CLI executable safely even under macOS LaunchServices' minimal PATH.
 * Rejects symlinks to non-files, non-executable files, group/world-writable binaries,
 * and binaries owned by another non-root user.
 */
export async function resolvePosixTool(name, {
  env = process.env,
  homeDir = homedir(),
  platform = process.platform,
  extraDirs = [],
} = {}) {
  if (platform === 'win32' || typeof name !== 'string' || !TOOL_NAME.test(name) || name === '.' || name === '..') return ''
  const pathDirs = typeof env?.PATH === 'string'
    ? env.PATH.split(delimiter).filter(dir => dir && isAbsolute(dir))
    : []
  const userBin = typeof homeDir === 'string' && isAbsolute(homeDir) ? [join(homeDir, '.local', 'bin')] : []
  const searchDirs = new Set([...pathDirs, ...extraDirs.filter(dir => typeof dir === 'string' && isAbsolute(dir)), ...userBin, ...DEFAULT_POSIX_DIRS])
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  for (const dir of searchDirs) {
    try {
      const target = await realpath(join(dir, name))
      const info = await lstat(target)
      if (!info.isFile()) continue
      if (!(info.mode & 0o111) || (info.mode & 0o022)) continue
      if (uid !== null && info.uid !== 0 && info.uid !== uid) continue
      return target
    } catch { /* Try next candidate directory. */ }
  }
  return ''
}
