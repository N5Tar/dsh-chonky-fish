import { rm } from 'node:fs/promises'
// Exercise the real transport, workspace and worker executable with a local
// JSONL peer. No model, login, network, or user's checkout is involved.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { buildWorkWait } from '../tools/build-work-wait.mjs'
import { createTurnExecutor } from '../turn-executor.js'
import { openWorkspace } from '../store.js'
import { openDatabase } from '../database.js'
import { backgroundGroup, backgroundQueue } from '../background.js'
import { evaluateWaitHealth, formatSilentHint } from '../algorithms/background.js'
import { waitBridge } from '../wait-bridge.js'
import { connectTool } from '../tool-socket.js'

async function until(test) {
  for (let n = 0; n < 300; n++) {
    if (test()) return
    await delay(10)
  }
  assert.fail('Timed out: ' + test)
}

const win = process.platform === 'win32'

function fixture(t, provider = 'codex', enabled = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fish-wait-test-')))
  const path = join(root, 'tree'), directory = join(root, 'private')
  mkdirSync(path)
  mkdirSync(directory)
  const tool = buildWorkWait(root)
  if (tool) process.env.CHONKYFISH_WORK_WAIT = tool
  const codex = provider === 'codex'
  const prompts = [], children = [], requests = []
  const session = 'provider-session'
  let environment, child
  function send(msg) {
    child.stdout.write(JSON.stringify({ ...(!codex && { jsonrpc:'2.0' }), ...msg }) + '\n')
  }
  const event = (method, params = {}, turnId = 'turn1') =>
    send({ method, params: { threadId: session, turnId, ...params } })
  const command = { id: 'native-command', type: 'commandExecution', processId: 'cli-process', command: 'make check' }
  function end(n = 1) {
    const id = 'turn' + n
    if (codex) event('turn/completed', { turn: { id, status: 'completed' } }, id)
    else send({ id: prompts[n-1].id, result: { stopReason: 'end_turn' } })
  }
  const executor = createTurnExecutor(() => false, null, (_provider, _cwd, _signal, env) => {
    environment = env
    child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
      stderr: new PassThrough(), pid: process.pid })
    children.push(child)
    const peer = child
    createInterface({ input: peer.stdin }).on('line', line => {
      const request = JSON.parse(line)
      requests.push(request)
      const { id, method } = request
      const reply = result => send({ id, result })
      if (method === 'initialize') reply(codex ? { userAgent: 'test' } : { protocolVersion: 1, agentCapabilities: {} })
      else if (method === 'thread/start') reply({ thread: { id: session }, model: 'm' })
      else if (method === 'session/new') reply({ sessionId: session, models: { currentModelId: 'm' } })
      else if (method === 'thread/backgroundTerminals/list') reply({ data: [{ processId: command.processId }] })
      else if (method === 'thread/backgroundTerminals/terminate') {
        reply({ terminated: true })
        event('item/completed', { item: { ...command, status: 'failed' } })
      } else if (method === 'turn/start' || method === 'session/prompt') {
        prompts.push(request)
        if (codex) reply({ turn: { id: 'turn' + prompts.length } })
      } else if (method === 'turn/interrupt') {
        const id = request.params.turnId
        event('turn/completed', { turn: { id, status: 'interrupted' } }, id)
      }
    })
    return { child: peer, async close() { peer.stdout.end(); peer.stdin.end() } }
  })
  const workspace = openWorkspace({ directory, protectedRoots: [], runner: {
    ...executor, inspect: () => ({ available: true }), notices: () => true, background: () => enabled,
  } })
  const notices = []
  workspace.subscribe(event => { if (event.kind) notices.push(event) })
  t.after(async () => {
    await workspace.close()
    delete process.env.CHONKYFISH_WORK_WAIT
    await rm(root, { recursive: true, force: true, maxRetries:8 })
  })
  const request = (type, body = {}, ok = true) => {
    const response = workspace.handle({ requestId: randomUUID(), type, ...body })
    assert.equal(response.ok, ok, type + ': ' + response.error)
    return response
  }
  const { projectId } = request('openProject', { path })
  const { threadId } = request('createThread', { projectId, provider })
  const thread = () => request('snapshot').state.threads[0]
  const save = draft => request('saveDraft', { threadId, draft })
  const start = async draft => {
    save(draft)
    const n = prompts.length
    const { turnId } = request('startTurn', { draft, threadId, inputId: randomUUID() })
    await until(() => prompts.length === n + 1)
    return turnId
  }
  const run = async (...args) => JSON.parse((await promisify(execFile)(win ? process.execPath : tool, win ? [tool,...args] : args, {
    cwd: path, windowsHide:true, env: { ...environment, SystemRoot:process.env.SystemRoot, PATH: process.env.PATH }, timeout: 12000,
  })).stdout)
  return { readAgent: messageId => workspace.handle({ requestId: randomUUID(), type: 'agentThread', threadId, messageId }),
    threadId, thread, start, save, event, send, end, request, run, command, requests, session,
    prompts, children, notices, env: () => environment }
}

