// Git is the source of checkout ownership. Never turn a path supplied by a
// renderer into a worktree without consulting the project's own registry.
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep, parse, normalize } from 'node:path'
import { promisify } from 'node:util'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { reject } from './database.js'
import { availableBranch, checkoutName, temporaryBranch } from './algorithms/worktree.js'

const run = promisify(execFile)
const limits = DESKTOP.work
const local = 'refs/heads/', remote = 'refs/remotes/'
const config = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false']
const invalid = '工作树目录已变化或未登记在当前项目中。'
const blocked = 'Git 无法切换分支，请先检查未提交的改动和其他工作树。'

let gitProgramResolver = null
export function setGitProgramResolver(resolver) {
  gitProgramResolver = typeof resolver === 'function' ? resolver : null
}

export async function gitProgram(tool) {
  return gitProgramResolver ? gitProgramResolver(tool) : tool
}

async function git(cwd, args, { optional, signal, error } = {}) {
  signal?.throwIfAborted()
  if (!isAbsolute(cwd)) reject(invalid)
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
    HOME: process.env.HOME, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK, LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_SSH_COMMAND: '/usr/bin/ssh -oBatchMode=yes' }
  if (process.platform === 'win32') {
    const { SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA, TEMP, TMP, ProgramFiles } = process.env
    Object.assign(env, { SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA, TEMP, TMP, ProgramFiles,
      HOME:USERPROFILE, PATH:process.env.PATH, GIT_SSH_COMMAND:'ssh -oBatchMode=yes' })
  }
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'all_proxy']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  try {
    const { stdout } = await run(process.platform === 'win32' ? await gitProgram('git') : '/usr/bin/git', [...config, ...args], {
      cwd, signal, env, windowsHide: true, timeout: limits.gitTimeoutMs, maxBuffer: limits.gitMaxBytes,
    })
    return stdout.replace(/\n$/, '')
  } catch (cause) {
    signal?.throwIfAborted()
    if (optional && Number.isInteger(cause.code)) return null
    // Git diagnostics can contain URLs with credentials and absolute paths.
    reject(error || '无法完成 Git 操作，请检查仓库状态与 Git 安装。')
  }
}

export async function repository(cwd, requireLinked = false) {
  const result = await git(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel',
    '--git-common-dir', '--absolute-git-dir'], { optional: true })
  if (!result) return null
  const [root, common, admin, extra] = result.split('\n')
  if (!root || !common || !admin || extra !== undefined || !isAbsolute(common) || normalize(root) !== await realpath(cwd)) return null
  const shared = await realpath(common)
  const gitDir = await realpath(admin)
  if (requireLinked && shared === gitDir) return null
  if (shared !== gitDir) {
    // A copied .git file may point at another valid linked worktree. Require
    // its registration to point back here before allowing any operation.
    if (dirname(gitDir) !== join(shared, 'worktrees')) return null
    const file = join(gitDir, 'gitdir')
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > limits.maxPathChars * 4) return null
    const backlink = (await readFile(file, 'utf8')).replace(/\r?\n$/, '')
    if (resolve(gitDir, backlink) !== join(root, '.git')) return null
  }
  return shared
}

async function worktrees(cwd, includeMissing = false) {
  const output = await git(cwd, ['worktree', 'list', '--porcelain', '-z'])
  return output.split('\0\0').flatMap((record, index) => {
    const [first, ...fields] = record.split('\0')
    if (!first.startsWith('worktree ') || fields.includes('bare')) return []
    const missing = fields.some(f => f.startsWith('prunable'))
    if (missing && !includeMissing) return []
    const path = normalize(first.slice('worktree '.length))
    const branch = fields.find(f => f.startsWith('branch ' + local))?.slice(7 + local.length) ?? null
    return [{ path, branch, main: index === 0, missing, locked: fields.some(f => f.startsWith('locked')) }]
  })
}

