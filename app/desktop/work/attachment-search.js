import { opendir, lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../core/contracts/spec.js'

const { work, files } = DESKTOP
const ignored = new Set(['.git', 'node_modules', 'target', '.build', '.cache', '.venv', '__pycache__'])
const plain = name => !/[\x00-\x1f\x7f]/.test(name)

// Search names only. The caller supplies a verified project root, never a path
// from a message. Cancellation and the traversal budget also cover skill roots.
export async function attachmentSuggestions(root, { query, trigger }, signal, { builtinSkills = false } = {}) {
  if (typeof query !== 'string' || query.length > work.maxPathChars || !['@', '$'].includes(trigger)) throw new Error()
  const term = query.toLowerCase(), rows = [], seen = new Set()
  let remaining = work.composer.searchEntries
  const full = () => signal.aborted || remaining <= 0 || rows.length >= work.composer.maxSuggestions
  async function children(path) {
    if (!(await lstat(path)).isDirectory()) throw new Error()
    return opendir(path)
  }
  if (trigger === '$') {
    const skills = files.workSkills
    for (const base of [root, homedir()]) for (const dir of skills.roots) {
      if (full()) return rows
      const parent = base === homedir() && dir === files.codexHome && isAbsolute(process.env.CODEX_HOME || '')
        ? process.env.CODEX_HOME : join(base, dir)
      try {
        if (!(await lstat(parent)).isDirectory()) continue
        const folder = join(parent, skills.directory)
        for await (const item of await children(folder)) {
          if (full()) break
          remaining--
          const label = item.name
          if (!item.isDirectory() || !plain(label) || seen.has(label) || !label.toLowerCase().includes(term)) continue
          const path = join(folder, label, skills.entry)
          if (path.length > work.maxPathChars || !await lstat(path).then(s => s.isFile(), () => false)) continue
          rows.push({ label, path, kind: 'skill' })
          seen.add(label)
        }
      } catch { /* Optional local skills directory. */ }
    }
    if (builtinSkills && !full()) {
      const parent = fileURLToPath(new URL('./skills', import.meta.url))
      try {
        for await (const item of await children(parent)) {
          if (full()) break
          remaining--
          const label = item.name
          if (!item.isDirectory() || !plain(label) || seen.has(label) || !label.toLowerCase().includes(term)) continue
          const path = join(parent, label, skills.entry)
          if (path.length > work.maxPathChars || !await lstat(path).then(s => s.isFile(), () => false)) continue
          rows.push({ label, path, kind: 'skill' })
          seen.add(label)
        }
      } catch { /* Built-in skills may be absent in development checkouts. */ }
    }
    return rows
  }
  const dirs = [root]
  for (const dir of dirs) {
    if (full()) break
    try {
      for await (const item of await children(dir)) {
        if (full()) break
        remaining--
        if ((!item.isDirectory() && !item.isFile()) || ignored.has(item.name) || !plain(item.name)) continue
        const path = join(dir, item.name)
        if (path.length > work.maxPathChars) continue
        if (item.isDirectory()) dirs.push(path)
        const label = relative(root, path).replaceAll('\\', '/')
        if (label.toLowerCase().includes(term)) rows.push({ path, label,
          kind: item.isDirectory() ? 'folder' : /\.(?:png|jpe?g|gif|webp)$/i.test(path) ? 'image' : 'file' })
      }
    } catch { /* Skip unreadable subdirectories. */ }
  }
  return rows
}