test('Codex 轮次结束后保留命令、继续输出、原会话自动续跑一次，不伪造主人消息或消费新草稿', async t => {
  const f = fixture(t)
  await f.start('编译')
  f.event('item/started', { item: f.command })
  f.end()
  await until(() => f.thread().status === 'background')
  f.request('saveDraft', { threadId: f.threadId, draft: '下一条草稿', model: 'next-model' })
  const [task] = f.thread().background
  assert.equal(task.kind, 'command')
  assert.equal(f.thread().backgroundWaiting, false)
  assert.ok(!JSON.stringify(task).includes('cli-process'))
  f.event('item/commandExecution/outputDelta', { itemId: f.command.id, delta: 'progress' })
  await until(() => f.thread().messages.at(-1).text === 'progress')
  const done = { item: { ...f.command, aggregatedOutput: 'done token=private', exitCode: 0, status: 'completed' } }
  f.event('item/completed', done, 'foreign-turn')
  await delay(15)
  assert.equal(f.prompts.length, 1)
  f.event('item/completed', done)
  f.event('item/completed', done)
  await until(() => f.prompts.length === 2)
  assert.match(f.prompts[1].params.input[0].text, /done token=•••/)
  assert.equal(f.prompts[1].params.threadId, f.session)
  assert.equal(f.children.length, 1)
  f.event('item/completed', { item: { type: 'agentMessage', text: '验证通过', id: 'answer' } }, 'turn2')
  f.end(2)
  await until(() => f.thread().status === 'completed')
  assert.equal(f.thread().draft, '下一条草稿')
  assert.equal(f.thread().model, 'next-model')
  assert.deepEqual(f.thread().messages.map(m => m.role), ['user', 'step', 'assistant'])
  assert.equal(f.thread().messages.at(-1).text, '验证通过')
  assert.equal(f.prompts.length, 2)
})

test('后台任务停止只接受当前会话，终止对应的 Codex 进程且不续跑', async t => {
  const f = fixture(t)
  const turnId = await f.start('开始')
  f.event('item/started', { item: f.command })
  f.end()
  await until(() => f.thread().status === 'background')
  f.request('stopBackground', { threadId: f.threadId, turnId: 'stale' }, false)
  f.request('stopBackground', { threadId: f.threadId, turnId })
  await until(() => f.thread().status === 'cancelled')
  assert.deepEqual(f.requests.find(r => r.method.endsWith('/terminate')).params,
    { threadId: f.session, processId: f.command.processId })
  assert.equal(f.prompts.length, 1)
  assert.equal(f.thread().background, undefined)
})

test('Codex 子会话在新一轮执行时返回，保留子对话，延迟唤醒且不重复执行', async t => {
  const f = fixture(t)
  await f.start('审阅')
  const agent = { id: 'launch', type: 'subAgentActivity', kind: 'started', agentThreadId: 'child', agentPath: '/root/check' }
  f.event('item/completed', { item: agent })
  const child = { threadId: 'child', turnId: 'child-run' }
  const turn = { id: child.turnId, rootTurnId: 'turn1' }
  f.event('turn/started', { ...child, turn })
  f.end()
  await until(() => f.thread().backgroundWaiting)
  const id = f.thread().background[0].id
  await f.start('并行消息')
  f.event('item/completed', { ...child, item: { type: 'agentMessage', id: 'msg', text: '子会话结果' } })
  await until(() => f.thread().background[0].progress === '子会话结果')
  f.event('turn/completed', { ...child, turn: { ...turn, status: 'completed' } })
  await delay(40)
  assert.equal(f.prompts.length, 2)
  f.end(2)
  await until(() => f.prompts.length === 3)
  assert.match(f.prompts[2].params.input.at(-1).text, /子会话结果/)
  f.end(3)
  await until(() => f.thread().status === 'completed')
  const view = await f.readAgent(id)
  assert.equal(view.agents[0].messages.at(-1).text, '子会话结果')
  assert.ok(f.thread().messages.some(m => m.id === id && m.status === 'completed'))
  assert.equal(f.children.length, 1)
})

