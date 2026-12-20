import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { readFileSync, openSync, fstatSync, constants, closeSync } from 'node:fs'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { requireWindowsPrivateFile } from '../../shared/platform/windows-work-security.js'

const { files, work: { usage } } = DESKTOP
export const value = (runtime, key) => runtime.env?.[key] ?? process.env[key]
export function home(runtime, key, fallback) {
  const dir = value(runtime, key)
  return isAbsolute(dir || '') ? dir : join(homedir(), fallback)
}
export function privateFile(path, strict = true) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > usage.maxLineBytes) throw new Error()
    if (process.platform === 'win32') requireWindowsPrivateFile(path, stat)
    else if (stat.mode & 0o022 ||
        (strict ? stat.uid !== process.getuid() || stat.mode & 0o077 : ![0,process.getuid()].includes(stat.uid))) throw new Error()
    return readFileSync(fd, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  } finally { if (fd !== undefined) closeSync(fd) }
}

// Resolve only the official, named credential. Never use a project .env,
// arbitrary endpoint or redirect, and never send the credential to WebKit.
export function deepseekKey(runtime) {
  const endpoint = value(runtime, 'DEEPSEEK_BASE_URL')
  if (endpoint && new URL(endpoint).origin !== new URL(usage.deepseekBalance).origin) return
  const text = privateFile(join(home(runtime,'DSH_HOME',files.dshHome), files.dshCredentials))
  let refs = false
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    if (/^\S/.test(line)) refs = /^refs:\s*(#.*)?$/.test(line)
    if (refs || !/^\s/.test(line)) {
      const match = line.match(/^\s*DEEPSEEK_API_KEY:\s*['"]?([\w.-]+)['"]?\s*(?:#.*)?$/)
      if (match) return match[1]
    }
  }
  return value(runtime, 'DEEPSEEK_API_KEY')
}
export function hasDeepseekKey(runtime) { return !!deepseekKey(runtime) }
