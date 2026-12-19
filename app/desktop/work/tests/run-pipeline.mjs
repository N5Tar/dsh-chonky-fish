// Real window state machine → framed pipe → SQLite → provider adapters → native approvals.
// Replace only the remote CLI child with a deterministic JSONL peer.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { createWorkspace } from '../../../macos/work/workspace.js'
import { activityRows } from '../../../macos/work/algorithms/activity.js'
import { foldTurns } from '../../../macos/work/algorithms/turn-fold.js'
import { serveWorkspace } from '../host.js'
import { encodeDraft, decodeDraft, issuePrompt } from '../algorithms/composer.js'
import { runTurn } from '../protocol/index.js'
import { openWorkspace } from '../store.js'

const models = { codex: 'codex-fast', agy: 'agy-pro-high' }
const catalogs = {
  codex: [{ id: models.codex, name: '测试模型', efforts: ['medium', 'high'], defaultEffort: 'medium' }],
  agy: ['low', 'high'].map(effort => ({
    id: 'agy-pro-' + effort, name: 'Pro (' + effort + ')', familyId: 'agy-pro', familyName: 'Pro', effort,
  })),
}

const nativeSession = provider => 'native-session-' + provider

function drive(options, trace) {
  const cwd = options.project.path
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
  const agy = options.provider === 'agy'
  let activeModel, promptId
  const session = nativeSession(options.provider), step = 'native-turn', tool = 'native-tool'
  const path = join(cwd, 'report.md'), diff = '-草稿\n+已确认'
  const call = { toolCallId: tool, kind: 'edit', title: '编辑报告', content: [{ type: 'diff', path, oldText: '草稿', newText: '已确认' }] }
  const item = { id: tool, type: 'fileChange', changes: [{ path, kind: { type: 'update' }, diff }] }
  const response = trace?.response ?? '准备修改'
  const send = frame => child.stdout.write(JSON.stringify({ ...(agy && { jsonrpc: '2.0' }), ...frame }) + '\n')
  const codex = (method, params, id) => send({ id, method, params: { threadId: session, turnId: step, ...params } })
  createInterface({ input: child.stdin }).on('line', line => {
    const { method, id, params, result } = JSON.parse(line)
    const reply = result => send({ id, result })
    if (method === 'initialize') reply(agy
      ? { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } }
      : { userAgent: 'codex-test' })
    else if (method === 'thread/start' || method === 'thread/resume') {
      if (trace) Object.assign(trace, { method, resumed: params.threadId })
      assert.equal(params.cwd, cwd)
      assert.deepEqual(params, {
        cwd, ...(method === 'thread/start' && { model: models.codex }), sandbox: 'danger-full-access',
        approvalsReviewer: 'user', approvalPolicy: { granular: { mcp_elicitations: true, rules: false,
          request_permissions: false, sandbox_approval: false, skill_approval: false } },
        ...(method === 'thread/resume' && { threadId: session, excludeTurns: true }),
      })
      // The peer still asks for a decision, as a managed installation may.
      reply({
        thread: { id: session }, model: params.model, modelProvider: 'openai', approvalPolicy: 'on-request',
        sandbox: { type: 'workspaceWrite', networkAccess: true },
      })
    } else if (method === 'session/new' || method === 'session/resume') {
      if (trace) Object.assign(trace, { method, resumed: params.sessionId })
      assert.equal(params.cwd, cwd)
      activeModel = 'agy-default'
      reply({ sessionId: session, configOptions: [{
        id: 'model', currentValue: activeModel, options: [{ value: activeModel }, { value: models.agy }],
      }] })
    } else if (method === 'session/set_config_option') {
      assert.deepEqual(params, { sessionId: session, configId: 'model', value: models.agy })
      if (trace) trace.applied = params.value
      activeModel = params.value
      reply({ configOptions: [{ id: 'model', currentValue: 'agy-pro' }, { id: 'thought_level', currentValue: 'high' }] })
    } else if (method === 'turn/start') {
      assert.equal(params.threadId, session)
      if (!decodeDraft(options.text).issue) assert.equal(params.input.at(-1).text, options.text)
      assert.equal(params.effort, 'high')
      reply({ turn: { id: step } })
      codex('item/agentMessage/delta', { itemId: 'item', delta: response })
      if (trace) {
        trace.blocks = params.input
        return codex('turn/completed', { turn: { id: step, status: 'completed' } })
      }
      codex('item/completed', { item: { id: 'item', type: 'agentMessage', phase: 'commentary', text: response + '报告' } })
      codex('item/started', { item })
      codex('item/fileChange/requestApproval', { itemId: tool }, 101)
    } else if (method === 'session/prompt') {
      assert.equal(activeModel, models.agy)
      assert.equal(params.sessionId, session)
      assert(!Object.hasOwn(params, 'effort'))
      promptId = id
      if (!decodeDraft(options.text).issue) assert.equal(params.prompt.at(-1).text, options.text)
      if (!trace) for (const text of ['查找', '文件 API_KEY=secret-value']) {
        send({ method: 'session/update', params: { sessionId: session, update: {
          sessionUpdate: 'agent_thought_chunk', messageId: 'analysis', content: { type: 'text', text },
        } } })
      }
      send({ method: 'session/update', params: {
        sessionId: session, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: response } },
      } })
      if (trace) {
        trace.blocks = params.prompt
        return reply({ stopReason: 'end_turn' })
      }
      send({ method: 'session/update', params: { sessionId: session, update: {
        sessionUpdate: 'agent_message', messageId: 'item', content: [{ type: 'text', text: response + '报告' }],
      } } })
      send({ method: 'session/update', params: { sessionId: session, update: {
        sessionUpdate: 'tool_call', toolCallId: 'lookup', kind: 'execute', title: '查找文件',
        status: 'failed', rawOutput: { exitCode: 1, stderr: '未找到匹配项' },
      } } })
      send({ id: 102, method: 'session/request_permission', params: { sessionId: session, toolCall: call, options: [
        { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'always', name: 'Allow edits', kind: 'allow_always' },
        { optionId: 'deny', name: 'Reject', kind: 'reject_once' },
      ] } })
    } else if (id === 101) {
      assert.deepEqual(result, { decision: 'accept' })
      writeFileSync(path, '已确认')
      codex('item/completed', { item: { ...item, status: 'completed' } })
      codex('turn/diff/updated', { diff })
      codex('item/agentMessage/delta', { itemId: 'final', delta: '已修改' })
      codex('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: '已修改' } })
      codex('turn/completed', { turn: { id: step, status: 'completed' } })
    } else if (id === 102) {
      assert.deepEqual(result, { outcome: { outcome: 'selected', optionId: 'once' } })
      writeFileSync(path, '已确认')
      send({ method: 'session/update', params: {
        sessionId: session, update: { sessionUpdate: 'tool_call', ...call, status: 'completed' },
      } })
      send({ method: 'session/update', params: { sessionId: session, update: {
        sessionUpdate: 'agent_message', messageId: 'final', content: [{ type: 'text', text: '已修改' }],
      } } })
      send({ id: promptId, result: { stopReason: 'end_turn' } })
    }
  })
  return runTurn({ ...options, cwd, child })
}