test('Codex 跨父轮 repeated interacted 不创建幽灵卡片或后台等待', async t => {
  const f = fixture(t)
  await f.start('父轮 A')
  const activity = (kind, id, turnId) => f.event('item/completed', {
    item: { id, type:'subAgentActivity', kind, agentThreadId:'shared-child', agentPath:'/root/review' },
  }, turnId)
  activity('started', 'launch-a', 'turn1')
  f.event('turn/started', { threadId:'shared-child', turn:{ id:'child-a', rootTurnId:'turn1' } }, 'child-a')
  f.end()
  await until(() => f.thread().backgroundWaiting)
  const retained = f.thread().background.find(task => task.kind === 'subagent')
  assert.ok(retained, '父轮 A 保留自己的子智能体卡片')

  await f.start('父轮 B')
  activity('interacted', 'interaction-b', 'turn2')
  activity('interacted', 'followup-b', 'turn2')
  await delay(30)
  assert.equal(f.thread().background.filter(task => task.kind === 'subagent').length, 1,
    'B 收到 send_message / followup_task interaction 时不能创建额外子智能体卡片')
  assert.equal(f.thread().backgroundWaiting, true, '等待仍归属于 A 的 retained child')
  assert.equal(f.prompts.length, 2, 'B 的父轮已启动，但 interaction 没有挂起新的后台等待')
  f.end(2)
  await until(() => f.thread().status !== 'running')
  f.event('item/completed', { threadId:'shared-child', turnId:'child-a',
    item:{ type:'agentMessage', id:'answer-a', text:'A 已完成' } }, 'child-a')
  f.event('turn/completed', { threadId:'shared-child', turn:{ id:'child-a', rootTurnId:'turn1', status:'completed' } }, 'child-a')
  await until(() => f.prompts.length === 3)
  f.end(3)
  await until(() => f.thread().status === 'completed')
  assert.equal(f.thread().background?.length || 0, 0, 'A 结算后没有遗留后台等待')
  assert.ok(f.thread().messages.some(message => message.id === retained.id && message.status === 'completed'),
    'A 的原卡片在唤醒后显示完成')
  assert.equal(f.prompts.length, 3, 'A 的 retained child 只触发一次自动唤醒')
})

test('ACP 等待工具实际启动命令，退出结果只唤醒原会话，不增加 MCP', async t => {
  const f = fixture(t, 'cursor')
  await f.start('测试')
  assert.ok(f.prompts[0].params.prompt[0].text.includes('CHONKYFISH_WAIT'))
  assert.deepEqual(f.requests.find(r => r.method === 'session/new').params.mcpServers, [])
  const { taskId } = await f.run('run', process.execPath, '-e', 'console.log("phase1"); setTimeout(()=>{console.log("proof");process.exitCode=4},600)')
  assert.ok(taskId)
  f.end()
  await until(() => f.thread().backgroundWaiting)
  assert.ok(f.thread().background[0].awaited)
  await until(() => f.thread().messages.at(-1).text.includes('phase1'))
  await until(() => f.prompts.length === 2)
  assert.match(f.prompts[1].params.prompt.at(-1).text, /proof/)
  assert.match(f.prompts[1].params.prompt.at(-1).text, /"exitCode":4/)
  f.end(2)
  await until(() => f.thread().status === 'completed')
  assert.equal(f.children.length, 1)
})

test('关闭后台任务插件不注入工具，不截留未完成事件', async t => {
  const f = fixture(t, 'codex', false)
  await f.start('普通会话')
  assert.equal(f.env().CHONKYFISH_WAIT, undefined)
  assert.equal(f.prompts[0].params.additionalContext?.fish_wait, undefined)
  assert.equal(f.prompts[0].params.additionalContext?.fish_agents, undefined)
  assert.match(f.prompts[0].params.additionalContext?.fish_instructions?.value ?? '', /ChonkyFish Workbench/)
  f.event('item/started', { item: f.command })
  f.end()
  await until(() => f.thread().status === 'completed')
  assert.equal(f.thread().background, undefined)
})