async function inspect(cwd) {
  const common = await repository(cwd)
  if (!common) return null
  const [trees, listing, remoteList] = await Promise.all([
    worktrees(cwd),
    git(cwd, ['for-each-ref', '--sort=-committerdate',
      '--format=%(refname)%09%(symref)%09%(upstream:remotename)%09%(upstream:remoteref)', local, remote]),
    git(cwd, ['remote']),
  ])
  const remotes = remoteList.split('\n').filter(Boolean)
  const primary = remotes.includes('origin') ? 'origin' : remotes[0]
  const rows = listing.split('\n').filter(Boolean).map(line => line.split('\t'))
  const pointer = rows.find(([name]) => name === remote + primary + '/HEAD')?.[1]
  const defaultBranch = pointer?.startsWith(remote + primary + '/') ? pointer.slice((remote + primary + '/').length) : null
  const currentBranch = trees.find(t => t.path === cwd)?.branch ?? null
  const paths = new Map(trees.filter(t => t.branch).map(t => [t.branch, t.path]))
  const tracking = new Map()
  const refs = []
  for (const [full, symbolic, upstream, target] of rows) {
    if (symbolic) continue
    const isRemote = full.startsWith(remote)
    const name = full.slice(isRemote ? remote.length : local.length)
    if (!isRemote && remotes.includes(upstream) && target.startsWith(local)) {
      tracking.set(name, { remoteName: upstream, branch: target.slice(local.length) })
    }
    refs.push({ name, current: !isRemote && currentBranch === name, isRemote,
      isDefault: !!defaultBranch && name === (isRemote ? primary + '/' + defaultBranch : defaultBranch),
      worktreePath: isRemote ? null : paths.get(name) ?? null })
  }
  const priority = r => r.current ? 0 : r.isDefault ? 1 : 2
  refs.sort((a, b) => priority(a) - priority(b) || Number(a.isRemote) - Number(b.isRemote))
  return { common, tracking, remotes, currentBranch, defaultBranch, refs, trees }
}

export async function gitWorktrees(projectPath) {
  const info = await inspect(projectPath)
  if (!info) return { isRepo: false, currentBranch: null, defaultBranch: null, refs: [], worktrees: [],
    hasRemote: false, reason: '请使用 Git 仓库根目录创建工作树。' }
  const { currentBranch, defaultBranch, refs, trees, remotes } = info
  const locals = new Set(refs.filter(r => !r.isRemote).map(r => r.name))
  const visible = refs.filter(r => !r.isRemote || (!locals.has(r.name) &&
    !(r.name.startsWith('origin/') && locals.has(r.name.slice('origin/'.length)))))
  return { isRepo: true, currentBranch, defaultBranch, refs: visible, hasRemote: remotes.length > 0,
    worktrees: trees.map(({ path, branch }) => ({ path, branch })) }
}

async function linkedCheckout(path, common) {
  return await realpath(path) === path && (await lstat(join(path, '.git'))).isFile() && await repository(path, true) === common
}

function managedPath(projectPath, path, root) {
  return isAbsolute(root) && resolve(root) !== parse(resolve(root)).root && path !== projectPath && !projectPath.startsWith(path + sep) &&
    resolve(path) === path && dirname(dirname(path)) === resolve(root)
}

async function dirtyWorktree(path) {
  const status = await git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored', '--ignore-submodules=none'])
  return !!status
}

// A project can be renamed and a branch can change after checkout. Discover
// trees from Git, never by guessing a repo folder or reading the storage root.
export async function managedWorktrees(projectPath, root) {
  if (!isAbsolute(root) || resolve(root) === parse(resolve(root)).root) reject(invalid)
  const common = await repository(projectPath)
  if (!common) return []
  const trees = (await worktrees(projectPath, true)).filter(({ path, main }) =>
    !main && managedPath(projectPath, path, root))
  const pending = trees.values()
  async function probe() {
    for (const tree of pending) {
      tree.unavailable = true
      tree.dirty = false
      if (tree.missing) continue
      try {
        if (!await linkedCheckout(tree.path, common)) continue
        tree.dirty = await dirtyWorktree(tree.path)
        tree.unavailable = false
      } catch { /* A missing or unreadable worktree is never eligible for cleanup. */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(trees.length, limits.maxParallelReads) }, probe))
  return trees.map(({ path, branch, locked, dirty, unavailable }) => ({ path, branch, locked, dirty, unavailable }))
}

