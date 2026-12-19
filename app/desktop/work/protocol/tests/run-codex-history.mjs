import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readAgentHistory } from '../codex-history.js'

function fixture() {
  const root = { id: 'parent', cwd: '/project' }
  const child = { id: 'child', cwd: root.cwd, parentThreadId: root.id }
  const rootTurns = [{ id: 'root-turn', completedAt: 100, status: 'completed' }]
  const activity = { type: 'subAgentActivity', agentPath: '/root/helper', agentThreadId: 'child' }
  const items = [
    { ...activity, kind: 'interacted', startedAtMs: 93000 },
    { type: 'collabAgentToolCall', tool: 'wait', startedAtMs: 94000 },
    { ...activity, kind: 'completed', startedAtMs: 99000, id: 'subagent-completed-child-turn' },
  ]
  const answer = { type: 'agentMessage', id: 'result', phase: 'final_answer', text: '本轮回复\nAPI_KEY=private' }
  const turn = { id: 'child-turn', rootTurnId: 'root-turn', status: 'completed' }
  const messages = [
    { type: 'userMessage', id: 'task', content: [{ type: 'text', text: '检查文件' }] },
    { type: 'reasoning', id: 'hidden', summary: [], content: ['private'] },
    { ...answer, id: 'progress', phase: 'commentary', text: '进度' },
    { id: 'cmd', type: 'commandExecution', command: 'ls', aggregatedOutput: 'hello', status: 'completed' },
    { ...answer, id: 'moderated', moderation: { display: { mode: 'hide' } } },
    answer,
  ]
  const options = {
    sessionId: root.id, cwd: root.cwd, completedAt: 101000,
    steps: items.map((item, index) => ({ id: 's' + index, title: ['联系子智能体', '等待子智能体', '子智能体完成'][index],
      summary: item.agentPath || '', startedAt: item.startedAtMs })),
  }
  const threads = new Map([
    [root.id, { thread: root, turns: rootTurns, items }],
    [child.id, { thread: child, turns: [{ ...turn, id: 'old-turn', rootTurnId: 'previous' }, turn], items: messages }],
  ])
  const rpc = {
    options, notify(method) { assert.equal(method, 'initialized') },
    async setup(method, p) {
      if (method === 'initialize') return { userAgent: 'test' }
      const data = threads.get(p.threadId)
      if (method === 'thread/read') return { thread: data.thread }
      assert.equal(p.sortDirection, 'asc')
      const start = Number(p.cursor || 0)
      if (method === 'thread/turns/list') return {
        data: data.turns.slice(start, start + 2), nextCursor: start + 2 < data.turns.length ? String(start + 2) : null,
      }
      assert.equal(method, 'thread/items/list')
      const rows = data.pages ? data.pages.get(p.turnId) : data.items
      if (!data.pages) assert.equal(p.turnId, data.turns.at(-1).id)
      assert(rows, 'unexpected read of ' + p.turnId)
      const page = rows.slice(start, start + 2)
      return { data: page.map(item => ({ item, turnId: p.turnId })), nextCursor: start + 2 < rows.length ? String(start + 2) : null }
    },
  }
  return { lookup: async () => (await readAgentHistory(rpc)).agents, options, rootTurns, child, turn, items, answer, messages, threads }
}

test('按原生子线程归并联系、等待与完成，分页读取真实公开对话，兼容旧版标签和无 phase 回复', async () => {
  const { lookup, options, answer } = fixture()
  const results = await lookup()
  assert.equal(results.length, 1)
  const [agent] = results
  assert.equal(agent.name, '/root/helper')
  assert.equal(agent.status, 'completed')
  assert.deepEqual(agent.messages.map(m => [m.id, m.role, m.text]), [
    ['child-turn/task', 'user', '检查文件'], ['child-turn/progress', 'assistant', '进度'],
    ['child-turn/cmd', 'step', 'hello'], ['child-turn/result', 'assistant', '本轮回复\nAPI_KEY=•••'],
  ])
  assert.equal(agent.messages[2].kind, 'command')
  assert(!JSON.stringify(agent).includes('private'))
  answer.phase = null
  options.steps = options.steps.map(({ id, title }) => ({ id, title: title === '等待子智能体' ? title : '执行步骤' }))
  assert.deepEqual(await lookup(), results)
  options.steps.pop()
  assert.deepEqual(await lookup(), [])
})