test('agy 在 end_turn 之后自己唤醒，接收命令、回复和 usage，不追加 prompt 或丢失下一轮', async t => {
  const f = fixture(t, 'agy')
  const update = update => f.send({ method:'session/update', params:{ sessionId:f.session, update } })
  await f.start('测试')
  update({ sessionUpdate:'tool_call', toolCallId:'cmd', kind:'execute', status:'in_progress',
    title:'make', rawInput:{ CommandLine:'make all', WaitMsBeforeAsync:10000 } })
  f.end()
  await until(() => f.thread().backgroundHolding)
  assert.equal(f.thread().background[0].awaited, true)
  update({ sessionUpdate:'tool_call_update', toolCallId:'cmd', status:'completed', rawOutput:{ output:'ok', exit_code:0 } })
  update({ sessionUpdate:'agent_message_chunk', content:{ type:'text', text:'构建完成' } })
  update({ sessionUpdate:'usage_update', used:100, size:10000 })
  await until(() => f.thread().messages.at(-1).text === '构建完成')
  assert.equal(f.thread().background, undefined)
  await delay(3000)
  await until(() => f.thread().status === 'completed')
  assert.equal(f.prompts.length, 1)
  await f.start('继续')
  f.end(2)
  await until(() => f.thread().status === 'completed')
  assert.equal(f.children.length, 1)
})

test('agy 在等待原生后台任务挂起期间，外部 helper（子智能体/等待命令）失败或完成立即通知主会话', async t => {
  const f = fixture(t, 'agy')
  const update = update => f.send({ method:'session/update', params:{ sessionId:f.session, update } })
  await f.start('并行任务')
  update({ sessionUpdate:'tool_call', toolCallId:'native-wait', kind:'execute', status:'in_progress',
    title:'long native task', rawInput:{ CommandLine:'sleep 60', WaitMsBeforeAsync:10000 } })
  const { taskId } = await f.run('run', process.execPath, '-e', 'setTimeout(()=>{console.error("helper boom");process.exitCode=2},250)')
  assert.ok(taskId)
  f.end()
  await until(() => f.thread().backgroundHolding)
  // Helper fails while native-wait is still running: agy must receive the failure prompt immediately.
  await until(() => f.prompts.length === 2)
  const wakeText = f.prompts[1].params.prompt.at(-1).text
  assert.match(wakeText, /"status":"failed"/)
  assert.match(wakeText, /helper boom/)
  // After handling the failure, agy resumes holding for the still-running native task.
  f.end(2)
  await until(() => f.thread().backgroundHolding)
  update({ sessionUpdate:'tool_call_update', toolCallId:'native-wait', status:'completed', rawOutput:{ output:'done', exit_code:0 } })
  update({ sessionUpdate:'agent_message_chunk', content:{ type:'text', text:'全部完成' } })
  update({ sessionUpdate:'usage_update', used:100, size:10000 })
  await until(() => f.thread().messages.at(-1).text === '全部完成')
  await delay(3000)
  await until(() => f.thread().status === 'completed')
})

test('agy 的原生定时任务可停止，不会等一个不存在的第二次提示响应', async t => {
  const f = fixture(t, 'agy')
  const turnId = await f.start('等待')
  f.send({ method:'session/update', params:{ sessionId:f.session, update:{ sessionUpdate:'tool_call',
    toolCallId:'alarm', kind:'other', title:'Running schedule', status:'in_progress' } } })
  f.end()
  await until(() => f.thread().backgroundHolding)
  assert.equal(f.thread().background[0].kind, 'background_task')
  f.request('cancel', { threadId:f.threadId, turnId })
  await until(() => f.thread().status === 'cancelled')
  assert.equal(f.requests.filter(r => r.method === 'session/cancel').length, 1)
  assert.equal(f.prompts.length, 1)
})

