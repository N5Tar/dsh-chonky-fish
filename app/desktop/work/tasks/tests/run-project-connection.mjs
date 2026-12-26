import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../../database.js'
import { openWorkspace } from '../../store.js'
import { createTaskStore } from '../store.js'
import { TaskAdapterError } from '../../../../shared/task-adapters/registry.js'
import { createGitHubLoginLauncher } from '../../../../shared/platform/github-login.js'
import { resolvePosixTool } from '../../../../shared/platform/posix-tool.js'

const dbDir = mkdtempSync(join(tmpdir(), 'chonkyfish-project-connection-db-'))
const projectPath = mkdtempSync(join(tmpdir(), 'chonkyfish-project-connection-project-'))
const workspace = openDatabase(dbDir)
const { db, transaction } = workspace
const stat = statSync(projectPath, { bigint: true })
const projectId = 'connection-fixture'
db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)')
  .run(projectId, 'isolated fixture', projectPath, String(stat.dev), String(stat.ino))
let calls = []
let failConnection = false
let failLogin = false
const loginHosts = []
const adapter = {
  id: 'github', capabilities: {},
  async detectFromProject(path) {
    calls.push(['detect', path])
    return { remoteHost: 'github.enterprise.test', remoteRef: 'octo/manual' }
  },
  async listChanges() { return { changes: [], cursor: 0, complete: true } },
  async createTask() { throw new Error('not used in connection fixture') },
  async postComment() { throw new Error('not used in connection fixture') },
  async testConnection(config) {
    calls.push(['connect', structuredClone(config)])
    if (failConnection) throw new TaskAdapterError('AUTH_REQUIRED')
    return { authenticatedUser: 'octocat', defaultBranch: 'trunk' }
  },
}
const store = createTaskStore({ db, transaction, adapters: [adapter], enabled: () => true, projectPath: id => id === projectId ? projectPath : '',
  startGitHubLogin: async ({ host }) => {
    loginHosts.push(host)
    if (failLogin) throw new TaskAdapterError('GH_NOT_INSTALLED')
    return { started: true }
  },
})