async function pipeline(t, run = drive, issuesEnabled) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-end-to-end-')))
  const directory = join(root, 'private'), project = join(root, 'project')
  for (const path of [directory, project]) mkdirSync(path)
  const file = join(project, 'report.md')
  writeFileSync(file, '草稿')
  const commands = [], invoked = []
  const db = openWorkspace({
    directory, protectedRoots: [], issuesEnabled,
    runner: {
      inspect: name => ({ available: true, modelsStatus: 'ready', models: [
        { id: name + '-default', name: '默认模型', isDefault: true }, ...(catalogs[name] || []),
      ] }),
      notices: () => true,
      run: options => { invoked.push([options.provider, options.model, options.project.path]); return run(options) },
    },
  })
  const input = new PassThrough(), output = new PassThrough(), notices = [], changed = new EventEmitter()
  const serving = serveWorkspace(input, output, db)
  t.after(async () => {
    input.end()
    await serving
    await db.close()
    output.end()
    rmSync(root, { recursive: true, force: true })
  })
  const ui = createWorkspace({
    prefix: 'test', maxDraftChars: DESKTOP.work.maxDraftChars, maxTitleChars: DESKTOP.work.maxTitleChars,
    changed: () => changed.emit('update'),
    post: request => {
      commands.push(request)
      if (request.type === 'startTurn' || request.type === 'retryTurn') Object.assign(request, {
        expectedProjectId: ui.view().project.id, expectedProvider: ui.view().thread.provider, expectedModel: ui.view().thread.model,
        expectedEffort: ui.view().thread.effort,
      })
      if (request.type === 'chooseProject') Object.assign(request, { type: 'openProject', path: project })
      input.write(JSON.stringify(request) + '\n')
    },
  })
  createInterface({ input: output }).on('line', line => {
    assert(!line.includes('accountKey') && !line.includes('native-session'))
    const frame = JSON.parse(line)
    if (frame.kind) notices.push(frame)
    else ui.receive(frame)
  })
  function until(check, allowTurnError = false) {
    return new Promise((resolve, reject) => {
      function observe() {
        const view = ui.view()
        const reason = view.error || view.saveError || (!allowTurnError && view.thread?.error)
        if (!reason && !check(view)) return
        changed.off('update', observe)
        if (reason) return reject(new Error(reason))
        resolve()
      }
      changed.on('update', observe)
      observe()
    })
  }
  ui.action('snapshot')
  await until(view => view.ready)
  ui.action('setNotice', 'all')
  await until(view => view.state.noticeLevel === 'all')
  ui.action('chooseProject')
  await until(view => view.project)
  return { ui, until, commands, invoked, project, file, notices }
}