test('非原生 ACP 命令只接收原会话的终态并续跑一次', async t => {
  const f = fixture(t, 'cursor')
  const update = (sessionId, event) => f.send({ method:'session/update', params:{ sessionId, update:{ toolCallId:'c', ...event } } })
  await f.start('任务')
  update(f.session, { sessionUpdate:'tool_call', kind:'execute', status:'in_progress', title:'make check' })
  f.end()
  await until(() => f.thread().status === 'background')
  const done = { sessionUpdate:'tool_call_update', status:'completed', rawOutput:{ exitCode:0, output:'ok' } }
  update('another', done)
  await delay(30)
  assert.equal(f.prompts.length, 1)
  update(f.session, done)
  await until(() => f.prompts.length === 2)
  assert.match(f.prompts[1].params.prompt.at(-1).text, /ok/)
  f.end(2)
  await until(() => f.thread().status === 'completed')
})

test('解除等待保留命令输出，任务退出不再自动唤醒', async t => {
  const f = fixture(t)
  await f.start('保留')
  const { taskId } = await f.run('run', process.execPath, '-e', 'setTimeout(()=>console.log("retained"),1000)')
  assert.deepEqual(await f.run('release', taskId), { matched:[taskId], unmatched:[] })
  f.end()
  await until(() => f.thread().status === 'background')
  assert.equal(f.thread().backgroundWaiting, false)
  await until(() => f.thread().status === 'completed')
  assert.equal(f.thread().messages.at(-1).text.trim(), 'retained')
  assert.equal(f.prompts.length, 1)
})

test('停止实际的 FishWait 子进程，移除等待栏且不触发续跑', async t => {
  const f = fixture(t)
  const turnId = await f.start('取消')
  await f.run('run', process.execPath, '-e', 'console.log("started"); setTimeout(()=>{},15000)')
  f.end()
  await until(() => f.thread().backgroundWaiting && f.thread().messages.at(-1).text.includes('started'))
  f.request('stopBackground', { threadId:f.threadId, turnId })
  await until(() => f.thread().status === 'cancelled')
  assert.equal(f.thread().messages.at(-1).status, 'cancelled')
  assert.equal(f.thread().background, undefined)
  assert.equal(f.prompts.length, 1)
})

test('FishWait 批量标记已有的原生后台命令，未匹配 ID 不会创建任务', async t => {
  const f = fixture(t)
  await f.start('测试')
  const second = { ...f.command, command:'make verify', id:'second-command', processId:'second-process' }
  f.event('item/started', { item:f.command })
  f.event('item/started', { item:second })
  await until(() => f.thread().messages.length === 3)
  assert.deepEqual(await f.run('wait', f.command.processId, second.id, 'unknown'), {
    matched:[f.command.processId, second.id], unmatched:['unknown'],
  })
  assert.deepEqual(await f.run('release', second.id), { matched:[second.id], unmatched:[] })
  f.end()
  await until(() => f.thread().backgroundWaiting && f.thread().background.length === 1)
  assert.equal(f.thread().background.length, 1)
  assert.equal(f.thread().background[0].awaited, true)
  f.event('item/completed', { item:{ ...f.command, aggregatedOutput:'done', status:'completed' } })
  await until(() => f.prompts.length === 2)
  f.end(2)
  await until(() => f.thread().status === 'completed')
})

test('执行器在后台等待时断开，不重启 CLI 或重发初始提示', async t => {
  const f = fixture(t)
  await f.start('任务')
  f.event('item/started', { item:f.command })
  f.end()
  await until(() => f.thread().status === 'background')
  f.children[0].stdout.end()
  await until(() => f.thread().status === 'failed')
  assert.equal(f.thread().background, undefined)
  assert.equal(f.children.length, 1)
  assert.equal(f.prompts.length, 1)
})

