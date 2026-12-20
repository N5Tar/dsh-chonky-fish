/** Offline Windows regression. No user data, account, installed CLI or model needed. */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { createPluginHost } from '../../../desktop/plugin-host.js'
import { launchCli } from '../../../desktop/work/cli.js'
import { threadParams, codex } from '../../../desktop/work/protocol/codex.js'
import { promptBlocks } from '../../../desktop/work/protocol/attachments.js'
import { issueBudget, issueSnapshot } from '../issues.js'
import { handleCodexApproval } from '../../../desktop/work/protocol/codex-approval.js'
import { windowsRunner, windowsWorkspace, windowsWorkPlugins } from '../../../desktop/work/windows-session.js'
import { openWorkspace } from '../../../desktop/work/store.js'
import { encodeDraft } from '../../../desktop/work/algorithms/composer.js'
import { defaults } from '../../../desktop/work/algorithms/provider-settings.js'
import { createWorkspace } from '../../../macos/work/workspace.js'
import { requireWindowsPrivateDirectory, requireWindowsPrivateFile, windowsCodex } from '../../../shared/platform/windows-work-security.js'
import { windowsPlugins } from '../../host/plugins.js'

if (process.platform !== 'win32') throw new Error('Windows work tests require Windows')
const host = fileURLToPath(new URL('../../../desktop/work/host.js', import.meta.url))
const base = () => mkdtempSync(join(tmpdir(), 'fish-win-work-'))
const workIds = windowsWorkPlugins.map(entry => entry.id)
const env = (temp, data) => ({
  SystemRoot: process.env.SystemRoot, USERPROFILE: temp, LOCALAPPDATA: temp, TEMP: temp, TMP: temp,
  ProgramFiles: process.env.ProgramFiles,
  CHONKYFISH_DESKTOP_HOME: data, DSH_HOME: join(temp, 'DSH'), CHONKYFISH_WORK_PLUGINS: workIds.join(','),
})

test('bounded Windows project binding rejects drive roots, UNC, traversal, and junctions into private data', () => {
  const folder = base()
  try {
    const normal = join(folder, '项目 空格')
    const data = join(folder, 'data')
    mkdirSync(normal)
    mkdirSync(data)
    const alias = join(folder, 'alias')
    symlinkSync(data, alias, 'junction')
    // A node:test timeout cannot stop a synchronous ancestor walk.
    const script = [
      "import assert from 'node:assert/strict'",
      "import {bindProject,checkDestinationPath} from " + JSON.stringify(new URL('../../../desktop/work/project.js', import.meta.url).href),
      'const [normal, data, bad] = ' + JSON.stringify([normal, data, [
        parse(folder).root, '\\\\invalid\\share\\project', folder + '\\data\\..\\项目 空格',
        normal + ':stream', alias, data.toUpperCase(), folder,
      ]]),
      'const options = {protectedRoots:[data]}',
      'assert.equal(bindProject(normal, options).name, "项目 空格")',
      'for (const input of bad) assert.throws(() => bindProject(input, options))',
      'assert.throws(() => checkDestinationPath(data + "\\\\missing", options))',
    ].join('\n')
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 5000, encoding: 'utf8' })
    assert.equal(r.status, 0, r.error?.message || r.stderr)
  } finally { rmSync(folder, { recursive: true, force: true }) }
})