export async function checkWorktree(projectPath, path) {
  const tree = (await worktrees(projectPath)).find(item => item.path === path)
  if (!tree || !isAbsolute(path)) reject(invalid)
  const common = await repository(projectPath)
  if (!common) reject(invalid)
  if (tree.main) {
    if (await realpath(path) !== path || (path !== projectPath && await repository(path) !== common)) reject(invalid)
  } else if (!await linkedCheckout(path, common).catch(() => false)) reject(invalid)
  return { path, branch: tree.branch }
}

function splitRemote(remotes, name) {
  const remoteName = remotes.filter(r => name.startsWith(r + '/')).sort((a, b) => b.length - a.length)[0]
  if (remoteName) return { remoteName, branch: name.slice(remoteName.length + 1) }
}

async function startPoint(cwd, repo, { baseRef, isRemote, startFromOrigin = true, signal }) {
  const ref = repo.refs.find(r => r.name === baseRef && r.isRemote === !!isRemote)
  if (!ref) reject('所选基准分支已不存在，请重新选择。')
  let full = (isRemote ? remote : local) + baseRef
  let base = baseRef, startedFromOrigin = false
  if (startFromOrigin) {
    const target = isRemote ? splitRemote(repo.remotes, baseRef)
      : repo.tracking.get(baseRef) ?? (repo.remotes.includes('origin') && { remoteName: 'origin', branch: baseRef })
    if (target) {
      const tracked = target.remoteName + '/' + target.branch
      const fetched = await git(cwd, ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--',
        target.remoteName, '+' + local + target.branch + ':' + remote + tracked], { optional: true, signal })
      if (fetched !== null) { full = remote + tracked; base = tracked; startedFromOrigin = true }
    }
  }
  const sha = await git(cwd, ['rev-parse', '--verify', '--end-of-options', full + '^{commit}'], { signal })
  return { sha, baseRef: base, startedFromOrigin }
}

async function validateBranch(cwd, name) {
  if (typeof name !== 'string' || !name || name.startsWith('-') || name === 'HEAD' || name.includes('\0') ||
      await git(cwd, ['check-ref-format', local + name], { optional: true }) === null) reject('分支名称无效。')
}

async function ensureDirectory(dir) {
  // Reject an existing symlink before creating *any* child beneath it.
  const missing = []
  for (let next = dir; ; next = dirname(next)) {
    const entry = await lstat(next).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (entry) {
      if (!entry.isDirectory() || await realpath(next) !== next) reject('工作树存放目录不可用。')
      break
    }
    missing.push(next)
  }
  for (const next of missing.reverse()) {
    await mkdir(next, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
    if (!(await lstat(next)).isDirectory() || await realpath(next) !== next) reject('工作树存放目录不可用。')
  }
}

async function folder(dir, common, branch) {
  await ensureDirectory(dir)
  const base = join(dir, checkoutName(common, branch))
  let path = base, n = 2
  while (await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error })) path = base + '-' + n++
  return path
}

// Read the checked-out commit, not the user's uncommitted project settings.
// Only the declarative submodule setting applies here, never project scripts.
async function initializeSubmodules(path, signal) {
  const { gitModules, t3Project } = DESKTOP.files
  const modules = await git(path, ['ls-tree', '-z', 'HEAD', '--', gitModules], { signal })
  if (!modules) return
  const raw = await git(path, ['show', 'HEAD:' + t3Project], { optional: true, signal })
  let mode
  try { mode = JSON.parse(raw)?.worktreeSubmodules } catch { /* Same default as absent settings. */ }
  if (mode === 'none') return
  const args = ['submodule', 'update', '--init']
  if (mode !== 'top-level') args.push('--recursive')
  await git(path, args, { signal })
}