test('后台插件关闭时仅拒绝 stopBackground，不影响工具审批 answer 与 details 门控', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'fish-bg-gate-')))
  const directory = join(root, 'store'), repo = join(root, 'repo')
  mkdirSync(directory)
  mkdirSync(repo)
  let resolveApproval
  const runner = {
    inspect: () => ({ available: true }),
    notices: () => false,
    background: () => false,
    run(options) {
      return new Promise(resolve => {
        options.onEvent({ type: 'session', sessionId: 'sess-1' })
        options.approve({
          id: 'appr-1', title: '确认操作', detail: 'demo',
          options: [{ id: 'allow', label: '允许' }],
        }).then(choice => {
          resolveApproval(choice)
          resolve({ status: 'completed' })
        })
      })
    },
  }
  const approvalDone = new Promise(resolve => { resolveApproval = resolve })
  const workspace = openWorkspace({ directory, runner, detailsEnabled: () => false, protectedRoots: [] })
  t.after(async () => { await workspace.close(); await rm(root, { recursive: true, force: true }) })
  const send = (type, body = {}) => workspace.handle({ requestId: randomUUID(), type, ...body })
  const { projectId } = send('openProject', { path: repo })
  const { threadId } = send('createThread', { projectId, provider: 'codex' })
  assert.equal(send('snapshot').state.supportsWorktrees, false)
  assert.equal(send('listWorktrees').ok, false)
  send('saveDraft', { threadId, draft: '需要审批' })
  const { turnId } = send('startTurn', { threadId, inputId: randomUUID(), draft: '需要审批' })
  await until(() => send('snapshot').state.threads[0].approvals.length === 1)
  const approval = send('snapshot').state.threads[0].approvals[0]
  const approvalId = approval.id ?? approval.approvalId
  const stopBlocked = send('stopBackground', { threadId, turnId })
  assert.equal(stopBlocked.ok, false)
  assert.match(stopBlocked.error, /后台任务/)
  const answered = send('answer', { threadId, turnId, approvalId, optionId: approval.options[0].id })
  assert.equal(answered.ok, true, answered.error || JSON.stringify(approval))
  assert.equal(await approvalDone, 'allow')
})

test('后台最后一项无结果结束时只结算原轮一次且不启动 wake', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(),'fish-bg-zero-result-')))
  const database = openDatabase(root), {db,transaction} = database
  t.after(()=>{database.close(); return rm(root,{recursive:true,force:true})})
  const stat = statSync(root,{bigint:true})
  db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)').run('project-zero','background test',root,String(stat.dev),String(stat.ino))
  db.prepare("INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES('thread-zero','project-zero','codex','',?)").run(new Date().toISOString())
  db.prepare("INSERT INTO turn(id,threadId,inputId,provider,status,updatedAt,startedAt) VALUES('turn-zero','thread-zero','input-zero','codex','background',?,?)")
    .run(new Date().toISOString(),new Date().toISOString())
  db.prepare("UPDATE thread SET turnId='turn-zero' WHERE id='thread-zero'").run()
  db.prepare("INSERT INTO message(id,threadId,turnId,role,title,text,status) VALUES('message-zero','thread-zero','turn-zero','assistant','','done','running')").run()
  const live = new Map(), finished = [], wakeStarts = []
  let queue
  const group = backgroundGroup(()=>queue.schedule())
  queue = backgroundQueue({db,transaction,live,runner:{background:()=>false},start:input=>{wakeStarts.push(input);return {afterCommit(){}}},push(){},notice(){},
    setStatus:db.prepare('UPDATE turn SET status=?,error=?,updatedAt=? WHERE id=?'),onFinish:(task,status)=>finished.push([task.turnId,status])})
  const task = {threadId:'thread-zero',turnId:'turn-zero',background:group,projectId:'project-zero'}
  group.observe({type:'step',id:'child-zero',backgroundKind:'task',status:'running'},'message-child',{title:'child'})
  assert.equal(queue.retain(task,{sessionId:'session-zero',provider:'codex',instanceId:'codex'}),true)
  group.observe({type:'step',id:'child-zero',backgroundKind:'task',status:'completed',discard:true},'message-child',{detail:'no model result'})
  await until(()=>finished.length===1)
  queue.schedule()
  await delay(20)
  assert.deepEqual(finished,[['turn-zero','completed']])
  assert.equal(wakeStarts.length,0)
  queue.shutdown()
})

