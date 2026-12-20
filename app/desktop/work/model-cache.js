// The workspace owns the private directory and its lifetime lock. The catalog
// is disposable and must never block a workspace because it is missing or bad.
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { providerId } from './algorithms/provider-settings.js'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { requireWindowsPrivateDirectory, requireWindowsPrivateFile } from '../../shared/platform/windows-work-security.js'

const { files, work } = DESKTOP

function cachePath(directory, provider) {
  const parent = join(directory, files.workDirectory)
  const stat = lstatSync(parent)
  if (process.platform === 'win32') requireWindowsPrivateDirectory(parent)
  else if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) throw new Error()
  const [driver, instance] = provider.split('.')
  if (!providerId(provider)) throw new Error()
  return join(parent, driver + files.workModelCacheSuffix + (instance ? '.' + Buffer.from(instance).toString('hex') : ''))
}

export function readModelCache(directory, provider, generation) {
  if (!directory) return
  try {
    const path = cachePath(directory, provider)
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > work.maxModelCacheBytes) return
      if (process.platform === 'win32') requireWindowsPrivateFile(path, stat)
      else if (stat.uid !== process.getuid() || stat.mode & 0o077) return
      const data = Buffer.alloc(stat.size + 1)
      if (readSync(fd, data) !== stat.size) return
      const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, stat.size)))
      if (record?.provider === provider && record.generation === generation) return record.models
    } finally { closeSync(fd) }
  } catch { /* Cold start. */ }
}

export function writeModelCache(directory, provider, models, generation) {
  // Bound fresh lists as well. A single oversized CLI response must not fill
  // the native snapshot pipe or supersede a usable list in memory.
  const data = JSON.stringify({ provider, models, generation })
  if (Buffer.byteLength(data) > work.maxModelCacheBytes) throw new Error()
  if (!directory) return
  try {
    const path = cachePath(directory, provider)
    const temp = path + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temp, data, { mode: 0o600, flag: 'wx' })
      renameSync(temp, path)
    } finally { rmSync(temp, { force: true }) }
  } catch { /* Keep the fresh in-memory list and any previous file. */ }
}
