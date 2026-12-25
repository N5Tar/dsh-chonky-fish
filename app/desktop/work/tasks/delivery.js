import { execFile as nodeExecFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { parseRemoteUrl } from '../../../../core/modules/work-tasks/algorithms/remote-url.js'
import { gitProgram } from '../git-worktrees.js'

const exec = promisify(nodeExecFile)
const defaultRun = async (program, args, options) => exec(await gitProgram(program), args, options)
const unsafeSegment = /[\u0000-\u001f]/
const ignoredDirectories = new Set(['.git', 'node_modules', '.chonkyfish'])
const branchName = value => typeof value === 'string' && value.length <= 240 && !value.startsWith('-')
  && !value.includes('..') && !value.includes('@{') && !/[\s~^:?*\[\\]/.test(value) && !unsafeSegment.test(value)

function cleanEnv() {
  const env = { PATH: process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
    SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
    GIT_SSH_COMMAND: 'ssh -oBatchMode=yes', LC_ALL: 'C' }
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'all_proxy']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

async function execute(cwd, args, { signal, runGit = defaultRun, optional = false } = {}) {
  if (!isAbsolute(cwd)) throw new Error('Invalid task directory')
  signal?.throwIfAborted()
  try {
    const { stdout } = await runGit('git', args, {
      cwd, env: cleanEnv(), signal, timeout: DESKTOP.work.gitTimeoutMs, maxBuffer: DESKTOP.work.gitMaxBytes, windowsHide: true,
    })
    return String(stdout).replace(/\n$/, '')
  } catch (error) {
    signal?.throwIfAborted()
    if (optional && (error?.code === 1 || error?.code === 128)) return null
    throw new Error('Git task delivery could not be verified')
  }
}

function binding(task) {
  if (!task || task.adapter !== 'github' || typeof task.remoteHost !== 'string' || typeof task.remoteRef !== 'string') return null
  return { host: task.remoteHost.toLowerCase(), remoteRef: task.remoteRef.toLowerCase() }
}

async function fileSnapshot(root, { maxFiles, maxBytes }) {
  const entries = []
  let totalBytes = 0
  async function visit(directory, prefix = '') {
    const names = (await readdir(directory)).sort()
    for (const name of names) {
      if (!prefix && ignoredDirectories.has(name)) continue
      const path = join(directory, name), rel = prefix ? `${prefix}/${name}` : name
      const stat = await lstat(path)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) { await visit(path, rel); continue }
      if (!stat.isFile()) continue
      if (entries.length >= maxFiles || totalBytes + stat.size > maxBytes) throw new Error('Task project is too large to snapshot')
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
      try {
        const current = await file.stat()
        if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino) throw new Error('Task file changed during snapshot')
        const digest = createHash('sha256'), buffer = Buffer.alloc(64 * 1024)
        let bytesRead = 0
        while (true) {
          const { bytesRead: count } = await file.read(buffer, 0, buffer.byteLength, bytesRead)
          if (!count) break
          bytesRead += count
          totalBytes += count
          if (bytesRead > stat.size || totalBytes > maxBytes) throw new Error('Task project changed or is too large to snapshot')
          digest.update(buffer.subarray(0, count))
        }
        const after = await file.stat()
        if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('Task file changed during snapshot')
        entries.push([rel, bytesRead, digest.digest('hex')])
      } finally { await file.close() }
    }
  }
  await visit(root)
  return JSON.stringify(entries)
}

