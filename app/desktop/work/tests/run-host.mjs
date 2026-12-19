import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { DESKTOP, HOME_DIR, ROUTES } from '../../../../core/contracts/spec.js'
import { startPageServer } from '../../page-server.js'
import { openWorkspace } from '../store.js'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'cf-private-work-')))
const data = join(home, 'independent'), dsh = join(home, 'shared')
const directory = join(data, DESKTOP.dataDir)
const privateData = join(directory, DESKTOP.files.workDirectory)
const folder = join(home, '客户 <访谈> & 报告')
const personal = join(data, HOME_DIR)
const worker = fileURLToPath(new URL('../host.js', import.meta.url))
const env = { CHONKYFISH_WORK_PLUGINS: 'work.workspace,work.visual,work.inspector', HOME: home, TMPDIR: home, DSH_HOME: dsh, CHONKYFISH_DESKTOP_HOME: data, PATH: home }
const draft = '仅工作窗口可见\n整理访谈提纲 🐳 <img onerror="alert(1)">'
const snapshot = { type: 'snapshot', requestId: 'S' }
const quiet = { warn() {}, info() {} }
const first = () => startPageServer({ homeRoot: data, dshRunning: false, logger: quiet })
function control(s, id, enabled) {
  s.setEnabled({ id, enabled, revision: s.catalog.revision })
}
function denied() {
  const r = spawnSync(process.execPath, [worker], { input: JSON.stringify(snapshot) + '\n', encoding: 'utf8', env, timeout: 5000 })
  assert.equal(r.status, 1)
  assert.equal(r.stdout, '')
  assert.equal(r.stderr, 'WORK_HOST_UNAVAILABLE\n')
}
function launch(plugins = env.CHONKYFISH_WORK_PLUGINS) {
  const processHandle = spawn(process.execPath, [worker], {
    env: { ...env, CHONKYFISH_WORK_PLUGINS: plugins }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = once(processHandle, 'exit')
  const lines = createInterface({ input: processHandle.stdout })[Symbol.asyncIterator]()
  const timer = setTimeout(() => processHandle.kill('SIGKILL'), DESKTOP.plugins.startupTimeoutMs)
  let stderr = '', seq = 0
  processHandle.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  async function read() {
    const next = await lines.next()
    assert.ok(!next.done, stderr)
    return JSON.parse(next.value)
  }
  async function request(type, data = {}, ok = true) {
    const requestId = 'r' + ++seq
    const frame = Buffer.from(JSON.stringify({ requestId, type, ...data }) + '\n')
    const split = frame.indexOf(Buffer.from('🐳')) + 1
    processHandle.stdin.write(frame.subarray(0, split))
    processHandle.stdin.write(frame.subarray(split))
    const result = await read()
    assert.equal(result.requestId, requestId)
    assert.equal(result.ok, ok, result.error || type)
    if (!ok) assert.deepEqual(Object.keys(result).sort(), ['error', 'ok', 'requestId'])
    return result
  }
  async function close() {
    processHandle.stdin.end()
    const [code] = await exited
    clearTimeout(timer)
    assert.equal(code, 0, stderr)
    assert.equal(stderr, '')
  }
  return { request, input: processHandle.stdin, read, close }
}

try {
  mkdirSync(folder)
  const notes = join(folder, '原始记录.md')
  writeFileSync(notes, '保留原始记录')
  const start = await first()
  try {
    assert.ok(start.catalog.active.includes('work.workspace'))
    assert.equal(existsSync(privateData), false)
    control(start, 'work.workspace', false)
    denied()
    assert.ok(start.catalog.active.includes('work.workspace'))
    control(start, 'work.workspace', true)
  } finally { await start.close() }
  const companion = await first()
  const child = launch()
  let projectId, threadId
  try {
    const { request } = child
    assert.ok(companion.catalog.active.includes('work.workspace'))
    const empty = (await request('snapshot')).state
    assert.deepEqual(empty.projects, [])
    assert.deepEqual(empty.threads, [])
    assert.equal(empty.issues, undefined)
    await request('issues', { input: { action: 'create', title: '禁止越权创建' } }, false)
    assert.equal(empty.noticeEnabled, false)
    assert.equal(empty.providers.codex.available, false)
    assert.equal(empty.providers.agy.available, false)
    await request('refreshModels', { provider: 'codex' }, false)
    const refreshed = (await request('refreshModels')).state
    for (const provider of ['codex', 'agy']) {
      assert.deepEqual(refreshed.providers[provider].models, [])
      assert.equal(refreshed.providers[provider].modelsStatus, 'idle')
    }
    assert.equal(refreshed.revision, empty.revision)
    denied() // SQLite 单写
    assert.equal(lstatSync(privateData).mode & 0o077, 0)
    for (const path of [home, directory, personal, privateData, '.', notes]) {
      const refused = await request('openProject', { path }, false)
      assert.ok(!refused.error.includes(home))
    }
    const alias = join(home, 'alias')
    symlinkSync(folder, alias)
    const opened = await request('openProject', { path: alias })
    assert.equal(opened.state.projects[0].path, folder)
    projectId = opened.projectId
    assert.deepEqual(opened.state.threads, [])
    assert.equal((await request('openProject', { path: folder })).projectId, projectId)
    for (const provider of ['claude', 'claude-code', 'codex --help', 'agy acp', 'pi', '']) {
      await request('createThread', { projectId, provider }, false)
      await request('saveSessionDraft', { projectId, provider, threadId: randomUUID(), draft }, false)
    }
    await request('createThread', { projectId, provider: 'codex', command: 'extra' }, false)
    threadId = randomUUID()
    const local = { projectId, threadId, provider: 'codex', draft }
    assert.equal((await request('saveSessionDraft', { ...local, model: 'private-model' })).state.threads[0].model, 'private-model')
    const codex = await request('saveSessionDraft', { ...local, model: '' })
    assert.equal(codex.threadId, threadId)
    assert.equal(codex.state.threads[0].isDraft, true)
    assert.equal(codex.state.threads[0].model, '')
    assert(!('loginRequired' in codex.state.threads[0]))
    assert(!('loginCommand' in codex.state.threads[0]))
    const agy = await request('createThread', { projectId, provider: 'agy' })
    const saved = await request('saveDraft', { threadId, draft })
    assert.equal(saved.state.threads.find(t => t.id === threadId).draft, draft)
    assert.deepEqual(saved.state.threads.find(t => t.id === threadId).messages, [])
    assert.equal(saved.state.threads.find(t => t.id === agy.threadId).draft, '')
    await request('startTurn', { threadId, draft, inputId: 'disabled' }, false)
    await request('setNotice', { level: 'all' }, false)
    await request('saveDraft', { threadId, draft: 'x'.repeat(DESKTOP.work.maxDraftChars + 1) }, false)
    await request('saveDraft', { threadId, draft, provider: 'agy' }, false)
    await request('saveDraft', { threadId, draft, model: 'private-model' })
    for (const type of ['startTurn', 'answer', 'cancel', 'exec', 'plugins.set', 'send', 'chooseProject']) {
      await request(type, { threadId }, false)
    }
    child.input.write('x'.repeat(DESKTOP.work.maxRequestBytes + 1) + '\n{\n')
    assert.equal((await child.read()).ok, false)
    assert.equal((await child.read()).ok, false)
    assert.equal((await request('snapshot')).state.threads.length, 2)
    assert(!readdirSync(privateData, { withFileTypes: true }).some(entry => entry.isDirectory()))
    await request('saveSessionDraft', { ...local, threadId: agy.threadId })
    await request('deleteThread', { threadId: agy.threadId })
    assert.deepEqual((await request('snapshot')).state.threads.map(item => item.id), [threadId])
    for (const route of [DESKTOP.routes.chat, ROUTES.state, DESKTOP.routes.hostStatus, DESKTOP.routes.plugins, DESKTOP.routes.page]) {
      const text = await fetch('http://127.0.0.1:' + companion.port + route).then(r => r.text())
      for (const value of [threadId, projectId, folder, '整理访谈提纲']) assert.ok(!text.includes(value), route)
    }
    assert.ok(!companion.runtime.tools.available().some(tool => tool.name.startsWith('work')))
    assert.ok(!companion.runtime.routes.list().some(route => route.path.includes('work')))
    assert.deepEqual(companion.runtime.getEntries(), [])
    // 实际打包再回导，验证双向迁移不会碰独立工作库或修改私有启用项。
    const migration = companion.modules.migration.service
    const { exportId } = await migration.prepareExport()
    const archive = await migration.download(exportId)
    for (const value of [threadId, projectId, folder, '整理访谈提纲', 'work.workspace', DESKTOP.files.workStore]) {
      assert.equal(archive.includes(Buffer.from(value)), false)
    }
    const selection = join(directory, DESKTOP.files.pluginState)
    const grants = readFileSync(selection)
    const { importId } = await migration.inspect(archive)
    await migration.commit(importId)
    assert.deepEqual(readFileSync(selection), grants)
    assert.equal((await request('snapshot')).state.threads[0].draft, draft)
    control(companion, 'companion.state', false)
  } finally { await child.close(); await companion.close() }
  console.log('ok 工作进程单写、目录边界、两种草稿、输入校验、禁止执行、与陪伴双向隔离')

  const offline = await first()
  const reopened = launch(env.CHONKYFISH_WORK_PLUGINS + ',work.issues')
  try {
    assert.ok(!offline.catalog.active.includes('companion.chat'))
    assert.ok(offline.catalog.active.includes('work.workspace'))
    const { request } = reopened
    const restored = (await request('snapshot')).state
    assert.equal(restored.threads.length, 1)
    assert.equal(restored.threads[0].draft, draft)
    assert.equal(restored.threads[0].isDraft, true)
    assert.deepEqual(restored.issues, [])
    const issue = (await request('issues', { threadId, input: { action: 'create', title: '离线目标' } })).data
    assert.deepEqual(issue.threadIds, [threadId])
    const oldPath = join(home, '移动后的资料')
    renameSync(folder, oldPath)
    mkdirSync(folder)
    assert.ok((await request('snapshot')).state.projects[0].unavailable)
    await request('createThread', { projectId, provider: 'codex' }, false)
    await request('saveSessionDraft', { threadId, projectId, provider: 'agy', draft }, false)
    const rebound = await request('openProject', { path: folder })
    assert.equal(rebound.projectId, projectId)
    assert.equal(rebound.state.threads[0].draft, draft)
    assert(!rebound.state.projects[0].unavailable)
    await request('saveSessionDraft', { threadId, projectId, provider: 'codex', draft: '离线草稿' })
    await request('saveDraft', { threadId, draft: '本机仍可修改' })
    const cleared = await request('removeProject', { projectId })
    assert.deepEqual(cleared.state.projects, [])
    assert.deepEqual(cleared.state.threads, [])
    assert.deepEqual(cleared.state.issues[0].threadIds, [])
    const read = { input: { action: 'read', issueId: issue.id } }
    assert.equal((await request('issues', read)).data.title, '离线目标')
    control(offline, 'work.issues', false)
    await request('issues', read, false)
    assert.equal((await request('snapshot')).state.issues, undefined)
    assert.equal(readFileSync(join(oldPath, '原始记录.md'), 'utf8'), '保留原始记录')
    // A draft can change projects before its first turn. The client cannot supply a scratch path.
    await request('openScratch', { path: folder }, false)
    const scratch = await request('openScratch')
    const scratchRoot = join(data, DESKTOP.files.workScratch)
    assert.equal(scratch.state.projects[0].path, scratchRoot)
    assert.equal(lstatSync(scratchRoot).mode & 0o077, 0)
    const normal = await request('openProject', { path: folder })
    const saved = { projectId: normal.projectId, threadId: randomUUID(), draft, provider: 'codex' }
    await request('saveSessionDraft', saved)
    const moved = await request('moveSessionDraft', {
      projectId: normal.projectId, targetProjectId: scratch.projectId, threadId: saved.threadId,
    })
    assert.equal(moved.state.threads[0].draft, draft)
    assert.equal(moved.state.threads[0].projectId, scratch.projectId)
    assert.deepEqual(readdirSync(scratchRoot), [])
    control(offline, 'work.workspace', false)
  } finally { await reopened.close(); await offline.close() }
  denied()
  assert.ok(existsSync(privateData))
  console.log('ok 陪伴停用、重启恢复、识别目录替换，删除本地记录保留原始文件，撤权后拒绝新进程')

  const dir = join(home, 'control')
  mkdirSync(dir)
  const link = join(dir, DESKTOP.files.workDirectory)
  symlinkSync(folder, link)
  assert.throws(() => openWorkspace({ directory: dir, protectedRoots: [] }))
  assert.ok(!existsSync(join(folder, DESKTOP.files.workStore)))
} finally { rmSync(home, { recursive: true, force: true }) }