const mac = { skip: process.platform !== 'darwin', timeout: 10000 }

test('agy 只返回执行器警告却报告 end_turn 时保留原文和完成状态，手动重试恢复同一会话且只发一次', mac, async t => {
  const warning = '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n'
  const calls = []
  const { ui, until, notices } = await pipeline(t, options => {
    const trace = { response: calls.length ? '已完成' : warning }
    calls.push(trace)
    return drive(options, trace)
  })
  ui.editDraft('继续上次的工作')
  ui.action('setModel', { provider: 'agy', model: models.agy, effort: '' })
  ui.action('startTurn')
  await until(view => view.canRetry, true)
  const reply = ui.view().thread
  assert.equal(reply.status, 'completed')
  assert.equal(reply.error, '')
  assert.equal(reply.messages.at(-1).role, 'assistant')
  assert.equal(reply.messages.at(-1).text, warning)
  assert.ok(reply.retrySuggested)
  assert.equal(calls.length, 1)
  ui.editDraft('留给下一轮的草稿')
  const original = { threadId: reply.id, turnId: reply.turnId }
  ui.action('retryTurn', original)
  ui.action('retryTurn', original)
  await until(view => view.thread.turnId !== original.turnId && view.thread.status === 'completed', true)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].method, 'session/resume')
  assert.equal(calls[1].resumed, nativeSession('agy'))
  assert.equal(calls[1].applied, models.agy)
  assert.equal(calls[1].blocks.at(-1).text, '继续上次的工作')
  assert.equal(ui.view().draft, '留给下一轮的草稿')
  assert.equal(ui.view().thread.model, models.agy)
  assert(!ui.view().canRetry)
  assert.deepEqual(notices.map(n => n.kind), ['completed', 'completed'])
})

for (const provider of ['codex', 'agy']) test(provider + ' 无项目草稿经管道发送到独立目录，原项目文件保持不变', mac, async t => {
  const { ui, until, invoked, file } = await pipeline(t)
  ui.action('openScratch')
  await until(view => view.project?.scratch)
  const base = ui.view().project.path
  const id = ui.view().thread.id
  ui.action('setModel', { provider, model: models[provider], effort: provider === 'codex' ? 'high' : '' })
  ui.editDraft('处理工作台独有的测试文档')
  ui.action('startTurn')
  await until(view => view.thread.status === 'waiting')
  const { thread } = ui.view()
  assert.equal(thread.id, id)
  assert.equal(thread.envMode, 'local')
  assert.equal(dirname(thread.worktreePath), base)
  assert.deepEqual(invoked, [[provider, models[provider], thread.worktreePath]])
  const [approval] = thread.approvals
  ui.action('answer', {
    threadId: id, turnId: thread.turnId, approvalId: approval.id,
    optionId: approval.options.find(option => option.label === '允许本次').id,
  })
  await until(view => view.thread.status === 'completed')
  assert.equal(readFileSync(join(thread.worktreePath, 'report.md'), 'utf8'), '已确认')
  assert.equal(readFileSync(file, 'utf8'), '草稿')
  assert(!existsSync(join(base, 'report.md')))
})

