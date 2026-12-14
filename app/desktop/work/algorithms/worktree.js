import { createHash } from 'node:crypto'

// T3's temporary ref is flat when a branch already occupies the prefix.
export function temporaryBranch(names, token) {
  return (names.has('t3') ? 't3-' : 't3/') + token
}

// Both a file and a folder in refs/heads block the same loose ref. Reserve
// case variants too, including on a case-sensitive clone of a macOS repo.
export function availableBranch(names, requested) {
  const branches = new Set(names.map(name => name.toLowerCase()))
  const blocked = new Set(branches)
  for (const name of branches) {
    for (let i = name.indexOf('/'); i !== -1; i = name.indexOf('/', i + 1)) blocked.add(name.slice(0, i))
  }
  const parts = requested.split('/')
  const conflict = parts.some((_, i) => i > 0 && branches.has(parts.slice(0, i).join('/').toLowerCase()))
  const stem = conflict ? parts.join('-') : requested
  let name = stem
  for (let i = 1; blocked.has(name.toLowerCase()); i++) name = stem + '-' + i
  return name
}

// Keep directory branding independent of the Git ref and its stable digest.
// The readable prefix is bounded in UTF-8 bytes, never mid-code-point.
export function checkoutName(common, branch) {
  const digest = createHash('sha256').update(common + '\0' + branch).digest('hex').slice(0, 16)
  let prefix = 'fish'
  for (const c of '-' + branch.replace(/^(t3|fish)[/-]/, '').replaceAll('/', '-')) {
    if (Buffer.byteLength(prefix + c) > 23) break
    prefix += c
  }
  return prefix + '-' + digest
}