test('wake 无法启动时结算已完成的原轮且不会重复回调', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(),'fish-bg-wake-fail-')))
  const database = openDatabase(root), {db,transaction} = database
  t.after(()=>{database.close(); return rm(root,{recursive:true,force:true})})
  const stat = statSync(root,{bigint:true})
  db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)').run('project-wake-fail','background test',root,String(stat.dev),String(stat.ino))
  db.prepare("INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES('thread-wake-fail','project-wake-fail','codex','',?)").run(new Date().toISOString())
  db.prepare("INSERT INTO turn(id,threadId,inputId,provider,status,updatedAt,startedAt) VALUES('turn-wake-fail','thread-wake-fail','input-wake-fail','codex','background',?,?)")
    .run(new Date().toISOString(),new Date().toISOString())
  db.prepare("UPDATE thread SET turnId='turn-wake-fail' WHERE id='thread-wake-fail'").run()
  const live = new Map(), finished = [], wakeStarts = []
  let queue
  const group = backgroundGroup(()=>queue.schedule())
  queue = backgroundQueue({db,transaction,live,runner:{background:()=>false},start:input=>{wakeStarts.push(input);return {afterCommit(){}}},push(){},notice(){},
    setStatus:db.prepare('UPDATE turn SET status=?,error=?,updatedAt=? WHERE id=?'),onFinish:(task,status)=>finished.push([task.turnId,status])})
  const task = {threadId:'thread-wake-fail',turnId:'turn-wake-fail',background:group,projectId:'project-wake-fail'}
  group.observe({type:'step',id:'child-wake-fail',backgroundKind:'task',status:'running'},'message-child',{title:'child'})
  queue.retain(task,{sessionId:'session-wake-fail',provider:'codex',instanceId:'codex'})
  group.observe({type:'step',id:'child-wake-fail',backgroundKind:'task',status:'completed'},'message-child',{detail:'result ready'})
  await until(()=>finished.length===1)
  queue.schedule(); await delay(20)
  assert.deepEqual(finished,[['turn-wake-fail','completed']])
  assert.equal(wakeStarts.length,0)
  queue.shutdown()
})

test('wake 成功时原 retained turn 保持不可变并与 wake turn 分别完成', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(),'fish-bg-wake-success-')))
  const database = openDatabase(root), {db,transaction} = database
  t.after(()=>{database.close(); return rm(root,{recursive:true,force:true})})
  const stat = statSync(root,{bigint:true})
  db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)').run('project-wake-success','background test',root,String(stat.dev),String(stat.ino))
  db.prepare("INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES('thread-wake-success','project-wake-success','codex','',?)").run(new Date().toISOString())
  db.prepare("INSERT INTO turn(id,threadId,inputId,provider,status,updatedAt,startedAt) VALUES('turn-wake-source','thread-wake-success','input-wake-source','codex','background',?,?)")
    .run(new Date().toISOString(),new Date().toISOString())
  db.prepare("UPDATE thread SET turnId='turn-wake-source' WHERE id='thread-wake-success'").run()
  const live = new Map(), finished = [], starts=[]
  let queue
  const group = backgroundGroup(()=>queue.schedule())
  queue = backgroundQueue({db,transaction,live,runner:{background:()=>true},start:input=>{
    starts.push(input)
    db.prepare("INSERT INTO turn(id,threadId,inputId,provider,status,updatedAt,startedAt) VALUES('turn-wake-next','thread-wake-success','input-wake-next','codex','starting',?,?)")
      .run(new Date().toISOString(),new Date().toISOString())
    db.prepare("UPDATE thread SET turnId='turn-wake-next' WHERE id='thread-wake-success'").run()
    return {turnId:'turn-wake-next',afterCommit(){db.prepare("UPDATE turn SET status='completed' WHERE id='turn-wake-next'").run()}}
  },push(){},notice(){},setStatus:db.prepare('UPDATE turn SET status=?,error=?,updatedAt=? WHERE id=?'),
    onFinish:(task,status)=>finished.push([task.turnId,status])})
  const task={threadId:'thread-wake-success',turnId:'turn-wake-source',background:group,projectId:'project-wake-success',plan:{row:{id:null}}}
  group.observe({type:'step',id:'child-wake-success',backgroundKind:'task',status:'running'},'message-child',{title:'child'})
  queue.retain(task,{sessionId:'session-wake-success',provider:'codex',instanceId:'codex'})
  group.observe({type:'step',id:'child-wake-success',backgroundKind:'task',status:'completed'},'message-child',{detail:'ready'})
  await until(()=>db.prepare("SELECT status FROM turn WHERE id='turn-wake-next'").get()?.status==='completed')
  assert.equal(task.turnId,'turn-wake-source','retained task keeps its immutable original turn ID')
  assert.equal(db.prepare("SELECT status FROM turn WHERE id='turn-wake-source'").get().status,'completed')
  assert.equal(db.prepare("SELECT status FROM turn WHERE id='turn-wake-next'").get().status,'completed')
  assert.deepEqual(finished,[],'wake ownership means the source background does not settle the task a second time')
  assert.equal(starts.length,1)
  queue.shutdown()
})