for (const provider of ['codex', 'agy']) test(provider + ' 工作树从草稿经管道传到 CLI，文件只写入新目录', mac, async t => {
  const { ui, until, project, file, invoked, commands } = await pipeline(t)
  const git = (...args) => execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd: project, env: { HOME: project, PATH: '/usr/bin:/bin' },
  })
  git('init', '-qb', 'main')
  git('add', 'report.md')
  git('commit', '-qm', 'initial')
  writeFileSync(file, '主目录未提交')
  ui.loadRefs()
  await until(view => view.git.isRepo)
  ui.action('setWorkspace', { envMode: 'worktree', startFromOrigin: false })
  await until(view => view.thread.envMode === 'worktree' && !view.git.busy)
  assert.equal(ui.view().thread.branch, 'main')
  assert(!ui.view().thread.worktreePath)
  ui.action('setModel', { provider, model: models[provider], effort: provider === 'codex' ? 'high' : '' })
  ui.editDraft('修改新工作树里的报告')
  ui.action('startTurn')
  await until(view => view.thread.status === 'waiting')
  const { thread } = ui.view(), [approval] = thread.approvals
  assert(thread.worktreePath && thread.worktreePath !== project)
  assert.deepEqual(invoked, [[provider, models[provider], thread.worktreePath]])
  ui.action('answer', { threadId: thread.id, turnId: thread.turnId, approvalId: approval.id,
    optionId: approval.options.find(option => option.label === '允许本次').id })
  await until(view => view.thread.status === 'completed')
  assert.equal(readFileSync(file, 'utf8'), '主目录未提交')
  assert.equal(readFileSync(join(thread.worktreePath, 'report.md'), 'utf8'), '已确认')
  assert(!commands.some(c => c.type === 'listWorktrees'))
  const [dirty] = (await ui.listWorktrees()).worktrees
  assert.equal(dirty.status, 'dirty')
  git('-C', thread.worktreePath, 'commit', '-qam', 'save report')
  const [tree] = (await ui.listWorktrees()).worktrees
  assert(tree.canClean)
  const result = await ui.cleanWorktrees([tree.id])
  assert.equal(result.removed, 1)
  assert(!existsSync(thread.worktreePath))
  assert(ui.view().thread.worktreeCleaned)
  assert.deepEqual((await ui.listWorktrees()).worktrees, [])
  ui.editDraft('继续处理原工作树里的报告')
  ui.action('startTurn')
  await until(view => view.thread.status === 'waiting')
  const restored = ui.view().thread
  assert.equal(restored.id, thread.id)
  assert.equal(restored.worktreeCleaned, false)
  assert.equal(restored.worktreePath, thread.worktreePath)
  assert.equal(invoked.length, 2)
  assert.equal(invoked[1][2], thread.worktreePath)
  assert.equal(readFileSync(join(thread.worktreePath, 'report.md'), 'utf8'), '已确认')
  const [pending] = restored.approvals
  ui.action('answer', { threadId: restored.id, turnId: restored.turnId, approvalId: pending.id,
    optionId: pending.options.find(option => option.label === '允许本次').id })
  await until(view => view.thread.status === 'completed')
  assert.equal(readFileSync(file, 'utf8'), '主目录未提交')
})

