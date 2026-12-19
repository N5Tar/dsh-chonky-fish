import { mkdir, open, readFile, rename, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { SOCIAL } from '../../../../core/contracts/spec.js'
import { fail } from '../../../../core/modules/social/core.js'

const owners = new Set()

export async function openInbox(directory, syncDirectory) {
  const dir = resolve(directory)
  const path = join(dir, SOCIAL.inboxSnapshot)
  const temp = join(dir, SOCIAL.inboxTemporary)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (owners.has(dir)) fail('INBOX_ALREADY_OPEN')
  owners.add(dir)
  return {
    async read(maxBytes) {
      if ((await stat(path)).size > maxBytes) fail('INBOX_CORRUPT')
      return readFile(path, 'utf8')
    },
    async write(encoded) {
      const handle = await open(temp, 'w', 0o600)
      try {
        await handle.chmod(0o600)
        await handle.writeFile(encoded, 'utf8')
        await handle.sync()
      } finally { await handle.close() }
      await rename(temp, path)
      await syncDirectory(dir)
    },
    close() { owners.delete(dir) },
  }
}