export async function createWorktree(projectPath, options, worktreesDir) {
  const { signal } = options
  signal?.throwIfAborted()
  const repo = await inspect(projectPath)
  if (!repo) reject('请使用 Git 仓库根目录创建工作树。')
  const names = new Set(repo.refs.filter(r => !r.isRemote).map(r => r.name))
  const branch = options.branch || temporaryBranch(names, randomBytes(4).toString('hex'))
  await validateBranch(projectPath, branch)
  if (names.has(branch)) reject('此分支已存在，请选择已有工作树或更换分支名。')
  if (!isAbsolute(worktreesDir) || resolve(worktreesDir) === '/') reject('工作树存放目录不可用。')
  const dir = join(worktreesDir, basename(projectPath))
  options.beforeCreate?.(dir)
  const { sha, baseRef, startedFromOrigin } = await startPoint(projectPath, repo, options)
  const path = await folder(dir, repo.common, branch)
  signal?.throwIfAborted()
  // Once Git starts mutating refs, let it finish or roll back. Cancelling
  // the turn still stops naming and prevents the CLI from starting.
  await git(projectPath, ['branch', '--no-track', '--', branch, sha], { error: '无法创建分支，请检查分支名是否冲突。' })
  try {
    signal?.throwIfAborted()
    await git(projectPath, ['worktree', 'add', '--', path, branch], { error: '无法检出工作树，请检查目录及分支占用。' })
  } catch (error) {
    await rollbackCreatedWorktree(projectPath, path, branch, sha, false)
    throw error
  }
  try {
    const result = await finishCheckout(projectPath, path, branch, signal)
    result.baseRef = baseRef
    result.startedFromOrigin = startedFromOrigin
    Object.defineProperty(result, 'creationTip', { value: sha })
    return result
  } catch (error) {
    await rollbackCreatedWorktree(projectPath, path, branch, sha, true)
    throw error
  }
}

// Roll back only the worktree and branch created by this call. The expected
// tip check is compare-and-delete, so a branch changed by another actor stays.
export async function rollbackCreatedWorktree(projectPath, path, branch, creationTip, removeTree = true) {
  if (!path || !branch || !creationTip) return
  let trees
  try { trees = await worktrees(projectPath, true) } catch { return }
  const tree = trees.find(item => item.path === normalize(path))
  if (tree) {
    // A path can be reused between checkout creation and rollback. It only
    // belongs to this call when both its path and branch match our reservation.
    if (tree.branch !== branch || tree.main || !removeTree) return
    await removeWorktree(projectPath, path, null, { force: true }).catch(() => {})
  }
  let remaining
  try { remaining = await worktrees(projectPath, true) } catch { return }
  if (remaining.some(item => item.branch === branch)) return
  await git(projectPath, ['update-ref', '-d', local + branch, creationTip], { optional: true }).catch(() => {})
}

async function finishCheckout(projectPath, path, branch, signal) {
  const result = await checkWorktree(projectPath, path)
  if (result.branch !== branch) reject(invalid)
  try { await initializeSubmodules(path, signal) }
  catch { result.submoduleWarning = true }
  return result
}