export function createTaskDelivery({ runGit = defaultRun, maxFiles = 5000, maxBytes = 64 * 1024 * 1024 } = {}) {
  const git = (cwd, args, options) => execute(cwd, args, { ...options, runGit })
  async function inspect(path, task, signal, { snapshot = false, includeCommits = false } = {}) {
    let root
    try { root = await realpath(path) } catch { return { git: false } }
    const top = await git(root, ['rev-parse', '--show-toplevel'], { signal, optional: true })
    if (!top) return { git: false, root }
    if (await realpath(top).catch(() => '') !== root) throw new Error('Task checkout does not match the bound project')
    const currentBranch = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { signal, optional: true })
    const expectedBranch = task?.branch
    const defaultRef = await git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { signal, optional: true })
    const candidateDefault = defaultRef?.startsWith('origin/') ? defaultRef.slice('origin/'.length) : task?.defaultBranch ?? ''
    const validDefault = branchName(candidateDefault)
    const defaultBranch = validDefault ? candidateDefault : ''
    const branchOk = branchName(expectedBranch) && currentBranch === expectedBranch && currentBranch !== defaultBranch
    const fetchUrls = (await git(root, ['remote', 'get-url', '--all', 'origin'], { signal, optional: true }))?.split('\n').filter(Boolean) ?? []
    const pushUrls = (await git(root, ['remote', 'get-url', '--push', '--all', 'origin'], { signal, optional: true }))?.split('\n').filter(Boolean) ?? []
    const expected = binding(task)
    const remotes = [...fetchUrls, ...pushUrls].map(parseRemoteUrl)
    const matchesRemote = Boolean(expected && fetchUrls.length === 1 && pushUrls.length === 1
      && remotes.every(remote => remote && remote.host === expected.host && remote.remoteRef.toLowerCase() === expected.remoteRef))
    if (!validDefault || !currentBranch || currentBranch === defaultBranch) {
      return { git: true, root, branch: currentBranch, branchOk: false, defaultBranch, base: '', head: '', commits: [], matchesRemote }
    }
    if (!snapshot) return { git: true, root, branch: currentBranch, branchOk, defaultBranch, matchesRemote }
    const remoteHead = await git(root, ['rev-parse', '--verify', '--end-of-options', 'refs/remotes/origin/' + defaultBranch + '^{commit}'], { signal })
    const head = await git(root, ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'], { signal })
    if (!remoteHead || !head) throw new Error('Task branch has no verifiable base')
    let basedOnDefault = false
    try {
      await git(root, ['merge-base', '--is-ancestor', `refs/remotes/origin/${defaultBranch}`, 'HEAD'], { signal })
      basedOnDefault = true
    } catch { basedOnDefault = false }
    if (!includeCommits) return { git: true, isGit:true, root, branch: currentBranch, branchOk, defaultBranch,
      base: remoteHead, head, matchesRemote, basedOnDefault, commits: [] }
    const commitsRaw = await git(root, ['log', '--format=%H%x00%s%x00%aI', '--reverse', `refs/remotes/origin/${defaultBranch}..HEAD`], { signal })
    const commits = commitsRaw ? commitsRaw.split('\n').map(line => {
      const [sha, title, createdAt] = line.split('\0')
      return { sha, title: String(title || '').slice(0, 300), createdAt: Date.parse(createdAt) || 0 }
    }) : []
    return { git: true, isGit:true, root, branch: currentBranch, branchOk, defaultBranch, base: remoteHead, head,
      commits, matchesRemote, basedOnDefault }
  }
  return async function taskDelivery({ path, task, mode, branch, baseline, signal } = {}) {
    if (!['capture', 'read', 'preflight', 'push', 'settle'].includes(mode)) throw new Error('Invalid task delivery mode')
    if (typeof path !== 'string' || path.length > DESKTOP.work.maxPathChars) throw new Error('Invalid task directory')
    if (mode === 'capture') {
      const state = await inspect(path, task, signal, { snapshot: true })
      if (state.git) {
        if (!state.branchOk || !state.matchesRemote) throw new Error('Task checkout or origin is not valid')
        return { baseline: JSON.stringify({ kind: 'git', branch: state.branch, base: state.base, head: state.head }) }
      }
      const root = await realpath(path)
      return { baseline: JSON.stringify({ kind: 'files', digest: await fileSnapshot(root, { maxFiles, maxBytes }) }) }
    }
    const state = await inspect(path, task, signal, { snapshot: mode === 'read' || mode === 'settle',
      includeCommits: mode === 'read' || mode === 'settle' })
    if (mode === 'preflight') return { matchesRemote: state.git && state.matchesRemote }
    if (!state.git) {
      if (mode === 'push') throw new Error('Task push requires a verified Git checkout')
      const root = await realpath(path)
      const current = await fileSnapshot(root, { maxFiles, maxBytes })
      let prior
      try { prior = JSON.parse(baseline || task?.deliveryBaseline || '') } catch { prior = null }
      const changed = prior?.kind === 'files' && prior.digest !== current
      return { changed, waiting: Boolean(task?.waiting), summary: changed ? '项目文件已变更。' : '', baseline: baseline || task?.deliveryBaseline || '' }
    }
    if (branch && branch !== state.branch || !state.branchOk) throw new Error('Task branch is not the active checkout branch')
    if (!state.matchesRemote) {
      throw new Error('Task origin no longer matches the bound remote')
    }
    if (mode === 'read') return { git:true, isGit:true, matchesRemote: true, branch:state.branch, branchOk:state.branchOk,
      defaultBranch:state.defaultBranch, basedOnDefault:state.basedOnDefault, base: state.defaultBranch, baseSha: state.base, head: state.head,
      changed: state.commits.length > 0, waiting: Boolean(task?.waiting), summary: state.commits.map(commit => commit.title).filter(Boolean).join('\n').slice(0, 4000), commits: state.commits }
    if (mode === 'push') {
      // This mode's inspect is the final repository, branch and remote check.
      // The explicit refspec prevents an altered upstream selecting another ref.
      await git(state.root, ['push', '-u', '--no-follow-tags', 'origin', `refs/heads/${state.branch}:refs/heads/${state.branch}`], { signal })
      return { pushed: true, branch: state.branch }
    }
    if (mode === 'settle') {
      let before
      try { before = JSON.parse(baseline || task?.deliveryBaseline || '') } catch { before = null }
      const changed = before?.kind === 'git' ? before.head !== state.head : state.commits.length > 0
      return { changed, waiting: Boolean(task?.waiting), summary: state.commits.map(commit => commit.title).filter(Boolean).join('\n').slice(0, 4000),
        base: state.defaultBranch, baseSha: state.base, head: state.head, commits: state.commits }
    }
    return { matchesRemote: false }
  }
}