test('private Windows directory protects children and fails closed for junctions and hard links', () => {
  const root = base()
  try {
    const path = requireWindowsPrivateDirectory(join(root, "资料 & '[]", 'workspace'), { create: true })
    const key = join(path, 'key')
    writeFileSync(key, randomUUID())
    requireWindowsPrivateFile(key)
    linkSync(key, join(root, 'alias'))
    assert.throws(() => requireWindowsPrivateFile(key))
    const junction = join(root, 'link')
    symlinkSync(path, junction, 'junction')
    assert.throws(() => requireWindowsPrivateDirectory(junction))
    assert.throws(() => requireWindowsPrivateDirectory(join(junction, 'child'), { create: true }))
    assert.throws(() => windowsCodex('codex', key))
    assert.throws(() => launchCli('codex', root, null, {}, { windowsReadOnly: true, args: ['--force'] }))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

function start(temp, data) {
  const child = spawn(process.execPath, [host], { env: env(temp, data), windowsHide: true, timeout: 30000 })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const ended = once(child, 'exit')
  let error = ''
  child.stderr.on('data', part => { error += part })
  return {
    async send(type, fields = {}, ok = true) {
      const requestId = randomUUID()
      child.stdin.write(JSON.stringify({ type, requestId, ...fields }) + '\n')
      let result
      do {
        const line = await lines.next()
        assert(!line.done, error || 'worker exited before its response')
        result = JSON.parse(line.value)
      } while (result.type === 'update')
      assert.equal(result.requestId, requestId)
      assert.equal(result.ok, ok, result.error || type)
      return result
    },
    async close() {
      child.stdin.end()
      const [status] = await ended
      assert.equal(status, 0, error)
    },
  }
}

test('window and persisted grants, stdio, project, draft, history, revoke and process shutdown', async () => {
  const temp = base()
  const data = join(temp, '安全 工作区')
  const dir = join(data, DESKTOP.dataDir)
  const path = join(temp, 'project')
  let worker
  try {
    requireWindowsPrivateDirectory(data, { create: true })
    mkdirSync(dir)
    mkdirSync(path)
    const definitions = windowsPlugins.filter(plugin => workIds.includes(plugin.id))
      .map(plugin => ({ ...plugin, start() {} }))
    const parent = createPluginHost({ definitions, directory: dir })
    await parent.start({})
    assert(!parent.catalog.active.includes('work.codex'))
    const failed = spawnSync(process.execPath, [host], {
      env: { ...env(temp, data), CHONKYFISH_WORK_PLUGINS: 'work.workspace' },
      input: '{"type":"snapshot","requestId":"none"}\n', encoding: 'utf8', timeout: 12000,
    })
    assert.equal(failed.status, 1)
    assert.equal(failed.stdout, '')
    worker = start(temp, data)
    const initial = (await worker.send('snapshot')).state
    assert.equal(initial.supportsWorktrees, false)
    assert.equal(initial.noticeEnabled, false)
    assert.equal(initial.noticeLevel, 'off')
    assert.equal(initial.providers.codex.available, false)
    assert.match(initial.providers.codex.reason, /插件管理/)
    assert.equal(initial.providerSettings, true)
    assert.equal(initial.textGeneration, undefined)
    assert.deepEqual(initial.issues, [])
    assert.deepEqual(Object.keys(initial.providers), ['codex'])
    assert.deepEqual((await worker.send('providerSettings', { input: { action: 'read' } })).data.map(row => row.id), ['codex'])
    for (const action of ['login', 'add', 'textGenerators', 'usage', 'update']) {
      await worker.send('providerSettings', { input: { action, id: 'codex' } }, false)
    }
    for (const setup of [{ binaryPath: 'other' }, { launchArgs: '--force' }, { environment: [{ name: 'KEY', value: 'secret' }] }]) {
      await worker.send('providerSettings', { input: { action: 'save', id: 'codex', config: { ...defaults('codex'), ...setup } } }, false)
    }
    const config = { ...defaults('codex'), favorites: ['local'], customModels: [{ id: 'local', name: '测试模型' }] }
    await worker.send('providerSettings', { input: { action: 'save', id: 'codex', config } })
    const models = (await worker.send('loadModels')).state.providers.codex
    assert.equal(models.available, false)
    assert.equal(models.models[0].favorite, true)
    assert.equal(models.models[0].name, '测试模型')
    await worker.send('openProject', { path: data }, false)
    await worker.send('openProject', { path: dir }, false)
    const { projectId } = await worker.send('openProject', { path })
    assert.equal((await worker.send('openProject', { path })).projectId, projectId)
    const scope = { action: 'scope', id: 'codex', projects: [projectId] }
    const scoped = await worker.send('providerSettings', { input: { ...scope, enabled: false } })
    assert.equal(scoped.state.providers.codex.overrides[projectId], false)
    await worker.send('providerSettings', { input: { ...scope, enabled: null } })
    mkdirSync(join(path, '子 目录'))
    writeFileSync(join(path, '子 目录', '说明.md'), '示例文本\n<script>test</script>')
    writeFileSync(join(path, 'credentials.json'), '{}')
    writeFileSync(join(path, '.env'), 'secret')
    writeFileSync(join(path, 'hidden.txt'), 'hidden')
    const hidden = spawnSync(join(process.env.SystemRoot, 'System32', 'attrib.exe'), ['+h', join(path, 'hidden.txt')])
    assert.equal(hidden.status, 0)
    writeFileSync(join(path, 'large.txt'), Buffer.alloc(DESKTOP.work.maxFileBytes + 1))
    writeFileSync(join(path, 'binary.txt'), Buffer.from([0, 1, 2]))
    writeFileSync(join(data, 'outside.txt'), 'private')
    symlinkSync(data, join(path, 'junction'), 'junction')
    linkSync(join(data, 'outside.txt'), join(path, 'linked.txt'))
    const list = await worker.send('listFiles', { projectId, path: '' })
    assert.deepEqual(list.entries, [{ name: '子 目录', directory: true }, { name: 'binary.txt', directory: false }])
    const file = await worker.send('readFile', { projectId, path: '子 目录/说明.md' })
    assert.equal(file.text, '示例文本\n<script>test</script>')
    for (const value of ['.env', 'credentials.json', 'hidden.txt', 'large.txt', 'binary.txt', 'linked.txt',
      'junction/outside.txt', 'x:alternate', '../outside.txt', 'x//y.txt', 'x\\y.txt', join(data, 'outside.txt')]) {
      const refusal = await worker.send('readFile', { projectId, path: value }, false)
      assert(!JSON.stringify(refusal).includes(value))
    }
    await worker.send('gitPreview', { projectId }, false)
    parent.setEnabled({ revision: parent.catalog.revision, id: 'work.files', enabled: false })
    await worker.send('listFiles', { projectId, path: '' }, false)
    parent.setEnabled({ revision: parent.catalog.revision, id: 'work.files', enabled: true })
    renameSync(path, path + '-old')
    mkdirSync(path)
    await worker.send('listFiles', { projectId, path: '' }, false)
    rmSync(path, { recursive: true })
    renameSync(path + '-old', path)
    rmSync(join(path, 'linked.txt'))
    rmSync(join(path, 'junction'), { recursive: true })
    const { threadId } = await worker.send('createThread', { projectId, provider: 'codex' })
    const draft = '我的项目 🍊\n一条离线草稿'
    await worker.send('saveDraft', { threadId, draft })
    const noNotice = await worker.send('setNotice', { level: 'all' }, false)
    assert.deepEqual(Object.keys(noNotice).sort(), ['error', 'ok', 'requestId'])
    assert(!noNotice.error.includes(draft) && !noNotice.error.includes(path))
    await worker.send('saveDraft', { threadId, draft: 'bad\x1efish-files:[]' }, false)
    await worker.send('startTurn', { threadId, draft, inputId: randomUUID() }, false)
    await worker.send('createThread', { projectId, provider: 'agy' }, false)
    await worker.send('saveDraft', { threadId, draft: encodeDraft('附件', [{ path, kind: 'folder' }]) }, false)
    const issue = (await worker.send('issues', { threadId, input: { action: 'create', title: '本地议题' } })).data
    assert.deepEqual(issue.threadIds, [threadId])
    await worker.send('saveDraft', { threadId, draft: encodeDraft('引用', [], null, null, issue) })
    await worker.send('saveDraft', { threadId, draft })
    await worker.send('deleteThread', { threadId, deleteWorktree: true }, false)
    await worker.send('openScratch')
    await worker.close()
    parent.setEnabled({ revision: parent.catalog.revision, id: 'work.details', enabled: true })
    const git = join(path, DESKTOP.files.gitMetadata)
    mkdirSync(join(git, 'refs', 'heads'), { recursive: true })
    mkdirSync(join(git, 'objects'))
    writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/test-read-only\n')
    worker = start(temp, data)
    const { state } = await worker.send('snapshot')
    assert.equal(state.threads[0].draft, draft)
    assert.equal(state.threads[0].id, threadId)
    assert.equal(state.noticeLevel, 'off')
    assert.equal(state.providers.codex.models[0].id, 'local')
    assert.equal(state.details, true)
    assert.equal(state.issues[0].id, issue.id)
    parent.setEnabled({ revision: parent.catalog.revision, id: 'work.issues', enabled: false })
    await worker.send('issues', { input: { action: 'read', issueId: issue.id } }, false)
    await worker.send('saveDraft', { threadId, draft: encodeDraft('引用', [], null, null, issue) }, false)
    const diff = await worker.send('gitPreview', { projectId })
    assert.deepEqual(Object.keys(diff).sort(), ['ok', 'requestId', 'text'])
    assert(!diff.text.includes(draft) && !diff.text.includes(path))
    let trusted = false
    try {
      const bytes = readFileSync(join(process.env.ProgramFiles, ...DESKTOP.windows.gitBinary))
      trusted = DESKTOP.windows.gitSha256.includes(createHash('sha256').update(bytes).digest('hex'))
    } catch { /* Git is optional on a clean machine. */ }
    if (trusted) assert.match(diff.text, /test-read-only/)
    else assert.match(diff.text, /Git for Windows/)
    const details = { threadId, projectId, workspaceId: '', input: { action: 'info' } }
    const result = (await worker.send('threadDetails', details)).data
    if (trusted) assert.equal(result.git.branch, 'test-read-only')
    else assert.match(result.gitError, /Git for Windows/)
    for (const action of ['read', 'git', 'run', 'imports', 'stopServer']) {
      await worker.send('threadDetails', { ...details, input: { action } }, false)
    }
    await worker.send('threadDetails', { ...details, workspaceId: 'wrong' }, false)
    await worker.send('gitPreview', { projectId, path }, false)
    parent.setEnabled({ revision: parent.catalog.revision, id: 'work.details', enabled: false })
    await worker.send('threadDetails', details, false)
    await worker.send('gitPreview', { projectId }, false)
    assert.deepEqual((await worker.send('history', { threadId, before: 'latest' })).messages, [])
    parent.setEnabled({ revision: parent.catalog.revision, id: 'work.workspace', enabled: false })
    await worker.send('snapshot', {}, false)
    await worker.close()
    worker = null
    await parent.close()
    assert(!readFileSync(join(dir, DESKTOP.files.pluginState), 'utf8').includes(draft))
  } finally {
    try { await worker?.close() } finally { rmSync(temp, { recursive: true, force: true, maxRetries: 3 }) }
  }
})

test('macOS workspace controller drives the Windows store through draft, follow-up, issues and fork', async t => {
  const temp = base()
  const directory = join(temp, 'data'), path = join(temp, '项目')
  mkdirSync(directory)
  mkdirSync(path)
  const runner = windowsRunner(() => false, directory)
  const calls = []
  // Only the CLI is simulated. Use real store transactions, request validation,
  // response projections and the unmodified macOS client state machine.
  runner.inspect = id => ({ available: id === 'codex', model: '' })
  runner.run = options => {
    const result = Promise.withResolvers()
    const finish = status => result.resolve({ status })
    calls.push({ ...options, finish })
    options.signal.addEventListener('abort', () => finish('cancelled'))
    options.onEvent({ type: 'session', sessionId: 'session-' + options.threadId })
    return result.promise
  }
  let granted = true
  const store = openWorkspace({ directory, runner, protectedRoots: [], issuesEnabled: () => granted, allowTextGeneration: false })
  const host = windowsWorkspace(store, () => true)
  t.after(async () => {
    await host.close()
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
  })
  const sent = []
  const client = createWorkspace({
    prefix: '123-456', maxDraftChars: DESKTOP.work.maxDraftChars, maxTitleChars: DESKTOP.work.maxTitleChars,
    changed() {}, post(message) {
      sent.push(message.type)
      const request = message.type === 'chooseProject' ? { ...message, type: 'openProject', path } : message
      Promise.resolve(host.handle(request)).then(reply => client.receive(reply))
    },
  })
  host.subscribe(frame => client.receive(frame))
  async function action(type, data) {
    client.action(type, data)
    await setImmediate()
    const view = client.view()
    assert.equal(view.error || view.saveError, '', type + ': ' + (view.error || view.saveError))
    return view
  }
  assert((await action('snapshot')).ready)
  const { project, thread } = await action('chooseProject')
  assert.equal(project.name, '项目')
  await action('setFollowUpMode', 'queue')
  client.editDraft('第一条')
  assert(await client.flush())
  assert.equal(client.view().thread.id, thread.id)
  await action('startTurn')
  assert.equal(calls[0].text, '第一条')
  client.editDraft('补充')
  const queued = await action('followUp', 'queue')
  assert.equal(queued.thread.followUps[0].text, '补充')
  await action('manageFollowUp', { action: 'remove', id: queued.thread.followUps[0].id })
  calls[0].onEvent({ type: 'delta', text: '工作结果，仅供自己查看' })
  calls[0].finish('completed')
  await setImmediate()
  const { thread: done } = await action('snapshot')
  const messageId = done.messages.at(-1).id
  const issue = await client.issues({ action: 'create', title: '项目进展' }, thread.id)
  const selection = { text: '工作结果', start: 0, end: 4, prefix: '', suffix: '，' }
  await client.issues({ action: 'publish', issueId: issue.id, messageId, selection }, thread.id)
  const shared = await client.issues({ action: 'read', issueId: issue.id })
  assert.equal(shared.notes[0].text, '工作结果')
  const reply = encodeDraft('继续', [], { messageId, text: '工作结果', agents: [] })
  client.editDraft(reply)
  assert(await client.flush())
  assert.equal(client.view().thread.draft, reply)
  const excerpt = encodeDraft('\ufffc', [], null, [{ offset: 0, citation: {
    version: 1, threadId: thread.id, messageId, text: '结果', start: 2, end: 4, prefix: '工作', suffix: '', comment: '说明',
  } }])
  client.editDraft(excerpt)
  assert(await client.flush())
  assert.equal(client.view().thread.draft, excerpt)
  const fork = await action('forkThread', messageId)
  assert.equal(fork.thread.forkedFrom.threadId, thread.id)
  const index = await client.history.index('latest')
  assert(index)
  assert(sent.includes('saveSessionDraft') && sent.includes('saveDraft'))
  const quoted = encodeDraft('看一下进展', [], undefined, undefined, issue)
  client.editDraft(quoted)
  assert(await client.flush())
  await action('startTurn')
  const call = calls[1]
  const options = { ...call, issueSnapshot: issueSnapshot(call) }
  const blocks = promptBlocks(call.text, 'codex', options)
  assert.equal(blocks[0].text, '看一下进展')
  assert.match(blocks[1].text, /工作结果/)
  assert.doesNotMatch(blocks[1].text, /仅供自己查看|CHONKYFISH_ISSUE/)
  assert.deepEqual(promptBlocks('普通追加', 'codex', options), [{ type: 'text', text: '普通追加' }])
  assert.throws(() => options.issueSnapshot(issue.id + 1), /议题/)
  granted = false
  assert.throws(() => promptBlocks(call.text, 'codex', options), /停用/)
  call.finish('completed')
  await setImmediate()
})

test('issue references merge transport pages, charge the context budget and never truncate or read after revocation', () => {
  const readIssue = (id, cursor) => ({ id, title: '示例', notes: [
    { id: 2, text: cursor ? '末尾' : 'x'.repeat(DESKTOP.work.issues.toolPageChars), visuals: 'excluded' },
  ], next: cursor ? undefined : '2:4000' })
  const quoted = issueSnapshot({ canApprove: () => true, readIssue })(5)
  const { notes } = JSON.parse(quoted.split('\n').at(-1))
  assert.deepEqual(notes, [{ id: 2, text: 'x'.repeat(DESKTOP.work.issues.toolPageChars) + '末尾' }])
  assert.equal(issueBudget(5, readIssue, 100), 0)
  const budget = DESKTOP.work.handoff.tokenCap
  assert.equal(issueBudget(5, readIssue, budget), budget - Buffer.byteLength(JSON.stringify({ type: 'text', text: quoted })))
  let reads = 0
  assert.throws(() => issueSnapshot({ canApprove: () => false, readIssue() { reads++ } })(5), /撤销/)
  assert.equal(reads, 0)
})

test('Mac policy stays unchanged. Windows denies unsafe setup before passing any prompt', async () => {
  assert.equal(threadParams({}).sandbox, 'danger-full-access')
  for (const sessionId of [null, 'session']) {
    const options = { sessionId, windowsReadOnly: true, cwd: process.cwd() }
    assert.equal(threadParams(options).sandbox, 'read-only')
    assert.equal(threadParams(options).approvalPolicy, 'never')
    for (const unsafe of ['sandbox', 'mcp', 'network', 'revoke']) {
      const requests = []
      const rpc = {
        options: { ...options, canApprove: () => unsafe !== 'revoke' }, notify() {},
        async setup(method) {
          requests.push(method)
          if (method === 'initialize') return {}
          if (method === 'mcpServerStatus/list') return { data: unsafe === 'mcp' ? [{ name: 'untrusted' }] : [] }
          return { thread: { id: 'session' }, approvalPolicy: 'never',
            sandbox: { type: unsafe === 'sandbox' ? 'dangerFullAccess' : 'readOnly', networkAccess: unsafe === 'network' } }
        },
      }
      await assert.rejects(codex(rpc), /只读/)
      assert(!requests.includes('turn/start'))
    }
    await assert.rejects(codex({
      options: { ...options, transport: { session: { sessionId: 'parked' } }, canApprove: () => false },
      setup: async () => ({ data: [] }),
    }), /授权已变化/)
    let result
    handleCodexApproval({ options, handle(_, fallback, fn) { result = fn() } }, {
      id: 1, method: 'mcpServer/elicitation/request', params: { threadId: 'session', serverName: 'cua_repl' },
    }, true)
    assert.deepEqual(await result, { action: 'cancel' })
  }
})