// Resume an explicitly cleaned checkout, never a lost or moved one. Unlike
// creation, this must not create a branch, fetch a ref, or choose another path.
export async function restoreWorktree(projectPath, path, branch, root, { signal, beforeCreate } = {}) {
  signal?.throwIfAborted()
  if (!managedPath(projectPath, path, root) || !await repository(projectPath)) reject(invalid)
  await validateBranch(projectPath, branch)
  await beforeCreate?.(path)
  signal?.throwIfAborted()
  const [trees, ref] = await Promise.all([
    worktrees(projectPath, true),
    git(projectPath, ['show-ref', '--verify', '--quiet', local + branch], { optional: true, signal }),
  ])
  if (ref === null) reject('原本地分支已不存在，无法恢复工作树。')
  if (trees.some(tree => tree.path === path || tree.branch === branch)) reject('原目录或分支已有工作树，无法恢复。')
  signal?.throwIfAborted()
  await ensureDirectory(dirname(path))
  // Git accepts an existing empty directory. Reserve our own so an unrelated
  // directory (even empty) or a dangling symlink can never be adopted.
  await mkdir(path, { mode: 0o700 }).catch(() => reject('原工作树目录已存在或无法创建。'))
  const reserved = await lstat(path, { bigint: true })
  if (!reserved.isDirectory() || await realpath(path) !== path) reject(invalid)
  try {
    signal?.throwIfAborted()
    await git(projectPath, ['worktree', 'add', '--no-guess-remote', '--', path, branch],
      { error: '无法恢复工作树，请检查原分支和目录。' })
  } catch (error) {
    const current = await lstat(path, { bigint: true }).catch(() => null)
    if (current?.dev === reserved.dev && current.ino === reserved.ino) await rmdir(path).catch(() => {})
    throw error
  }
  return finishCheckout(projectPath, path, branch, signal)
}

export async function switchBranch(projectPath, currentPath, { branch, create, isRemote, beforeSwitch }) {
  const current = currentPath ?? projectPath
  const repo = await inspect(projectPath)
  if (!repo) reject('请使用 Git 仓库根目录切换分支。')
  await checkWorktree(projectPath, current)
  await validateBranch(projectPath, branch)
  const ref = repo.refs.find(r => r.name === branch && r.isRemote === !!isRemote)
  if (!create && !ref) reject('所选分支已不存在。')
  if (create && (ref || isRemote)) reject('此分支已存在。')
  let name = branch, tracking = false
  if (isRemote) {
    const target = splitRemote(repo.remotes, branch)
    if (!target) reject('无法找到所选远程分支。')
    const existing = [...repo.tracking].find(([, t]) => t.remoteName === target.remoteName && t.branch === target.branch)
    name = existing?.[0] ?? target.branch
    tracking = !existing
    await validateBranch(projectPath, name)
    if (tracking && repo.refs.some(r => !r.isRemote && r.name === name)) reject('同名本地分支未跟踪此远程分支。')
  }
  const held = repo.trees.find(t => t.branch === name)
  if (held && !create && !tracking) {
    const actual = await checkWorktree(projectPath, held.path)
    if (actual.branch !== name) reject(invalid)
    return actual
  }
  const path = ref?.isDefault ? projectPath : current
  const args = create ? ['-c', name] : tracking ? ['--track', '-c', name, remote + branch] : ['--no-guess', '--', name]
  beforeSwitch?.(path)
  await git(path, ['switch', '--no-overwrite-ignore', ...args], { error: blocked })
  const actual = await checkWorktree(projectPath, path)
  if (actual.branch !== name) reject(invalid)
  return actual
}

// Several parallel launches may generate the same title. Reserve the name
// and move the ref in order within one repository, never forcing a rename.
const renames = new Map()
export async function renameWorktreeBranch(projectPath, path, expectedBranch, nextBranch) {
  const key = await repository(projectPath)
  if (!key) reject(invalid)
  const previous = renames.get(key)
  const task = (async () => {
    await previous?.catch(() => {})
    const actual = await checkWorktree(projectPath, path)
    if (actual.branch !== expectedBranch || !expectedBranch) reject('分支已发生变化。')
    if (expectedBranch === nextBranch) return actual
    await validateBranch(path, nextBranch)
    const names = await git(path, ['for-each-ref', '--format=%(refname:strip=2)', local])
    const target = availableBranch(names.split('\n'), nextBranch)
    await git(path, ['branch', '-m', '--', expectedBranch, target], { error: '分支改名失败。' })
    return checkWorktree(projectPath, path)
  })()
  renames.set(key, task)
  try { return await task }
  finally { if (renames.get(key) === task) renames.delete(key) }
}

