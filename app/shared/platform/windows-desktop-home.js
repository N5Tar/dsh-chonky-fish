import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, normalize, resolve } from 'node:path'
import { DESKTOP, HOME_DIR } from '../../../core/contracts/spec.js'
import { win32Platform } from './win32.js'
import { requireWindowsPrivateDirectory } from './windows-work-security.js'

const denied = () => { throw new Error('Windows 独立资料目录不可用或与现有宿主重叠。') }
const id = stat => `${stat.dev}:${stat.ino}`

// Resolve a missing leaf through its nearest verified ancestor. A broken link,
// inaccessible directory or name alias cannot be treated as an unused root.
function inspect(path) {
  let parent = path
  const missing = []
  while (!lstatSync(parent, { throwIfNoEntry: false })) {
    if (dirname(parent) === parent) denied()
    missing.unshift(basename(parent))
    parent = dirname(parent)
  }
  const real = realpathSync.native(parent)
  const ancestors = new Set()
  for (const start of [real, parent]) {
    for (let dir = start; ; dir = dirname(dir)) {
      const stat = statSync(dir, { bigint: true })
      if (!stat.isDirectory()) denied()
      ancestors.add(id(stat))
      if (dirname(dir) === dir) break
    }
  }
  return { path, real: join(real, ...missing), ancestors,
    id: missing.length ? null : id(statSync(parent, { bigint: true })) }
}

function overlaps(a, b) {
  if (a.ancestors.has(b.id) || b.ancestors.has(a.id)) return true
  for (const x of [a.path, a.real]) for (const y of [b.path, b.real]) {
    if (win32Platform.isSamePath(x, y) || win32Platform.isWithin(x, y) || win32Platform.isWithin(y, x)) return true
  }
  return false
}

// A private root can still contain a junction to the DSH profile or a hard
// link to an existing database. Inspect managed storage before opening SQLite.
function verifyStorage(directory, descend) {
  const pending = [directory]
  while (pending.length) {
    const dir = pending.pop()
    const stat = lstatSync(dir, { throwIfNoEntry: false })
    if (!stat) continue
    if (!stat.isDirectory() || stat.isSymbolicLink()) denied()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const target = join(dir, entry.name)
      if (entry.isSymbolicLink()) denied()
      if (entry.isDirectory()) {
        // Project contents in the separate work store use the work host's
        // own ACL / link checks. Do not crawl arbitrary project files here.
        if (descend) pending.push(target)
      } else if (!entry.isFile() || lstatSync(target).nlink !== 1) denied()
    }
  }
}

/** Windows never inherits DSH as its home, even when the DSH process is absent. */
export function requireWindowsDesktopHome(env = process.env) {
  const raw = env.CHONKYFISH_DESKTOP_HOME
  if (process.platform !== 'win32' || typeof raw !== 'string' || !/^[a-z]:[\\/]/i.test(raw) ||
      raw.slice(2).includes(':') || raw.split(/[\\/]/).some(part => /[. ]$/.test(part))) denied()
  const root = normalize(resolve(raw))
  if (root === dirname(root)) denied()
  const target = inspect(root)
  const homes = new Set([join(homedir(), DESKTOP.files.dshHome)])
  if (env.DSH_HOME?.trim()) homes.add(resolve(env.DSH_HOME.trim()))
  const protectedPaths = [join(homedir(), ...DESKTOP.sharedDataDir)]
  for (const home of homes) protectedPaths.push(home, join(home, HOME_DIR))
  for (const path of protectedPaths) if (overlaps(target, inspect(path))) denied()
  verifyStorage(join(root, HOME_DIR), true)
  verifyStorage(join(root, DESKTOP.dataDir), false)
  return requireWindowsPrivateDirectory(root, { create: true })
}