for (const provider of ['codex', 'agy']) test(provider + ' 窗口选模型与思考强度、发送、协议往返、确认、文件落盘与状态管道', mac, async t => {
  const { ui, until, commands, invoked, project, file, notices } = await pipeline(t)
  const draftId = ui.view().thread.id
  assert.equal(ui.view().thread.isDraft, true)
  const effort = provider === 'codex' ? 'high' : ''
  ui.action('setModel', { provider, model: models[provider], effort })
  assert.equal(ui.view().thread.provider, provider)
  assert.equal(ui.view().thread.model, models[provider])
  assert.equal(ui.view().state.threads.length, 0)
  assert.deepEqual(commands.map(command => command.type), ['snapshot', 'setNotice', 'openProject'])
  ui.editDraft('处理工作台独有的测试文档')
  ui.action('startTurn')
  await until(view => view.thread.status === 'waiting')
  assert.equal(readFileSync(file, 'utf8'), '草稿')
  const { thread } = ui.view()
  assert.equal(thread.id, draftId)
  assert.equal(thread.isDraft, false)
  assert.equal(thread.provider, provider)
  assert.equal(thread.model, models[provider])
  assert.equal(thread.effort, effort)
  assert.deepEqual(thread.messages.filter(row => row.role === 'assistant').map(row => row.text), ['准备修改报告'])
  assert.deepEqual(thread.completedTurns, {})
  if (provider === 'agy') {
    const analysis = thread.messages.filter(row => row.kind === 'reasoning')
    assert.deepEqual(analysis.map(row => [row.status, row.text]), [['completed', '查找文件 API_KEY=•••']])
    assert.doesNotMatch(JSON.stringify(thread), /secret-value/)
  }
  assert.deepEqual(invoked, [[provider, models[provider], project]])
  assert.deepEqual(commands.slice(3).map(({ type, threadId }) => [type, threadId]), [
    ['saveSessionDraft', draftId], ['startTurn', draftId],
  ])
  const [approval] = thread.approvals
  assert(approval.detail.includes('+已确认'))
  assert(approval.options.length >= 3)
  ui.action('answer', {
    threadId: thread.id, turnId: thread.turnId, approvalId: approval.id,
    optionId: approval.options.find(option => option.label === '允许本次').id,
  })
  await until(view => view.thread.status === 'completed')
  assert.equal(readFileSync(file, 'utf8'), '已确认')
  assert.equal(ui.view().thread.messages.filter(m => m.role === 'diff').length, 1)
  assert.deepEqual(ui.view().thread.messages.filter(row => row.role === 'assistant').map(row => row.text),
    ['准备修改报告', '已修改'])
  const done = ui.view().thread
  if (provider === 'codex') {
    assert.deepEqual(done.messages.filter(row => row.role === 'assistant').map(row => row.phase),
      ['commentary', 'final_answer'])
  } else {
    assert.equal(done.error, '')
    assert.equal(done.messages.find(row => row.status === 'failed')?.exitCode, 1)
  }
  const folded = foldTurns(activityRows(done.messages, done), done.completedTurns, new Map())
  assert.equal(folded.filter(row => row.role === 'turn-fold').length, 1)
  assert.deepEqual(folded.filter(row => row.role === 'assistant').map(row => row.text), ['已修改'])
  assert.deepEqual(notices, [{ v: 1, kind: 'needs_attention' }, { v: 1, kind: 'completed' }])
})