export async function removeWorktree(projectPath, path, beforeRemove, { force = false } = {}) {
  if (!path || path === projectPath || resolve(path) === resolve(projectPath)) reject('不能删除项目目录。')
  if (!force) await checkWorktree(projectPath, path)
  const trees = await worktrees(projectPath, force)
  const tree = trees.find(t => t.path === path)
  if (!tree || tree.main || projectPath.startsWith(path + sep) || (!force && (!tree.branch || tree.locked))) {
    reject('无法移除当前工作树。')
  }
  if (!force && await dirtyWorktree(path)) reject('工作树还有未提交、未跟踪或被忽略的文件，已保留目录。')
  if (beforeRemove) {
    const latest = (await worktrees(projectPath, force)).find(item => item.path === path)
    if (!latest || latest.main || (!force && (latest.locked || latest.branch !== tree.branch))) reject(invalid)
    await beforeRemove({ path, branch: latest.branch })
  }
  const args = force ? ['worktree', 'remove', '--force', '--force', '--', path] : ['worktree', 'remove', '--', path]
  await git(projectPath, args, { error: force ? '工作树未能移除，请检查 Git 状态。' : '工作树未能安全移除，已保留目录。' })
}

// Clean up any managed Git worktree whose directory is missing, broken or
// unreadable. Removes the residual managed path (without following symlinks)
// if present, then removes only this worktree's Git registration.
export async function removeUnavailableWorktree(projectPath, path, root, beforeRemove, { force = false } = {}) {
  if (!path || path === projectPath || resolve(path) === resolve(projectPath) || !managedPath(projectPath, path, root)) {
    reject('不能删除项目目录或非托管目录。')
  }
  const common = await repository(projectPath)
  if (!common) reject(invalid)
  const tree = (await worktrees(projectPath, true)).find(item => item.path === path)
  if (!tree || tree.main || projectPath.startsWith(path + sep) || (!force && tree.locked)) reject('无法移除当前工作树。')
  const entry = await lstat(path).catch(error => ['ENOENT', 'ENOTDIR'].includes(error.code) ? null : Promise.reject(error))
  if (!force && entry?.isDirectory() && await linkedCheckout(path, common).catch(() => false) && await dirtyWorktree(path).catch(() => true)) {
    reject('工作树还有未提交、未跟踪或被忽略的文件，已保留目录。')
  }
  if (beforeRemove) {
    const latest = (await worktrees(projectPath, true)).find(item => item.path === path)
    if (!latest || latest.main || (!force && (latest.locked || latest.branch !== tree.branch))) reject(invalid)
    await beforeRemove({ path, branch: latest.branch })
  }
  if (entry) {
    const parent = dirname(path)
    if (await realpath(parent) !== parent) reject(invalid)
    if (entry.isSymbolicLink()) {
      await (process.platform === 'win32' ? rmdir(path).catch(() => unlink(path)) : unlink(path))
    } else {
      await rm(path, { recursive: true, force: true })
    }
  }
  const args = force ? ['worktree', 'remove', '--force', '--force', '--', path] : ['worktree', 'remove', '--', path]
  await git(projectPath, args, { optional: true })
  if ((await worktrees(projectPath, true)).some(item => item.path === path)) {
    const adminRoot = join(common, 'worktrees')
    const names = await readdir(adminRoot).catch(() => [])
    const expected = normalize(join(path, '.git'))
    for (const name of names) {
      const adminDir = join(adminRoot, name)
      const backlink = await readFile(join(adminDir, 'gitdir'), 'utf8').then(s => s.replace(/\r?\n$/, '')).catch(() => null)
      if (!backlink || normalize(resolve(adminDir, backlink)) !== expected) continue
      if (!force && await lstat(join(adminDir, 'locked')).catch(() => null)) reject('工作树已锁定。')
      await rm(adminDir, { recursive: true, force: true })
    }
  }
  if ((await worktrees(projectPath, true)).some(item => item.path === path)) {
    reject('工作树未能清理，请检查 Git 状态。')
  }
}