test('evaluateWaitHealth 与 formatSilentHint 准确区分正常、静默告警、退出排空超时和心跳超时', () => {
  const cfg = { postExitDrainMs: 800, heartbeatTimeoutMs: 60000, silentWarnMs: 60000 }
  assert.deepEqual(evaluateWaitHealth({ now: 10000, lastHeartbeatAt: 5000, lastOutputAt: 5000 }, cfg),
    { action: 'ok', reason: null, silent: false, silentMs: 5000 })
  assert.deepEqual(evaluateWaitHealth({ now: 120000, lastHeartbeatAt: 115000, lastOutputAt: 1000 }, cfg),
    { action: 'ok', reason: null, silent: true, silentMs: 119000 })
  assert.equal(formatSilentHint(119000, 60000), '1m 无新输出')
  assert.equal(formatSilentHint(30000, 60000), '')
  assert.equal(evaluateWaitHealth({ now: 2000, lastHeartbeatAt: 1900, lastOutputAt: 1900, exitedAt: 1000 }, cfg).action, 'drain_timeout')
  assert.equal(evaluateWaitHealth({ now: 70000, lastHeartbeatAt: 5000, lastOutputAt: 5000 }, cfg).action, 'timeout')
})

test('FishWait 主进程退出但孙进程仍占着 stdout 管道时，经短排空宽限自动收口不卡死', async t => {
  const f = fixture(t, 'codex', true)
  const started = Date.now()
  let orphanPid = null
  t.after(() => {
    if (orphanPid) {
      try { process.kill(orphanPid, 'SIGKILL') } catch {}
    }
  })
  await f.start('验证退出排空')
  // Spawn a short-lived parent that launches a detached grandchild inheriting stdout (sleeping 15s) and immediately exits 0.
  const script = `
    const { spawn } = require('node:child_process');
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {
      detached: true, windowsHide: true, stdio: ['ignore', process.stdout, process.stderr]
    });
    console.log('ORPHAN_PID=' + holder.pid);
    holder.unref();
    process.exit(0);
  `
  const reply = await f.run('run', process.execPath, '-e', script)
  assert.ok(reply.taskId)
  f.end()
  await until(() => f.prompts.length === 2)
  const elapsed = Date.now() - started
  assert.ok(elapsed < 5000, `expected post-exit drain to finish well under 5s, got ${elapsed}ms`)
  const continuationText = f.prompts[1].params.input[0].text
  const match = continuationText.match(/ORPHAN_PID=(\d+)/)
  if (match) orphanPid = Number(match[1])
  assert.match(continuationText, /"exitCode":0/)
  assert.match(continuationText, /主进程已退出/)
})

test('waitBridge 看门狗：保活心跳触发静默提示，心跳中断自动失败收口', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fish-wait-watchdog-')))
  const tool = buildWorkWait(root)
  const events = []
  const group = backgroundGroup(() => {})
  const bridge = await waitBridge(tool, {
    limits: { heartbeatTimeoutMs: 240, silentWarnMs: 70 },
  })
  t.after(async () => {
    bridge.close()
    await rm(root, { recursive: true, force: true, maxRetries: 6 })
  })
  const controller = new AbortController()
  bridge.bind({
    signal: controller.signal,
    background: group,
    onEvent(event) {
      events.push(event)
      group.observe(event, event.id, event)
    },
  }, [])

  const socket = connectTool(bridge.environment.CHONKYFISH_WAIT_SOCKET)
  t.after(() => socket.destroy())
  let incoming = ''
  socket.setEncoding('utf8')
  socket.on('data', chunk => { incoming += chunk })
  await new Promise(resolve => socket.once('connect', resolve))
  socket.write(JSON.stringify({ command: 'slow-build' }) + '\n')
  await until(() => incoming.includes('taskId'))

  // Send heartbeats with no output -> stays alive past heartbeatTimeoutMs and reports silent progress
  for (let i = 0; i < 4; i++) {
    await delay(80)
    socket.write(JSON.stringify({ heartbeat: true }) + '\n')
  }
  assert.ok(events.some(e => e.status === 'running' && typeof e.progress === 'string' && e.progress.includes('无新输出')))
  assert.ok(!events.some(e => e.status === 'failed'), 'heartbeats must keep job alive')

  // Stop sending heartbeats -> watchdog times out and marks job failed
  await until(() => events.some(e => e.status === 'failed'))
  const failed = events.find(e => e.status === 'failed')
  assert.match(failed.detail, /心跳超时/)
})
