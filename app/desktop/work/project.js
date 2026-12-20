/** 只检查用户所选目录和祖先的元数据，绑定不赋予执行或文件读取能力。 */
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'

const windows = sep === '\\'
const isRoot = path => dirname(path) === path

function failure(code) {
  return Object.assign(new Error(code), { code })
}

function absolute(value) {
  if (typeof value !== 'string' || !isAbsolute(value) || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)
      || !value.isWellFormed() || value.split(windows ? /[\\/]/ : '/').some(part => part === '.' || part === '..')
      || (windows && (!/^[A-Za-z]:[\\/]/.test(value) || /[<>:"|?*]/.test(value.slice(2)) ||
          value.slice(3).split(/[\\/]/).some(part => /[. ]$/.test(part) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part))))) {
    throw failure('WORK_PROJECT_INVALID')
  }
  const path = normalize(value)
  return isRoot(path) || !path.endsWith(sep) ? path : path.slice(0, -1)
}

const identity = stat => `${stat.dev}:${stat.ino}`
const folded = path => path.normalize('NFD').toUpperCase()
const contains = (parent, child) => child === parent || child.startsWith(isRoot(parent) ? parent : parent + sep)

function inspect(input, allowMissing) {
  const path = absolute(input)
  let existing = path
  let stat
  for (;;) {
    try {
      stat = statSync(existing, { bigint: true })
      break
    } catch (error) {
      if (!allowMissing || error.code !== 'ENOENT' || isRoot(existing)) throw error
      // 尚未建库时保留缺失的后缀。断链或不可核实的祖先不能按普通缺失目录处理。
      if (lstatSync(existing, { throwIfNoEntry: false })) throw error
      existing = dirname(existing)
    }
  }
  if (!stat.isDirectory()) throw failure('WORK_PROJECT_INVALID')
  const real = realpathSync.native(existing)
  const canonical = absolute(join(real, relative(existing, path)))
  const ancestors = new Set()
  // 同时保留经选取路径和真实路径走过的目录身份，覆盖系统别名和卷挂载点。
  for (const start of new Set([existing, real])) {
    for (let dir = start; ; dir = dirname(dir)) {
      ancestors.add(identity(statSync(dir, { bigint: true })))
      if (isRoot(dir)) break
    }
  }
  return {
    stat, canonical, ancestors,
    id: existing === path ? identity(stat) : null,
    paths: new Set([folded(path), folded(canonical)]),
  }
}

function overlaps(project, root) {
  if (root.ancestors.has(project.id) || project.ancestors.has(root.id)) return true
  for (const selected of project.paths) {
    for (const protectedPath of root.paths) {
      if (contains(protectedPath, selected) || contains(selected, protectedPath)) return true
    }
  }
  return false
}

// Check an as-yet nonexistent checkout destination against the same roots
// and aliases as an existing project, before Git creates any directories.
export function checkDestinationPath(path, { protectedRoots }) {
  const target = inspect(path, true)
  if (target.canonical !== path || protectedRoots.some(root => overlaps(target, inspect(root, true)))) {
    throw failure('WORK_PROJECT_PROTECTED')
  }
}

export function bindProject(path, options) {
  let project, protectedPath = false, changed
  try {
    const roots = options?.protectedRoots
    if (!Array.isArray(roots)) throw failure('WORK_PROJECT_INVALID')
    project = inspect(path, false)
    if (isRoot(project.canonical)) throw failure('WORK_PROJECT_INVALID')
    for (const root of roots) {
      if (overlaps(project, inspect(root, true))) protectedPath = true
    }
    changed = identity(statSync(project.canonical, { bigint: true })) !== project.id
      || identity(statSync(path, { bigint: true })) !== project.id
  } catch {
    // 原始文件系统异常可能包含项目或受保护根的完整路径。
    throw failure('WORK_PROJECT_INVALID')
  }
  if (protectedPath) throw failure('WORK_PROJECT_PROTECTED')
  if (changed) throw failure('WORK_PROJECT_CHANGED')
  return {
    path: project.canonical,
    name: basename(project.canonical),
    device: String(project.stat.dev),
    inode: String(project.stat.ino),
  }
}

export function validateProject(binding, options) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) throw failure('WORK_PROJECT_INVALID')
  const current = bindProject(binding.path, options)
  if (Object.keys(current).some(key => current[key] !== binding[key])) throw failure('WORK_PROJECT_CHANGED')
  return true
}

export function sameDirectory(left, right) {
  if (left === right) return true
  if (typeof left !== 'string' || !isAbsolute(left) || typeof right !== 'string' || !isAbsolute(right)) return false
  try {
    const a = statSync(left, { bigint: true })
    const b = statSync(right, { bigint: true })
    return a.isDirectory() && identity(a) === identity(b)
  } catch { return false }
}

// Ancestors and aliases conflict even on case-insensitive or mounted volumes.
export function projectsOverlap(left, right) {
  return overlaps(inspect(left.path, false), inspect(right.path, false))
}
