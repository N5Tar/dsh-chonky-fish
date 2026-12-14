/**
 * 桌面运行时：会话持久化、工具调用循环、旁白投递、日程到点投递、SSE。
 *
 *   node app/desktop/tests/run-runtime.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { contextWindow, createDesktopRegistry, createFishRuntime, repairToolPairs, sanitizeAssistantText } from '../fish-runtime.js'
import { startPageServer } from '../page-server.js'

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error })
  }
}

/** 本地假 OpenAI SSE：按脚本逐轮回放。每轮是 { text } 或 { tool: { name, arguments } }。 */
async function fakeModel(script) {
  const requests = []
  let index = 0
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      requests.push(body)
      const step = script[Math.min(index, script.length - 1)]
      index += 1
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      if (step.tool) {
        if (step.text) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: step.text } }] })}\n\n`)
        }
        const args = JSON.stringify(step.tool.arguments)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: step.tool.name, arguments: args.slice(0, 10) } }] } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(10) } }] }, finish_reason: 'tool_calls' }] })}\n\n`)
      } else {
        for (const part of [step.text.slice(0, 2), step.text.slice(2)]) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`)
        }
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    requests,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

await test('独立登记保留原所有者，拒绝工具、服务、精确与前缀路由冲突', async () => {
  const registry = createDesktopRegistry()
  const { tools, webServer: routes, get } = registry.shim()
  const handler = () => 'first'
  const def = { name: 'probe', execute: handler }
  const remove = tools.register(def)
  assert.throws(() => tools.register(def), /DUPLICATE_TOOL/)
  assert.equal(await tools.execute('probe', {}), 'first')
  remove()
  tools.register(def)
  remove()
  assert.ok(tools.has(def.name))
  registry.provide('probe', handler)
  assert.throws(() => registry.provide('probe', () => 'other'), /DUPLICATE_SERVICE/)
  assert.equal(get('probe'), handler)
  const exact = { path: '/example/view', handler }
  const prefix = { path: '/example/', kind: 'prefix', handler }
  const unregister = routes.register(exact)
  assert.throws(() => routes.register(exact), /OVERLAPPING_ROUTE/)
  assert.throws(() => routes.register(prefix), /OVERLAPPING_ROUTE/)
  unregister()
  routes.register(prefix)
  assert.throws(() => routes.register(exact), /OVERLAPPING_ROUTE/)
  assert.throws(() => routes.register({ ...prefix, path: '/example/api/' }), /OVERLAPPING_ROUTE/)
  assert.equal(routes.match(exact.path), handler)
  await registry.close()
  assert.equal(routes.match(exact.path), null)
  assert.equal(get('probe'), undefined)
  assert.equal(tools.has(def.name), false)
  assert.throws(() => tools.register(def), /CLOSED/)
})

await test('聊天重开复用宿主登记，工具只在会话有效时获得最新身份', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-runtime-'))
  const registry = createDesktopRegistry()
  const sessionFile = join(dir, 'session.json')
  const order = []
  try {
    registry.track(() => order.push('host'))
    registry.tools.register({ name: 'identity', execute: (_, { epoch }) => epoch || 'detached' })
    const identity = () => registry.tools.execute('identity', {})
    assert.equal(await identity(), 'detached')
    assert.deepEqual(readdirSync(dir), [])
    const runtime = createFishRuntime({ sessionFile, registry })
    assert.equal(runtime.tools, registry.tools)
    assert.equal(runtime.routes, registry.routes)
    assert.throws(() => createFishRuntime({ sessionFile, registry }), /DUPLICATE_DESKTOP_SESSION/)
    assert.equal(await identity(), runtime.epoch)
    const previous = runtime.epoch
    let resets = 0
    runtime.shim().on('reset', () => { resets++ })
    runtime.provide('chat-service', runtime)
    runtime.reset()
    assert.equal(resets, 1)
    assert.notEqual(runtime.epoch, previous)
    assert.equal(await identity(), runtime.epoch)
    runtime.track(() => order.push('first'))
    runtime.track(async () => {
      order.push('second')
      await Promise.resolve()
      order.push('done')
      throw new Error('failure in cleanup')
    })
    await Promise.all([runtime.close(), runtime.close()])
    assert.deepEqual(order, ['second', 'done', 'first'])
    assert.equal(await identity(), 'detached')
    const next = createFishRuntime({ sessionFile, registry })
    assert.equal(next.shim().get('chat-service'), undefined)
    next.reset()
    assert.equal(resets, 1)
    assert.equal(await identity(), next.epoch)
    await next.close()
    await registry.close()
    assert.deepEqual(order, ['second', 'done', 'first', 'host'])
  } finally {
    await registry.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('只读会话不建文件、不归档、不接收主人消息或内部旁白', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-runtime-'))
  const registry = createDesktopRegistry({ readOnly: true })
  let sends = 0
  const runtime = createFishRuntime({
    sessionFile: join(dir, 'session.json'), registry, readOnly: false,
    fallbackSend: async () => { sends += 1 },
  })
  try {
    const epoch = runtime.epoch
    const refused = { ok: false, error: 'read-only' }
    assert.deepEqual(await runtime.send('你好'), refused)
    assert.deepEqual(await runtime.deliver(runtime.sessionId, '提醒'), refused)
    assert.deepEqual(runtime.reset(), refused)
    assert.equal(runtime.epoch, epoch)
    assert.deepEqual(runtime.getEntries(), [])
    assert.equal(sends, 0)
    assert.deepEqual(readdirSync(dir), [])
  } finally {
    await runtime.close()
    await registry.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('停止聊天先取消正在执行和排队的轮次，再逆序等待清理', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-runtime-'))
  const order = []
  const runtime = createFishRuntime({
    sessionFile: join(dir, 'session.json'),
    fallbackSend(text, { signal }) {
      order.push(text)
      return new Promise((_, reject) => signal.addEventListener('abort', () => {
        order.push('abort')
        reject(signal.reason)
      }, { once: true }))
    },
  })
  try {
    runtime.track(() => order.push('first'))
    runtime.shim().effect(() => async () => {
      await Promise.resolve()
      order.push('second')
    })
    const active = runtime.send('active')
    const queued = runtime.send('queued')
    await runtime.close()
    assert.equal((await active).ok, false)
    assert.equal((await queued).error, 'closed')
    assert.equal((await runtime.send('late')).error, 'closed')
    assert.deepEqual(order, ['active', 'abort', 'second', 'first'])
  } finally {
    await runtime.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('会话落盘：重开运行时仍是同一段对话（修复每次进悄悄话都是新对话）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-runtime-'))
  const model = await fakeModel([{ text: '记得你呀' }, { text: '还在这儿' }])
  try {
    const sessionFile = join(dir, 'chat-session.json')
    const provider = () => ({ baseUrl: model.baseUrl, model: 'm', apiKey: 'k' })
    const first = createFishRuntime({ sessionFile, getProvider: provider })
    await first.send('你好')
    first.close()
    const second = createFishRuntime({ sessionFile, getProvider: provider })
    assert.deepEqual(second.getMessages().map(m => [m.role, m.text]), [['user', '你好'], ['fish', '记得你呀']])
    await second.send('还记得吗')
    // 第二轮请求带上了第一轮的上下文
    const sent = model.requests[1].messages.map(m => m.content)
    assert.equal(sent.includes('你好'), true)
    assert.equal(sent.includes('记得你呀'), true)
    second.reset()
    assert.equal(second.getMessages().length, 0)
    assert.equal(readdirSync(join(dir, 'chat-archive')).length, 1)
  } finally {
    await model.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('工具调用循环：模型调工具 → 执行 → 带结果再问 → 最终回复', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-runtime-'))
  const model = await fakeModel([{ tool: { name: 'echo', arguments: { word: '咕噜' } } }, { text: '工具说了咕噜' }])
  try {
    const runtime = createFishRuntime({ sessionFile: join(dir, 's.json'), getProvider: () => ({ baseUrl: model.baseUrl, model: 'm' }) })
    const seen = []
    runtime.on('tool/call', call => seen.push(call.name))
    runtime.tools.register({
      name: 'echo',
      description: 'echo',
      parameters: { type: 'object', properties: { word: { type: 'string' } } },
      execute: async args => ({ said: args.word }),
    })
    runtime.tools.register({ name: 'hidden', description: 'x', execute: async () => 'x' }, { when: () => false })
    await runtime.send('试试工具')
    assert.deepEqual(seen, ['echo'])
    assert.deepEqual(model.requests[0].tools.map(t => t.function.name), ['echo'])
    const toolMessage = model.requests[1].messages.find(m => m.role === 'tool')
    assert.equal(toolMessage.content, '{"said":"咕噜"}')
    assert.equal(runtime.getMessages().at(-1).text, '工具说了咕噜')
    // 工具和 tool_calls 不出现在页面消息里
    assert.equal(runtime.getMessages().length, 2)
  } finally {
    await model.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('旁白投递：对主人不可见、带标记交给模型、忙时返回 agent-busy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-runtime-'))
  const model = await fakeModel([{ text: '主人，该写日记啦' }])
  try {
    const runtime = createFishRuntime({ sessionFile: join(dir, 's.json'), getProvider: () => ({ baseUrl: model.baseUrl, model: 'm' }) })
    assert.deepEqual(await runtime.deliver('other', 'x'), { ok: false, error: 'no-agent' })
    const delivered = await runtime.deliver(runtime.sessionId, '到点：写今天的日记', { source: { kind: 'schedule' } })
    assert.equal(delivered.ok, true)
    assert.deepEqual(await runtime.deliver(runtime.sessionId, '再来'), { ok: false, error: 'agent-busy' })
    await delivered.done
    const prompt = model.requests[0].messages.at(-1).content
    assert.match(prompt, /系统旁白·schedule/)
    assert.deepEqual(runtime.getMessages().map(m => m.role), ['fish'])
  } finally {
    await model.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('网络瞬断 (UND_ERR_SOCKET: other side closed) 自动换新连接重试成功', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-runtime-retry-'))
  let attempts = 0
  let secondHeaderConnection = null
  const fetchImpl = async (_url, init) => {
    attempts += 1
    if (attempts === 1) {
      const err = new TypeError('fetch failed')
      err.cause = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })
      throw err
    }
    secondHeaderConnection = init.headers?.connection
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"重连成功"}}]}\n\ndata: [DONE]\n\n'))
        controller.close()
      },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  try {
    const runtime = createFishRuntime({
      sessionFile: join(dir, 's.json'),
      getProvider: () => ({ baseUrl: 'https://api.example.test/v1', model: 'm', apiKey: 'k' }),
      fetchImpl,
    })
    await runtime.send('测试断连重试')
    assert.equal(attempts, 2)
    assert.equal(secondHeaderConnection, 'close')
    assert.equal(runtime.getMessages().at(-1).text, '重连成功')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('上下文截断与工具配对修复', () => {
  const entries = [
    { role: 'user', content: 'a' },
    { role: 'assistant', content: null, tool_calls: [{ id: 't1', function: { name: 'x', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 't1', content: 'r' },
    { role: 'assistant', content: 'b' },
    { role: 'user', content: 'c' },
  ]
  assert.equal(contextWindow(entries, 2)[0].content, 'a')
  const repaired = repairToolPairs([
    { role: 'assistant', content: null, tool_calls: [{ id: 'a' }, { id: 'b' }] },
    { role: 'tool', tool_call_id: 'a', content: 'ok' },
    { role: 'tool', tool_call_id: 'zzz', content: 'orphan' },
  ])
  assert.deepEqual(repaired.map(m => m.tool_call_id || m.role), ['assistant', 'a', 'b'])
})

await test('页面宿主：鱼鱼用 fish_schedule 排日程，日程页接口能看到；SSE 推送快照', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-runtime-home-'))
  const model = await fakeModel([
    { tool: { name: 'fish_schedule', arguments: { action: 'create', title: '写今天的日记', prompt: '写日记', recurrence: 'daily', at: '22:00' } } },
    { text: '排好啦' },
  ])
  const server = await startPageServer({ homeRoot: home, dshRunning: false, logger: { warn: () => {} } })
  try {
    const base = `http://127.0.0.1:${server.port}`
    await fetch(`${base}/chonkyfish/models`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ activeId: 'p', providers: [{ id: 'p', name: 'P', baseUrl: model.baseUrl, model: 'm', apiKey: 'k' }] }),
    })
    const snapshots = []
    const stream = await fetch(`${base}/desktop/chat/stream`)
    const reader = stream.body.getReader()
    const decoder = new TextDecoder()
    let streamBuffer = ''
    const pumping = (async () => {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        streamBuffer += decoder.decode(value, { stream: true })
        let cut
        while ((cut = streamBuffer.indexOf('\n\n')) !== -1) {
          const frame = streamBuffer.slice(0, cut)
          streamBuffer = streamBuffer.slice(cut + 2)
          if (frame.startsWith('data: ')) snapshots.push(JSON.parse(frame.slice(6)))
        }
      }
    })().catch(() => {})
    const accepted = await fetch(`${base}/desktop/chat/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '每天十点提醒你写日记' }) })
    assert.equal(accepted.status, 202)
    for (let i = 0; i < 100 && !(snapshots.at(-1)?.messages?.at(-1)?.text === '排好啦' && !snapshots.at(-1).running); i += 1) {
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    assert.equal(snapshots.at(-1).messages.at(-1).text, '排好啦')
    assert.equal(snapshots.some(s => s.running), true)
    await reader.cancel().catch(() => {})
    await pumping
    const schedule = await (await fetch(`${base}/chonkyfish/schedule`)).json()
    assert.equal(schedule.items.length, 1)
    assert.equal(schedule.items[0].title, '写今天的日记')
    // 刷新页面：快照里还是同一段对话
    const again = await (await fetch(`${base}/desktop/chat`)).json()
    assert.deepEqual(again.messages.map(m => m.text), ['每天十点提醒你写日记', '排好啦'])
    assert.equal(again.tools.includes('fish_schedule'), true)
    assert.equal(again.tools.includes('diary'), true)
    const html = await (await fetch(`${base}/page?view=chat`)).text()
    assert.equal(html.includes('/desktop/chat/stream'), true)
    const sessionOnDisk = JSON.parse(readFileSync(join(home, 'desktop', 'chat-session.json'), 'utf8'))
    assert.equal(sessionOnDisk.entries.length >= 4, true)
  } finally {
    await server.close()
    await model.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('中间带 tool_calls 的自述与泄漏的 DSML 标记不展示在对话框中（含历史会话兼容）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-runtime-filter-'))
  const model = await fakeModel([
    { text: '我向主人说明原因：先查一下日志再回复。', tool: { name: 'echo', arguments: { word: 'ok' } } },
    { text: '真正的最终回答\n\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="bash"></｜｜DSML｜｜ calls>' },
    { text: '\n\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="bash">\n</｜｜DSML｜｜ calls>' },
  ])
  try {
    assert.equal(sanitizeAssistantText('你好<｜DSML', { streaming: true }), '你好')
    assert.equal(sanitizeAssistantText('Hello ', { streaming: true }), 'Hello ')
    assert.equal(sanitizeAssistantText('<｜｜DSML｜｜ calls>foo</｜｜DSML｜｜ calls>'), '')
    assert.equal(
      sanitizeAssistantText('\n\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="bash">\n<｜｜DSML｜｜ parameter name="command" string="true">echo hi</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'),
      '',
    )
    assert.equal(sanitizeAssistantText('正文\n<｜DSML｜invoke name="x">bar</｜DSML｜invoke>'), '正文')

    const sessionFile = join(dir, 'chat-session.json')
    // 预置旧会话里已落盘的污染记录（带 tool_calls 且 visible=true，以及纯 DSML 泄漏）
    writeFileSync(sessionFile, JSON.stringify({
      version: 1,
      sessionId: 'desktop',
      epoch: 'ep-1',
      createdAt: '2026-12-14T00:00:00.000Z',
      entries: [
        { id: 'old-u', at: '2026-12-14T03:00:00.000Z', role: 'user', content: '历史提问', visible: true },
        { id: 'old-leak-tc', at: '2026-12-14T03:00:01.000Z', role: 'assistant', content: '我向主人说明原因：草稿', tool_calls: [{ id: 'c0', type: 'function', function: { name: 'bash', arguments: '{}' } }], visible: true },
        { id: 'old-tool', at: '2026-12-14T03:00:02.000Z', role: 'tool', tool_call_id: 'c0', content: 'ok', visible: false },
        { id: 'old-dsml', at: '2026-12-14T03:00:03.000Z', role: 'assistant', content: '<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="bash"></｜｜DSML｜｜ calls>', visible: true },
        { id: 'old-ok', at: '2026-12-14T03:00:04.000Z', role: 'assistant', content: '历史真正回复', visible: true },
      ],
    }))

    const runtime = createFishRuntime({ sessionFile, getProvider: () => ({ baseUrl: model.baseUrl, model: 'm' }) })
    // 历史污染记录在 getMessages() 中被立即过滤
    assert.deepEqual(runtime.getMessages().map(m => [m.role, m.text]), [
      ['user', '历史提问'],
      ['fish', '历史真正回复'],
    ])

    runtime.tools.register({
      name: 'echo',
      description: 'echo',
      parameters: { type: 'object', properties: { word: { type: 'string' } } },
      execute: async args => String(args.word || ''),
    })

    await runtime.send('怎么回事？')
    const msgsAfterFirst = runtime.getMessages()
    assert.equal(msgsAfterFirst.some(m => m.text.includes('我向主人说明原因')), false, '中间 tool_calls 自述不应展示')
    assert.equal(msgsAfterFirst.at(-1).text, '真正的最终回答', '尾部 DSML 应被剥离')
    const rawIntermediate = runtime.getEntries().find(e => typeof e.content === 'string' && e.content.includes('先查一下日志再回复'))
    assert.ok(rawIntermediate, '中间步骤仍保留在 entries 供上下文配对')
    assert.equal(rawIntermediate.visible, false, '中间步骤 visible 应为 false')

    await runtime.send('再试一次')
    const msgsAfterSecond = runtime.getMessages()
    assert.equal(msgsAfterSecond.some(m => m.text.includes('DSML')), false, '纯 DSML 泄漏不应出现在可见消息')
    const rawDsmlOnly = runtime.getEntries().at(-1)
    assert.equal(rawDsmlOnly.visible, false, '纯 DSML 泄漏 visible 应为 false')
    runtime.close()
  } finally {
    await model.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const item of results) {
  if (!item.ok) {
    console.error('FAIL', item.name)
    console.error(item.error)
    process.exitCode = 1
  } else {
    console.log('ok', item.name)
  }
}
if (results.some(item => !item.ok)) process.exit(1)
console.log(`${results.length} passed`)
