import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { SocialError, fail } from '../../../../core/modules/social/core.js'

export async function readJson(file, missing, maxBytes = 8 * 1024 * 1024) {
  let handle
  try {
    handle = await open(file, 'r')
    if ((await handle.stat()).size > maxBytes) fail('SOCIAL_STORAGE_TOO_LARGE')
    const buffer = Buffer.alloc(maxBytes + 1)
    let length = 0
    while (length <= maxBytes) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > maxBytes) fail('SOCIAL_STORAGE_TOO_LARGE')
    return JSON.parse(buffer.subarray(0, length).toString('utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return structuredClone(missing)
    throw new SocialError('SOCIAL_STORAGE_INVALID')
  } finally { await handle?.close() }
}
export async function writeJson(file, value, { syncDirectory = async () => {} } = {}) {
  if (typeof syncDirectory !== 'function') throw new TypeError('writeJson requires syncDirectory')
  const target = resolve(file)
  const directory = dirname(target)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
  let handle
  try {
    handle = await open(temporary, 'wx', 0o600)
    await handle.writeFile(JSON.stringify(value, null, 2) + '\n', 'utf8')
    await handle.sync()
    await handle.close(); handle = null
    await rename(temporary, target)
    await syncDirectory(directory)
  } finally {
    await handle?.close()
    // Verify the exact absolute temporary path before cleanup; never touch the target.
    if (resolve(temporary) === temporary && dirname(temporary) === directory && temporary.startsWith(target + '.')) {
      try { await unlink(temporary) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
  }
}