for (const [first, second] of [['codex', 'agy'], ['agy', 'codex']]) {
  test(first + ' 发布选段，' + second + ' 仅在显式引用的轮次按需查阅选段', mac, async t => {
    const calls = []
    const { ui, until } = await pipeline(t, options => {
      const trace = { response: calls.length ? '方案结果' : '前文 **查询耗时** 低于 100ms，后文' }
      calls.push(trace)
      if (calls.length === 2) trace.page = options.readIssue(id)
      if (calls.length === 3) assert.throws(() => options.readIssue(id))
      return drive({ ...options, issueTool: true, attachments: false }, trace)
    }, () => true)
    async function send(provider, draft) {
      const { turnId } = ui.view().thread
      ui.editDraft(draft)
      ui.action('setModel', { provider, model: models[provider], effort: provider === 'codex' ? 'high' : '' })
      ui.action('startTurn')
      await until(({ thread }) => thread.turnId !== turnId && thread.status === 'completed')
    }
    const source = ui.view().thread.id
    const { id, title } = await ui.issues({ action: 'create', title: '测试目标' }, source)
    assert.equal(calls.length, 0)
    await send(first, '整理需求')
    const messageId = ui.view().thread.messages.find(message => message.role === 'assistant').id
    const text = '查询耗时 低于 100ms'
    await ui.issues({ action: 'publish', issueId: id, messageId,
      selection: { start: 3, end: 3 + text.length, text, prefix: '前文 ', suffix: '，后文' } }, source)
    ui.action('newSession')
    assert.notEqual(ui.view().thread.id, source)
    await send(second, encodeDraft('测试方案', [], undefined, undefined, { id, title }))
    assert.equal(calls[1].blocks.length, 2)
    assert.equal(calls[1].blocks[0].text, '测试方案')
    assert.equal(calls[1].blocks[1].text, issuePrompt(id))
    assert.doesNotMatch(JSON.stringify(calls[1].blocks), /查询耗时|测试目标/)
    assert.deepEqual(calls[1].page.notes.map(note => note.text), [text])
    assert.deepEqual(ui.view().state.issues[0].threadIds, [source])
    await send(second, '继续')
    assert.deepEqual(calls[2].blocks, [{ type: 'text', text: '继续' }])
  })

  test(first + ' → ' + second + ' 再切回，复用各自原生会话，只交接对方未见的对话', mac, async t => {
    const calls = []
    const { ui, until, commands, notices } = await pipeline(t, options => {
      const trace = { session: options.sessionId, handoff: options.handoff,
        response: '答复-' + (calls.length + 1) }
      calls.push(trace)
      return drive(options, trace)
    })
    const threadId = ui.view().thread.id
    const history = []
    const seen = new Map()
    for (const provider of [first, first, second, first, second, second]) {
      const { turnId, provider: prior } = ui.view().thread
      const index = calls.length
      const prompt = '任务-' + (index + 1) + '\n保留「原文」与 "引号" 🐟'
      const effort = provider === 'codex' ? 'high' : ''
      ui.editDraft(prompt)
      ui.action('setModel', { provider, model: models[provider], effort })
      if (index === 2) {
        // Saving the first cross-CLI choice must not send or reattribute history.
        assert.equal(await ui.flush(), true)
        assert.equal(ui.view().thread.lastProvider, first)
        assert(ui.view().thread.messages.every(message => message.provider === first))
      }
      assert.equal(ui.view().thread.provider, provider)
      assert.equal(ui.view().draft, prompt)
      assert.equal(calls.length, index)
      ui.action('startTurn')
      await until(view => view.thread.turnId !== turnId && ['completed', 'failed', 'unknown'].includes(view.thread.status))
      const { state, thread } = ui.view()
      assert.equal(thread.status, 'completed')
      assert.equal(thread.id, threadId)
      assert.equal(state.threads.length, 1)
      assert.equal(thread.provider, provider)
      assert.equal(thread.model, models[provider])
      assert.equal(thread.effort, effort)
      if (turnId && prior !== provider) {
        const save = commands.at(-2)
        assert.equal(save.type, 'saveDraft')
        assert.equal(save.provider, provider)
        assert.equal(save.threadId, threadId)
      }
      assert.equal(calls.length, index + 1)
      const call = calls[index]
      const resume = seen.has(provider)
      const nativeId = resume ? nativeSession(provider) : null
      assert.equal(call.session ?? null, nativeId)
      assert.equal(call.resumed ?? null, nativeId)
      assert.equal(call.method, provider === 'codex'
        ? (resume ? 'thread/resume' : 'thread/start')
        : (resume ? 'session/resume' : 'session/new'))

      const missed = history.slice(seen.get(provider) ?? 0)
      const context = call.handoff || ''
      assert.equal(!!context, !!missed.length)
      if (context) {
        const [header, ...rows] = context.split('\n')
        assert.match(header, /context only/)
        assert.deepEqual(rows.map(line => JSON.parse(line)), missed)
      }
      assert(!context.includes('accountKey') && !context.includes('native-session'))
      const expected = [{ type: 'text', text: prompt }]
      if (missed.length) expected.unshift({ type: 'text', text: context + '\n\nUser message:\n' })
      assert.deepEqual(call.blocks, expected)
      history.push({ provider, role: 'user', text: prompt }, { provider, role: 'assistant', text: call.response })
      seen.set(provider, history.length)
      assert.deepEqual(thread.messages.filter(m => ['user', 'assistant'].includes(m.role))
        .map(({ provider, role, text }) => ({ provider, role, text })), history)
    }
    assert.deepEqual(notices, calls.map(() => ({ v: 1, kind: 'completed' })))
  })
}
