/**
 * 桌面运行时：会话持久化、工具调用循环、旁白投递、日程到点投递、SSE。
 *
 *   node app/desktop/tests/run-runtime.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { contextWindow, createFishRuntime, repairToolPairs } from '../fish-runtime.js'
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