test('原生轮次可直接定位多个子会话，不按别名合并，不伪造缺失的委派内容', async () => {
  const { lookup, options, child, turn, items, threads } = fixture()
  Object.assign(options, { nativeTurnId: 'root-turn', steps: [], completedAt: 0 })
  const other = { ...child, id: 'other-child' }
  items.push({ ...items[2], agentThreadId: other.id, id: 'subagent-completed-other-turn' })
  threads.set(other.id, { thread: other, turns: [{ ...turn, id: 'other-turn' }],
    items: [{ type: 'agentMessage', id: 'result', text: '另外一个结果' }] })
  const agents = await lookup()
  assert.deepEqual(agents.map(agent => agent.id), ['child', 'other-child'])
  assert.equal(agents[0].messages.length, 4)
  assert.deepEqual(agents[1].messages, [{ role: 'assistant', id: 'other-turn/result', text: '另外一个结果' }])
})

test('没有明确的同轮子会话关联时，不从历史中拼接其他回复', async () => {
  for (const change of [
    f => { f.options.cwd = '/elsewhere' }, f => { f.child.cwd = '/elsewhere' },
    f => { f.child.parentThreadId = 'unrelated' }, f => { f.options.completedAt += 5000 },
    f => { f.rootTurns.push({ ...f.rootTurns[0], id: 'another' }) },
    f => { f.turn.rootTurnId = 'previous' }, f => { f.turn.id = 'older' },
    f => { for (const step of f.options.steps) step.startedAt = 10 },
  ]) {
    const data = fixture()
    change(data)
    assert.deepEqual(await data.lookup(), [], String(change))
  }
})

test('复用子会话仅加载有本机记录的已完成前序轮，排除后续、不明确和未关联的轮次', async () => {
  const { lookup, options, rootTurns, threads, answer, turn, items } = fixture()
  const root = threads.get('parent'), child = threads.get('child')
  root.pages = new Map([['root-turn', items]])
  rootTurns.unshift(...['first', 'second', 'no-record', 'ambiguous', 'nearby'].map((id, i) =>
    ({ id, status: 'completed', completedAt: [10, 20, 30, 40, 41][i] })))
  rootTurns.push({ id: 'future', status: 'completed', completedAt: 200 })
  child.turns = rootTurns.map(t => t.id === 'root-turn' ? turn :
    { ...turn, id: 'child-' + t.id, rootTurnId: t.id })
  child.pages = new Map([
    ['child-first', [{ ...answer, text: '第一轮' }]], ['child-second', [{ ...answer, text: '第二轮' }]],
    ['child-turn', [{ ...answer, text: '当前轮' }]],
  ])
  const replies = async () => (await lookup())[0].messages.map(m => m.text)
  assert.deepEqual(await replies(), ['当前轮'])
  options.earlierTurns = [
    { nativeTurnId: 'future' }, { nativeTurnId: 'unknown' }, { nativeTurnId: null, completedAt: 40500 },
    { nativeTurnId: null, completedAt: 21000 }, { nativeTurnId: 'first' },
  ]
  assert.deepEqual(await replies(), ['第一轮', '第二轮', '当前轮'])
  options.nativeTurnId = 'root-turn'
  options.steps = []
  assert.deepEqual(await replies(), ['第一轮', '第二轮', '当前轮'])
  turn.rootTurnId = 'unrelated'
  assert.deepEqual(await lookup(), [])
})

test('子智能体的电脑操作从原生记录恢复，保留失败动作、应用标识并排除原始截图', async () => {
  const { lookup, messages } = fixture()
  messages.push({
    id: 'cua', type: 'mcpToolCall', server: 'cua_repl', tool: 'js', status: 'failed',
    arguments: { title: '查看窗口', code: 'private-script' }, error: { message: 'private-error' },
    result: { _meta: { 'codex/toolSurface': { kind:'computerUse', app:{ kind:'appId', appId:'com.apple.finder' } } },
      content: [{ type: 'image', data: 'private' }], structuredContent: { window: 'private-window' } },
  })
  const [child] = await lookup()
  const row = child.messages.at(-1)
  assert.equal(row.kind, 'computer')
  assert.equal(row.status, 'failed')
  assert.equal(row.appId, 'com.apple.finder')
  assert.equal(row.summary, '查看窗口')
  assert.equal(row.text, '')
  assert.doesNotMatch(JSON.stringify(row), /private/)
})
