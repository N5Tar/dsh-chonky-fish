import { execFile as nodeExecFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { parseRemoteUrl } from '../../../core/modules/work-tasks/algorithms/remote-url.js'
import { resolvePosixTool } from '../platform/posix-tool.js'
import { TaskAdapterError } from './registry.js'

const execFile = promisify(nodeExecFile)
const limits = DESKTOP.work.tasks
const DEFAULT_HOST = 'github.com'
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i
const REF = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''
const time = value => {
  const ms = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(ms) && ms >= 0 ? Math.trunc(ms) : 0
}
const iso = value => new Date(Math.max(0, Number(value) || 0)).toISOString()
const safeHost = value => {
  const host = String(value || DEFAULT_HOST).toLowerCase()
  if (!HOST.test(host) || host.includes('..') || host.includes('/') || host.includes(':')) throw new TaskAdapterError('INVALID_HOST')
  return host
}
const safeRef = value => {
  if (typeof value !== 'string' || !REF.test(value) || value.split('/').some(part => part === '.' || part === '..')) {
    throw new TaskAdapterError('INVALID_REMOTE_REF')
  }
  return value
}
const repoPath = (host, remoteRef) => `/repos/${remoteRef.split('/').map(encodeURIComponent).join('/')}`
const cliEnv = (env, host) => {
  const allowed = ['PATH','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME',
    'SystemRoot','TEMP','TMP','TMPDIR','LANG','LC_ALL','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','ALL_PROXY',
    'http_proxy','https_proxy','no_proxy','all_proxy','GH_CONFIG_DIR']
  return Object.fromEntries([...allowed.filter(key => typeof env[key] === 'string').map(key => [key,env[key]]),['GH_HOST',host]])
}

/** Normalize the one-field HTTPS repository URL used by the workbench connector. */
export function normalizeGitHubRepositoryUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new TaskAdapterError('INVALID_REPOSITORY_URL')
  const urlText = value.trim().replace(/\/$/, '')
  let url
  try { url = new URL(urlText) } catch { throw new TaskAdapterError('INVALID_REPOSITORY_URL') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) {
    throw new TaskAdapterError('INVALID_REPOSITORY_URL')
  }
  const parsed = parseRemoteUrl(urlText)
  if (!parsed) throw new TaskAdapterError('INVALID_REPOSITORY_URL')
  return { remoteHost: parsed.host, remoteRef: parsed.remoteRef }
}

function run(exec, command, args, options) {
  return exec(command, args, options)
}

function normalizeTask(item) {
  return {
    externalId: String(item.id), number: String(item.number), url: text(item.html_url, limits.maxUrlChars),
    title: text(item.title, limits.maxTitleChars), body: text(item.body, limits.maxBodyChars),
    remoteState: item.state === 'closed' ? 'closed' : 'open', remoteUpdatedAt: time(item.updated_at),
  }
}

function normalizeComment(item) {
  return {
    externalCommentId: String(item.id), author: text(item.user?.login, limits.maxAuthorChars),
    body: text(item.body, limits.maxCommentChars), createdAt: time(item.created_at), url: text(item.html_url, limits.maxUrlChars),
  }
}