try {
  let launched
  const launch = createGitHubLoginLauncher({ platform: 'darwin', resolveProgram: async tool => tool === 'gh' ? '/fixture/bin/gh' : '',
    execFile(command, args, options, callback) {
      launched = { command, args, options }
      queueMicrotask(() => callback(null, '', ''))
    },
  })
  const launchResult = await launch({ host: 'github.enterprise.test' })
  assert.deepEqual(launchResult, { started: true })
  assert.equal(launched.command, '/usr/bin/open', 'macOS login launches Terminal through the stubbed opener')
  assert.deepEqual(launched.args.slice(0, 2), ['-a', 'Terminal'])
  const loginScript = readFileSync(launched.args[2], 'utf8')
  assert.match(loginScript, /\/fixture\/bin\/gh' auth login --hostname 'github\.enterprise\.test' --web/,
    'launcher passes the selected GitHub Enterprise host to gh auth login --web')
  assert.equal(launched.options.env.GH_TOKEN, undefined, 'ambient GitHub token is not forwarded to the interactive login')
  assert.equal(launched.options.env.GITHUB_TOKEN, undefined, 'ambient GitHub token is not forwarded to the interactive login')
  rmSync(dirname(launched.args[2]), { recursive: true, force: true })

  const windows = {
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Test User\\Local', SystemRoot: 'C:\\Windows', Gh_Token: 'fixture' },
    resolveProgram: async () => 'C:\\Program Files\\GitHub CLI\\gh.exe',
  }
  const launchWindows = createGitHubLoginLauncher({ ...windows, spawn(command, args, options) {
    launched = { command, args, options }
    const child = new EventEmitter()
    child.unref = () => {}
    queueMicrotask(() => child.emit('spawn'))
    return child
  } })
  assert.deepEqual(await launchWindows({ host: 'github.enterprise.test' }), { started: true })
  assert.equal(launched.command, 'C:\\Test User\\Local\\Microsoft\\WindowsApps\\wt.exe')
  assert.deepEqual(launched.args.slice(0, 4), ['-w', 'new', 'new-tab', '--'])
  assert.equal(launched.options.windowsHide, false)
  assert.equal(launched.options.env.Gh_Token, undefined)
  for (const synchronous of [true, false]) {
    const failed = createGitHubLoginLauncher({ ...windows, spawn() {
      const error = Object.assign(new Error('missing alias'), { code: 'ENOENT' })
      if (synchronous) throw error
      const child = new EventEmitter()
      queueMicrotask(() => child.emit('error', error))
      return child
    } })
    await assert.rejects(failed({ host: 'github.com' }), { code: 'TERMINAL_UNAVAILABLE' })
  }

  const rpcDir = mkdtempSync(join(tmpdir(), 'chonkyfish-project-login-rpc-'))
  const rpcWorkspace = openWorkspace({ directory: rpcDir, protectedRoots: [], tasksEnabled: () => true, taskAdapters: [adapter],
    taskEnvironment: async action => ({ action, gh:false, manager:'winget' }),
    startGitHubLogin: async ({ host }) => {
      assert.equal(host, 'github.enterprise.test', 'openWorkspace forwards the selected site to the login launcher stub')
      throw Object.assign(new Error('未检测到 GitHub CLI (gh)，请安装 GitHub CLI 后再试。'), { code: 'GH_NOT_INSTALLED' })
    },
  })
  try {
    const opened = rpcWorkspace.handle({ requestId: 'open-login-project', type: 'openProject', path: projectPath })
    assert.equal(opened.ok, true)
    const envReply = await rpcWorkspace.handle({ requestId:'env', type:'tasks', input:{action:'environment',projectId:opened.projectId} })
    assert.equal(envReply.data.manager,'winget')
    const reply = await rpcWorkspace.handle({ requestId: 'login-github', type: 'tasks', input: {
      action: 'login', projectId: opened.projectId, adapter: 'github', repositoryUrl: 'https://github.enterprise.test/octo/manual',
    } })
    assert.deepEqual(reply, { requestId: 'login-github', ok: false, code: 'GH_NOT_INSTALLED',
      error: '未检测到 GitHub CLI (gh)，请安装 GitHub CLI 后再试。' },
    'openWorkspace preserves the stable, non-sensitive GitHub CLI failure code and message through the task RPC reply')
    assert.equal(JSON.stringify(reply).includes(projectPath), false, 'RPC error does not disclose the local project path')
  } finally {
    await rpcWorkspace.close()
    rmSync(rpcDir, { recursive: true, force: true })
  }

  const detection = await store.handle({ action: 'detect', projectId })
  assert.deepEqual(detection.detections, [{ adapter: 'github', remoteHost: 'github.enterprise.test', remoteRef: 'octo/manual' }])
  assert.equal(calls[0][1], projectPath, 'origin detection must be scoped to the isolated project fixture')

  const configured = await store.handle({ action: 'configure', projectId, config: {
    adapter: 'github', repositoryUrl: 'https://github.enterprise.test/octo/manual.git', autoDispatch: false,
  } })
  assert.equal(calls.filter(([kind]) => kind === 'connect').length, 1, 'one configure action verifies the connection once')
  assert.deepEqual(calls.at(-1)[1], { adapter: 'github', remoteHost: 'github.enterprise.test', remoteRef: 'octo/manual', assignee: '' }, 'adapter verification uses the normalized repository binding')
  assert.equal(configured.config.remoteHost, 'github.enterprise.test')
  assert.equal(configured.config.remoteRef, 'octo/manual')
  assert.equal(configured.config.assignee, 'octocat', 'local authenticated login supplies the default assignee')
  assert.equal(configured.config.authenticatedUser, 'octocat')
  assert.equal(configured.config.defaultBranch, 'trunk', 'remote default branch supplies the project default')

  const beforeFailure = db.prepare('SELECT * FROM projectTaskConfig WHERE projectId=?').get(projectId)
  const login = await store.handle({ action: 'login', projectId, adapter: 'github', repositoryUrl: 'https://github.enterprise.test/octo/other-repo' })
  assert.deepEqual(login, { started: true }, 'login route reports that the stubbed browser flow started')
  assert.deepEqual(loginHosts, ['github.enterprise.test'], 'login route targets the host selected in the repository URL')
  assert.deepEqual(db.prepare('SELECT * FROM projectTaskConfig WHERE projectId=?').get(projectId), beforeFailure,
    'starting login must leave the existing project connection and config untouched')
  await assert.rejects(() => store.handle({ action: 'login', projectId, adapter: 'gitlab', repositoryUrl: 'https://github.enterprise.test/octo/other-repo' }),
    error => error.code === 'INVALID_ADAPTER')
  await assert.rejects(() => store.handle({ action: 'login', projectId, adapter: 'github', repositoryUrl: 'https://github.enterprise.test/octo' }),
    error => error.code === 'INVALID_REPOSITORY_URL')
  assert.deepEqual(loginHosts, ['github.enterprise.test'], 'invalid repository URLs must not reach the login launcher')
  failLogin = true
  await assert.rejects(() => store.handle({ action: 'login', projectId, adapter: 'github', repositoryUrl: 'https://github.enterprise.test/octo/other-repo' }),
    error => error.code === 'GH_NOT_INSTALLED')
  failLogin = false
  assert.deepEqual(loginHosts, ['github.enterprise.test', 'github.enterprise.test'], 'GitHub CLI failure is surfaced from the stub without touching user auth')
  failConnection = true
  await assert.rejects(() => store.handle({ action: 'configure', projectId, config: {
    adapter: 'github', repositoryUrl: 'https://github.enterprise.test/octo/other-repo', autoDispatch: false,
  } }), error => error.code === 'AUTH_REQUIRED')
  assert.deepEqual(db.prepare('SELECT * FROM projectTaskConfig WHERE projectId=?').get(projectId), beforeFailure,
    'failed verification must not replace the working saved connection')
  failConnection = false

  await assert.rejects(() => store.handle({ action: 'configure', projectId, config: {
    adapter: 'github', repositoryUrl: 'https://github.com/octo/manual', assignee: 'person@example.com',
  } }), error => error.code === 'INVALID_ASSIGNEE')
  assert.deepEqual(db.prepare('SELECT * FROM projectTaskConfig WHERE projectId=?').get(projectId), beforeFailure,
    'invalid expert assignee must not change the saved connection')

  const legacy = await store.handle({ action: 'configure', projectId, config: {
    adapter: 'github', remoteHost: 'github.enterprise.test', remoteRef: 'octo/manual', assignee: 'octocat', defaultBranch: 'trunk',
  } })
  assert.equal(legacy.config.remoteHost, 'github.enterprise.test', 'existing host/ref configs remain readable and writable')
  assert.equal(legacy.config.remoteRef, 'octo/manual')
  const listed = await store.handle({ action: 'list' })
  assert.equal(listed.projects.find(item => item.projectId === projectId)?.config.remoteRef, 'octo/manual',
    'existing host/ref config values remain readable from project storage')

  if (process.platform !== 'win32') {
    const fakeHome = mkdtempSync(join(tmpdir(), 'chonkyfish-posix-tool-'))
    try {
      const safeBin = join(fakeHome, '.local', 'bin')
      const unsafeBin = join(fakeHome, 'unsafe')
      mkdirSync(safeBin, { recursive: true })
      mkdirSync(unsafeBin, { recursive: true })
      const safeGh = join(safeBin, 'fake-gh-tool')
      const unsafeGh = join(unsafeBin, 'fake-gh-tool')
      writeFileSync(safeGh, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      writeFileSync(unsafeGh, '#!/bin/sh\nexit 0\n', { mode: 0o777 })
      chmodSync(unsafeGh, 0o777)
      const resolved = await resolvePosixTool('fake-gh-tool', {
        env: { PATH: `${unsafeBin}:/usr/bin:/bin` },
        homeDir: fakeHome,
      })
      assert.equal(resolved, realpathSync(safeGh),
        'resolvePosixTool skips world-writable binaries and finds executable outside minimal PATH')
      const rejected = await resolvePosixTool('../gh', { env: { PATH: safeBin }, homeDir: fakeHome })
      assert.equal(rejected, '', 'resolvePosixTool rejects invalid tool names')
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }
  }
  console.log('project connection tests passed')
} finally {
  store.shutdown()
  workspace.close()
  rmSync(dbDir, { recursive: true, force: true })
  rmSync(projectPath, { recursive: true, force: true })
}