/** GitHub task adapter. Credentials are read for each request and never retained. */
export function createGitHubTaskAdapter({ env = process.env, execFile: exec = nodeExecFile, fetch: fetcher = globalThis.fetch, resolveProgram } = {}) {
  const invoke = promisify(exec)
  const program = async tool => {
    if (typeof resolveProgram === 'function') {
      let resolved
      try { resolved = await resolveProgram(tool) }
      catch (error) {
        if (tool !== 'gh' || !['ENOENT', 'GH_NOT_INSTALLED'].includes(error?.code)) throw error
        throw new TaskAdapterError('GH_NOT_INSTALLED')
      }
      if (!resolved) throw new TaskAdapterError(tool === 'gh' ? 'GH_NOT_INSTALLED' : 'REMOTE_ERROR')
      return resolved
    }
    if (exec === nodeExecFile && process.platform !== 'win32') {
      const resolved = await resolvePosixTool(tool, { env })
      if (!resolved) throw new TaskAdapterError(tool === 'gh' ? 'GH_NOT_INSTALLED' : 'REMOTE_ERROR')
      return resolved
    }
    return tool
  }
  const cliCall = async (host, args) => {
    try {
      const { stdout } = await run(invoke, await program('gh'), args, {
        env: cliEnv(env, host), timeout: limits.requestTimeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
      })
      if (Buffer.byteLength(stdout) > 4 * 1024 * 1024) throw new Error('response too large')
      return JSON.parse(stdout)
    } catch (error) {
      const status = Number(/(?:HTTP|status(?: code)?)\s*(?:=|:)?\s*(\d{3})/i.exec(String(error?.stderr ?? error?.message ?? ''))?.[1]) || 0
      const detail = String(error?.stderr ?? error?.message ?? '')
      throw new TaskAdapterError(error?.code === 'GH_NOT_INSTALLED' ? 'GH_NOT_INSTALLED'
        : error?.code === 'ETIMEDOUT' || /timed? ?out/i.test(detail) ? 'TIMEOUT'
        : error?.code === 4 || /not logged into|gh auth login|authentication required/i.test(detail) ? 'AUTH_REQUIRED'
        : error?.code === 'ENOENT' ? 'ENOENT'
        : status === 401 || status === 403 ? 'AUTH_REQUIRED'
        : status === 404 ? 'NOT_FOUND'
        : 'REMOTE_ERROR',
      'GitHub CLI request failed', status)
    }
  }
  const tokenFor = host => host === DEFAULT_HOST && typeof env.GITHUB_TOKEN === 'string' && env.GITHUB_TOKEN.trim()
    ? env.GITHUB_TOKEN.trim() : ''
  const request = async (host, path, { method = 'GET', body, token: tokenSnapshot } = {}) => {
    const token = tokenSnapshot ?? tokenFor(host)
    if (!token) throw new TaskAdapterError('AUTH_REQUIRED')
    let response
    try {
      const apiBase = host === DEFAULT_HOST ? 'https://api.github.com' : `https://${host}/api/v3`
      response = await fetcher(`${apiBase}${path}`, {
        method, signal: AbortSignal.timeout(limits.requestTimeoutMs),
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    } catch (error) {
      throw new TaskAdapterError(error?.name === 'TimeoutError' ? 'TIMEOUT' : 'REMOTE_ERROR')
    }
    if (response.status === 401 || response.status === 403) throw new TaskAdapterError('AUTH_REQUIRED', 'GitHub authentication failed', response.status)
    if (!response.ok) throw new TaskAdapterError(response.status === 404 ? 'NOT_FOUND' : 'REMOTE_ERROR', 'GitHub request failed', response.status)
    if (response.status === 204) return null
    const limit = 4 * 1024 * 1024
    const declared = Number(response.headers?.get?.('content-length') || 0)
    if (declared > limit) throw new TaskAdapterError('RESPONSE_TOO_LARGE')
    let raw
    if (response.body?.getReader) {
      const reader = response.body.getReader(), chunks = []
      let bytes = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > limit) { await reader.cancel(); throw new TaskAdapterError('RESPONSE_TOO_LARGE') }
          chunks.push(value)
        }
      } finally { reader.releaseLock() }
      raw = new Uint8Array(bytes)
      let offset = 0
      for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.byteLength }
    } else {
      raw = new Uint8Array(await response.arrayBuffer())
      if (raw.byteLength > limit) throw new TaskAdapterError('RESPONSE_TOO_LARGE')
    }
    try { return JSON.parse(new TextDecoder().decode(raw)) } catch { throw new TaskAdapterError('INVALID_RESPONSE') }
  }
  const authenticated = async host => {
    try {
      const user = await cliCall(host, ['api', '/user'])
      if (!user?.login) throw new TaskAdapterError('AUTH_REQUIRED')
      return Object.freeze({ mode: 'gh', user: text(user.login, limits.maxAuthorChars) })
    } catch (error) {
      if (!['ENOENT', 'AUTH_REQUIRED', 'GH_NOT_INSTALLED'].includes(error?.code)) throw error
      const token = tokenFor(host)
      if (!token) throw error?.code === 'ENOENT' ? new TaskAdapterError('GH_NOT_INSTALLED') : error
      const user = await request(host, '/user', { token })
      if (!user?.login) throw new TaskAdapterError('AUTH_REQUIRED')
      return Object.freeze({ mode: 'rest', user: text(user.login, limits.maxAuthorChars), token })
    }
  }
  const api = async (auth, host, path, options) => auth.mode === 'gh'
    ? options?.method && options.method !== 'GET'
      ? cliCall(host, ['api', path, '-X', options.method, ...Object.entries(options.body ?? {}).flatMap(([key, value]) =>
        Array.isArray(value) ? value.map(entry => ['-f', `${key}[]=${entry}`]).flat() : ['-f', `${key}=${value}`])])
      : cliCall(host, ['api', path])
    : request(host, path, { ...options, token: auth.token })
  const writeAuth = async (config, host) => {
    const auth = await authFor(host)
    if (config.assignee && auth.user !== config.assignee) throw new TaskAdapterError('AUTH_REQUIRED', 'Authenticated user does not match assignee')
    return auth
  }
  const checkWriter = (auth, config, result) => {
    const author = text(result?.user?.login, limits.maxAuthorChars)
    if (auth.mode === 'gh' && (!author || author !== auth.user || (config.assignee && author !== config.assignee))) {
      throw new TaskAdapterError('AUTH_REQUIRED', 'Write response author does not match authenticated user')
    }
    return author
  }
  const authFor = async host => authenticated(host)
  const paginate = async (auth, host, path, max = limits.maxChanges, firstPage = 1) => {
    const rows = []
    let truncated = false
    let nextPage = firstPage
    for (let page = firstPage; page < firstPage + limits.maxPages && rows.length < max; page++) {
      const query = `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`
      const part = await api(auth, host, query)
      if (!Array.isArray(part)) throw new TaskAdapterError('INVALID_RESPONSE')
      rows.push(...part.slice(0, max - rows.length))
      nextPage = page + 1
      if (part.length < 100) break
      if (page === firstPage + limits.maxPages - 1 || rows.length >= max) truncated = true
    }
    return { rows, truncated, nextPage }
  }
  const adapter = {
    id: 'github',
    capabilities: Object.freeze({ pullRequest: true, closeTask: true }),
    async detectFromProject(projectPath) {
      if (typeof projectPath !== 'string' || projectPath.length > 4096 || !isAbsolute(projectPath)) return null
      try {
        const { stdout } = await run(invoke, await program('git'), ['-C', projectPath, 'remote', 'get-url', 'origin'], {
          env: cliEnv(env,DEFAULT_HOST), timeout: limits.requestTimeoutMs, maxBuffer: 8192, windowsHide: true,
        })
        const detected = parseRemoteUrl(String(stdout).trim())
        if (detected?.host !== DEFAULT_HOST && detected && !(await authenticated(detected.host).then(() => true, () => false))) return null
        return detected ? { remoteHost: detected.host, remoteRef: detected.remoteRef } : null
      } catch { return null }
    },
    async testConnection(config = {}) {
      const host = safeHost(config.remoteHost ?? config.host ?? DEFAULT_HOST)
      safeRef(config.remoteRef)
      const auth = await authFor(host)
      const repo = await api(auth, host, repoPath(host, config.remoteRef))
      if (!repo?.full_name) throw new TaskAdapterError('NOT_FOUND')
      return { authenticatedUser: auth.user, defaultBranch: text(repo.default_branch, 256) }
    },
    async authenticate(config = {}) {
      const host = safeHost(config.remoteHost ?? config.host ?? DEFAULT_HOST)
      safeRef(config.remoteRef)
      const auth = await authFor(host)
      return { authenticatedUser: auth.user, auth }
    },
    async listChanges(config = {}, cursor = config.since ?? 0) {
      const host = safeHost(config.remoteHost ?? config.host ?? DEFAULT_HOST), remoteRef = safeRef(config.remoteRef)
      if (!/^[A-Za-z0-9-]{1,39}$/.test(config.assignee || '')) throw new TaskAdapterError('INVALID_ASSIGNEE')
      const auth = await authFor(host)
      // One-second overlap covers GitHub's second-resolution `since` boundary;
      // stores deduplicate by externalId/comment ID.
      const since = Math.max(0, (Number(cursor) || 0) - 1000)
      const page = Number.isSafeInteger(config.syncPage) && config.syncPage > 0 ? config.syncPage : 1
      const path = `${repoPath(host, remoteRef)}/issues?state=all&assignee=${encodeURIComponent(config.assignee)}&since=${encodeURIComponent(iso(since))}&sort=updated&direction=asc`
      const changes = []
      const pendingComments = Array.isArray(config.commentPages) ? config.commentPages : []
      const processedProgress = new Set(), commentProgress = [], commentDone = []
      for (const pending of pendingComments) {
        const issueNumber = String(pending?.issueNumber || '')
        if (!/^\d{1,20}$/.test(issueNumber)) continue
        processedProgress.add(issueNumber)
        if (Number(pending.nextPage) === 0) continue
        let issue
        try { issue = await api(auth, host, `${repoPath(host, remoteRef)}/issues/${encodeURIComponent(issueNumber)}`) }
        catch (error) { if (error.code !== 'NOT_FOUND') throw error }
        if (!issue || issue.pull_request) { commentDone.push(issueNumber); continue }
        const start = Number.isSafeInteger(pending.nextPage) && pending.nextPage > 1 ? pending.nextPage : 2
        const comments = await paginate(auth, host, `${repoPath(host, remoteRef)}/issues/${encodeURIComponent(issue.number)}/comments`, limits.maxCommentsPerTask, start)
        changes.push({ task: normalizeTask(issue), comments: comments.rows.map(normalizeComment) })
        if (comments.truncated) commentProgress.push({ issueNumber, nextPage: comments.nextPage })
        else commentDone.push(issueNumber)
      }
      if (commentProgress.length) {
        const stillPending = new Set(commentProgress.map(item => item.issueNumber))
        commentProgress.push(...[...processedProgress].filter(id => !stillPending.has(id) && !commentProgress.some(item => item.issueNumber === id))
          .map(issueNumber => ({ issueNumber, nextPage: 0 })))
        return { changes, commentProgress, cursor: Math.max(Number(cursor) || 0,
          Number(config.syncHighWater) || 0, ...changes.map(change => change.task.remoteUpdatedAt)), nextPage: page,
          authenticatedUser: auth.user, complete: false }
      }
      const issuePage = await paginate(auth, host, path, limits.maxChanges, page)
      const issues = issuePage.rows.filter(item => !item.pull_request)
      let complete = !issuePage.truncated
      let nextPage = issuePage.nextPage
      for (const issue of issues) {
        if (processedProgress.has(String(issue.number))) continue
        const task = normalizeTask(issue)
        const commentPage = await paginate(auth, host, `${repoPath(host, remoteRef)}/issues/${encodeURIComponent(issue.number)}/comments`, limits.maxCommentsPerTask)
        if (commentPage.truncated) {
          complete = false
          commentProgress.push({ issueNumber: String(issue.number), nextPage: commentPage.nextPage })
        }
        changes.push({ task, comments: commentPage.rows.map(normalizeComment) })
      }
      complete &&= commentProgress.length === 0
      commentDone.push(...processedProgress)
      return { changes, commentProgress, commentDone:[...new Set(commentDone)], cursor: Math.max(Number(cursor) || 0, Number(config.syncHighWater) || 0, ...changes.map(change => change.task.remoteUpdatedAt)),
        nextPage: complete ? 1 : commentProgress.length ? page : nextPage, authenticatedUser: auth.user, complete }
    },
    async createTask(config = {}, payload = {}, options = {}) {
      const host = safeHost(config.remoteHost ?? config.host ?? DEFAULT_HOST), remoteRef = safeRef(config.remoteRef)
      if (typeof payload.title !== 'string' || !payload.title.trim() || payload.title.length > limits.maxTitleChars
        || typeof payload.body !== 'string' || payload.body.length > limits.maxBodyChars) throw new TaskAdapterError('INVALID_TASK')
      const auth = options.auth ?? await writeAuth(config,host)
      if (config.assignee && auth.user !== config.assignee) throw new TaskAdapterError('AUTH_REQUIRED')
      const result = await api(auth, host, `${repoPath(host, remoteRef)}/issues`, {
        method: 'POST', body: { title: payload.title, body: payload.body, assignees: config.assignee ? [config.assignee] : [] },
      })
      const author = checkWriter(auth,config,result)
      return { externalId: String(result.id), number: String(result.number), url: text(result.html_url, limits.maxUrlChars), createdAt: time(result.created_at), author }
    },
    async postComment(config = {}, taskRef, body) {
      const host = safeHost(config.remoteHost ?? config.host ?? DEFAULT_HOST), remoteRef = safeRef(config.remoteRef)
      const externalId = typeof taskRef === 'object' ? taskRef?.number : taskRef
      if (!/^\d{1,20}$/.test(String(externalId)) || typeof body !== 'string' || body.length > limits.maxCommentChars) throw new TaskAdapterError('INVALID_COMMENT')
      const auth = await writeAuth(config,host)
      const result = await api(auth, host, `${repoPath(host, remoteRef)}/issues/${externalId}/comments`, { method: 'POST', body: { body } })
      checkWriter(auth,config,result)
      return { externalCommentId: String(result.id), createdAt: time(result.created_at), url: text(result.html_url, limits.maxUrlChars) }
    },
    async findCommentByCid(config = {}, taskRef, taskId, commentId, role) {
      const host = safeHost(config.remoteHost ?? config.host ?? DEFAULT_HOST), remoteRef = safeRef(config.remoteRef)
      const externalId = typeof taskRef === 'object' ? taskRef?.number : taskRef
      if (!/^\d{1,20}$/.test(String(externalId)) || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(taskId || '') ||
          !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(commentId || '') || !['agent','human'].includes(role)) throw new TaskAdapterError('INVALID_COMMENT')
      const auth = await writeAuth(config,host)
      const path = `${repoPath(host, remoteRef)}/issues/${externalId}/comments`
      // Stream one page at a time so a match beyond the normal sync window can
      // short circuit. Absence is returned only after a short page proves EOF.
      for (let page = 1; page <= 10000; page++) {
        const part = await api(auth, host, `${path}?per_page=100&page=${page}`)
        if (!Array.isArray(part)) throw new TaskAdapterError('INVALID_RESPONSE')
        const marker = `<!-- chonkyfish:v1 role=${role} task=${taskId} cid=${commentId} -->`
        const found = part.find(item => typeof item.body === 'string' && item.body.trimEnd().endsWith(marker))
        if (found) return { externalCommentId: String(found.id), author: text(found.user?.login, limits.maxAuthorChars),
          createdAt: time(found.created_at), url: text(found.html_url, limits.maxUrlChars) }
        if (part.length < 100) return null
      }
      throw new TaskAdapterError('COMMENT_SCAN_INCOMPLETE')
    },
    async closeTask(config = {}, taskRef) {
      const host = safeHost(config.remoteHost ?? config.host ?? DEFAULT_HOST), remoteRef = safeRef(config.remoteRef)
      const externalId = typeof taskRef === 'object' ? taskRef?.number : taskRef
      if (!/^\d{1,20}$/.test(String(externalId))) throw new TaskAdapterError('INVALID_TASK_ID')
      const auth = await writeAuth(config,host)
      const result = await api(auth, host, `${repoPath(host, remoteRef)}/issues/${externalId}`, { method: 'PATCH', body: { state: 'closed' } })
      if (result?.closed_by?.login !== auth.user) throw new TaskAdapterError('AUTH_REQUIRED')
      return { ok: true }
    },
    async findPullRequest(config = {}, { head, base } = {}) {
      const host = safeHost(config.remoteHost ?? config.host ?? DEFAULT_HOST), remoteRef = safeRef(config.remoteRef)
      if (typeof head !== 'string' || !head || typeof base !== 'string' || !base) throw new TaskAdapterError('INVALID_PULL_REQUEST')
      const auth = await authFor(host)
      if (config.assignee && auth.user !== config.assignee) throw new TaskAdapterError('AUTH_REQUIRED')
      const [owner] = remoteRef.split('/')
      const searchHead = head.includes(':') ? head : `${owner}:${head}`
      const path = `${repoPath(host, remoteRef)}/pulls?state=all&head=${encodeURIComponent(searchHead)}&base=${encodeURIComponent(base)}`
      const rows = (await paginate(auth, host, path)).rows
      const candidate = rows.find(pr => pr.head?.ref === head && pr.base?.ref === base)
      if (candidate && (candidate.user?.login !== auth.user || (config.assignee && candidate.user?.login !== config.assignee)))
        throw new TaskAdapterError('AUTH_REQUIRED', 'Pull request author does not match authenticated user')
      const result = candidate && (!candidate.head?.repo?.full_name || candidate.head.repo.full_name.toLowerCase() === remoteRef.toLowerCase())
        ? candidate : null
      return result ? { number: String(result.number), url: text(result.html_url, limits.maxUrlChars) } : null
    },
    async createPullRequest(config = {}, payload = {}) {
      const host = safeHost(config.remoteHost ?? config.host ?? DEFAULT_HOST), remoteRef = safeRef(config.remoteRef)
      if (![payload.head, payload.base, payload.title, payload.body].every(value => typeof value === 'string' && value.length <= limits.maxBodyChars)) {
        throw new TaskAdapterError('INVALID_PULL_REQUEST')
      }
      const auth = await writeAuth(config,host)
      try {
        const result = await api(auth, host, `${repoPath(host, remoteRef)}/pulls`, { method: 'POST', body: payload })
        checkWriter(auth,config,result)
        return { number: String(result.number), url: text(result.html_url, limits.maxUrlChars) }
      } catch (error) {
        if (error.status === 422) throw new TaskAdapterError('PULL_REQUEST_EXISTS', 'Pull request may already exist', 422)
        throw error
      }
    },
  }
  return Object.freeze(adapter)
}

export { parseRemoteUrl }
