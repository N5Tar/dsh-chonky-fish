/**
 * 桌面版事件引擎与记忆模块测试：
 *   - 未配模型时只采集 turn 入库，不提取
 *   - 配置本地假 OpenAI 服务后自动定时提取，/chonkyfish/events 返回完整事件
 *   - 旁白投递（deliver）记入活跃会话，但不抽取为 owner 语义事件
 *   - runtime.reset() 切换 epoch 后不与旧 turn 冲突，新轮次继续正常提取
 *   - 非流式 JSON 模型响应兼容；只读模式不启动采集/记忆写入
 *   - 记忆技能发布到 skills 目录，活跃会话写入 memory/sessions/YYYY-MM-DD.md
 *
 *   node app/desktop/tests/run-memory-events.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shanghaiStamp } from '../../../core/modules/memory/core.js'
import { createFishRuntime } from '../fish-runtime.js'
import { install as installMemory } from '../modules/memory.js'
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

function makeTempHome(prefix = 'chonkyfish-desktop-me-') {
  // realpathSync: macOS /var 是指向 /private/var 的符号链接，skills-file 会拒绝含符号链接祖先的目录。
  return mkdtempSync(join(realpathSync(tmpdir()), prefix))
}

async function waitUntil(predicate, { timeoutMs = 4000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  return await predicate()
}

/** 构造本地假 OpenAI 服务：按请求是否是事件抽取器自动返回对应格式。 */
async function startMockOpenAi({ mode = 'sse', chatReply = '哇，主人也喜欢 Minecraft 呀', extractMap = null } = {}) {
  const requests = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      requests.push({ url: req.url, auth: req.headers.authorization, body })
      const system = body.messages?.[0]?.content || ''
      const userText = body.messages?.at(-1)?.content || ''
      let content = chatReply

      if (system.includes('事件信息抽取器')) {
        const match = /"recordId":\s*"([^"]+)"/.exec(userText)
        const recordId = match?.[1] || 'desktop:2'
        let events = []
        if (typeof extractMap === 'function') {
          events = extractMap({ recordId, userText })
        } else if (userText.includes('Minecraft')) {
          events = [
            {
              category: 'preference',
              type: 'like_expressed',
              target: 'Minecraft',
              targetKind: 'object',
              polarity: 'positive',
              modality: 'asserted',
              sourceRecordId: recordId,
              sourceQuote: '我最近很喜欢 Minecraft',
              timeExpression: '最近',
            },
          ]
        }
        content = JSON.stringify({
          schemaVersion: '1.0',
          events,
          noEventReason: events.length ? null : 'no_semantic_content',
        })
      }

      if (mode === 'json' && system.includes('事件信息抽取器')) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 20 },
        }))
        return
      }

      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      const mid = Math.max(1, Math.floor(content.length / 2))
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: content.slice(0, mid) } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: content.slice(mid) } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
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

await test('技能插件停用时仍写活跃会话索引，不调用技能服务或自行写库', async () => {
  const home = makeTempHome()
  const paths = { memory: join(home, 'memory'), skills: join(home, 'skills'), workspace: home }
  const runtime = createFishRuntime({
    sessionFile: join(home, 'session.json'),
    sendTurn: async () => ({ text: '收到' }),
  })
  let writes = 0
  try {
    const memory = await installMemory(runtime, {
      resources: { paths, spec: { PRESET: 'chonkyfish' }, getConfig: () => ({ memory: { enabled: true } }) },
      isActive: id => id !== 'companion.skills',
      skillsService: { run: async () => { writes += 1 } },
    })
    runtime.track(memory.close)
    await runtime.send('你好')
    await runtime.close()
    assert.equal(writes, 0)
    assert.equal(existsSync(paths.skills), false)
    const day = shanghaiStamp(Date.parse(runtime.getEntries()[0].at)).date
    assert.ok(readFileSync(join(paths.memory, 'sessions', day + '.md'), 'utf8').includes(runtime.sessionId))
  } finally {
    await runtime.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('未配模型时事件引擎只采集 turn 并落库；同时发布记忆技能并写活跃会话索引', async () => {
  const home = makeTempHome()
  const server = await startPageServer({
    homeRoot: home,
    dshRunning: false,
    sendTurn: async text => ({ text: `收到：${text}` }),
    logger: { warn: () => {} },
  })
  try {
    const base = `http://127.0.0.1:${server.port}`
    // 1. 记忆技能已写入 skills 目录，且不覆盖已有技能
    const memorySkillPath = join(home, 'chonkyfish', 'skills', 'memory.json')
    const skillDoc = JSON.parse(readFileSync(memorySkillPath, 'utf8'))
    assert.equal(skillDoc.skillId, 'memory')
    assert.match(skillDoc.snapshots.at(-1).guide, /我的记忆/)
    const skillsList = await (await fetch(`${base}/chonkyfish/skills`)).json()
    assert.equal(skillsList.ok, true)
    assert.equal(skillsList.data.items.some(item => item.skillId === 'memory'), true)

    // 2. 跑一轮对话（未配模型）
    const turnRes = await fetch(`${base}/desktop/turn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '我最近很喜欢 Minecraft' }),
    })
    assert.equal(turnRes.status, 200)
    assert.deepEqual(await turnRes.json(), { ok: true, text: '收到：我最近很喜欢 Minecraft' })

    // 3. 事件引擎已采集 turn 入库，因未配模型暂不提取
    const stats = server.modules.events.engine.stats()
    assert.equal(stats.jobs.pending, 1)
    assert.equal(stats.events, 0)
    assert.equal(await server.modules.events.runOnce(), null)

    // 4. /chonkyfish/events 路由由 events 模块接管且返回契约一致
    const eventsPayload = await (await fetch(`${base}/chonkyfish/events?limit=30`)).json()
    assert.equal(eventsPayload.ok, true)
    assert.deepEqual(eventsPayload.events, [])
    assert.equal(eventsPayload.stats.jobs.pending, 1)

    // 5. active-sessions 索引记录了当天的 desktop 会话
    await server.modules.memory.close()
    const today = shanghaiStamp(Date.now()).date
    const indexText = readFileSync(join(home, 'chonkyfish', 'memory', 'sessions', `${today}.md`), 'utf8')
    assert.match(indexText, /^- desktop \| 首次 \d{2}:\d{2} \| 最近 \d{2}:\d{2}$/m)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('配置本地假 OpenAI 服务后定时自动完成事件提取，/chonkyfish/events 返回提取结果', async () => {
  const home = makeTempHome()
  const mockApi = await startMockOpenAi({ mode: 'sse' })
  // 写入较短的提取间隔（资源消毒下限 1000ms），验证定时轮询提取真正生效
  const seedServer = await startPageServer({ homeRoot: home, dshRunning: false, logger: { warn: () => {} } })
  await seedServer.close()
  const configFile = join(home, 'chonkyfish', 'config.json')
  const cfg = JSON.parse(readFileSync(configFile, 'utf8'))
  cfg.eventEngine.extractTickMs = 1000
  cfg.eventEngine.extractBatch = 2
  writeFileSync(configFile, JSON.stringify(cfg, null, 2) + '\n')

  const server = await startPageServer({ homeRoot: home, dshRunning: false, logger: { warn: () => {} } })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const saveModel = await fetch(`${base}/chonkyfish/models`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        activeId: 'mock-openai',
        providers: [{
          id: 'mock-openai',
          name: 'Mock OpenAI',
          baseUrl: mockApi.baseUrl,
          model: 'mock-chat',
          apiKey: 'sk-extract-test',
        }],
      }),
    })
    assert.equal(saveModel.status, 200)

    const turnRes = await fetch(`${base}/desktop/turn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '我最近很喜欢 Minecraft' }),
    })
    assert.equal(turnRes.status, 200)

    const eventsPayload = await waitUntil(async () => {
      const body = await (await fetch(`${base}/chonkyfish/events?sessionId=desktop&limit=30`)).json()
      return body.events?.length >= 1 ? body : null
    }, { timeoutMs: 4000, intervalMs: 50 })

    assert.ok(eventsPayload, '定时提取应在超时前完成并可从 /chonkyfish/events 查到')
    assert.equal(eventsPayload.ok, true)
    assert.equal(eventsPayload.count, 1)
    assert.equal(eventsPayload.events[0].sessionId, 'desktop')
    assert.equal(eventsPayload.events[0].category, 'preference')
    assert.equal(eventsPayload.events[0].type, 'preference.like_expressed')
    assert.equal(eventsPayload.events[0].target, 'Minecraft')
    assert.equal(eventsPayload.events[0].quote, '我最近很喜欢 Minecraft')
    assert.equal(eventsPayload.events[0].evidenceStatus, 'reported')
    assert.equal(eventsPayload.events[0].recordId, 'desktop:2')
    assert.equal(eventsPayload.stats.jobs.succeeded, 1)

    const extractReq = mockApi.requests.find(item => (item.body?.messages?.[0]?.content || '').includes('事件信息抽取器'))
    assert.ok(extractReq, '假 OpenAI 服务应收到事件抽取请求')
    assert.equal(extractReq.auth, 'Bearer sk-extract-test')
    assert.equal(extractReq.body.model, 'mock-chat')
  } finally {
    await server.close()
    await mockApi.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('旁白投递跳过语义提取；reset 切换 epoch 后新轮次继续正常提取；支持非流式 JSON 提取响应', async () => {
  const home = makeTempHome()
  const mockApi = await startMockOpenAi({
    mode: 'json',
    extractMap: ({ recordId, userText }) => {
      if (userText.includes('露营')) {
        return [{
          category: 'goal',
          type: 'intention_expressed',
          target: '去露营',
          targetKind: 'activity',
          polarity: 'positive',
          modality: 'intended',
          sourceRecordId: recordId,
          sourceQuote: '我打算周末去露营',
        }]
      }
      return []
    },
  })
  const server = await startPageServer({ homeRoot: home, dshRunning: false, logger: { warn: () => {} } })
  try {
    const base = `http://127.0.0.1:${server.port}`
    await fetch(`${base}/chonkyfish/models`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        activeId: 'mock-json',
        providers: [{ id: 'mock-json', name: 'Mock JSON', baseUrl: mockApi.baseUrl, model: 'mock-json-model', apiKey: 'sk-json' }],
      }),
    })

    // 1. 旁白投递（schedule）不应抽出 owner 语义事件
    const delivered = await server.runtime.deliver('desktop', '到点啦：写今天日记', { source: { kind: 'schedule' } })
    assert.equal(delivered.ok, true)
    await delivered.done
    await server.modules.events.runOnce()
    const afterDeliver = server.modules.events.engine.stats()
    assert.equal(afterDeliver.events, 0)
    assert.equal(afterDeliver.audits.autonomous_or_injected_turn, 1)

    // 2. 第一轮普通对话
    await server.runtime.send('今天天气不错')
    await server.modules.events.runOnce()
    assert.equal(server.modules.events.engine.stats().jobs.skipped, 1)

    // 3. reset 切换 epoch：新对话 turn 不应与旧 turn 冲突
    const epochBefore = server.runtime.epoch
    server.runtime.reset()
    assert.notEqual(server.runtime.epoch, epochBefore)

    await server.runtime.send('我打算周末去露营')
    const summary = await server.modules.events.runOnce()
    assert.equal(summary.succeeded, 1)

    const body = await (await fetch(`${base}/chonkyfish/events?limit=30`)).json()
    assert.equal(body.ok, true)
    assert.equal(body.events.length, 1)
    assert.equal(body.events[0].type, 'goal.intention_expressed')
    assert.equal(body.events[0].target, '去露营')
    assert.equal(body.events[0].evidenceStatus, 'intent')
    assert.equal(body.events[0].sessionId, 'desktop')

    // 4. 活跃会话记录不受 reset 影响，当天仍有 desktop 索引
    await server.modules.memory.close()
    const today = shanghaiStamp(Date.now()).date
    const indexText = readFileSync(join(home, 'chonkyfish', 'memory', 'sessions', `${today}.md`), 'utf8')
    assert.match(indexText, /^- desktop \| 首次 \d{2}:\d{2} \| 最近 \d{2}:\d{2}$/m)
  } finally {
    await server.close()
    await mockApi.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('只读模式下不启动事件引擎与记忆写入，保留 page-server 只读查询', async () => {
  const home = makeTempHome()
  const seed = await startPageServer({ homeRoot: home, dshRunning: false, logger: { warn: () => {} } })
  await seed.close()
  // 清理首次启动写入的 memory 技能，验证只读模式下不会补写
  rmSync(join(home, 'chonkyfish', 'skills', 'memory.json'), { force: true })

  const ro = await startPageServer({
    homeRoot: home,
    dshRunning: true,
    sendTurn: async () => ({ text: '只读回复' }),
    logger: { warn: () => {} },
  })
  try {
    assert.equal(ro.hostMode.readOnly, true)
    assert.equal(ro.modules.events.engine, undefined)
    assert.equal(ro.modules.memory.writer, undefined)
    const events = await (await fetch(`http://127.0.0.1:${ro.port}/chonkyfish/events`)).json()
    assert.equal(events.ok, true)
    assert.deepEqual(events.events, [])
    await ro.runtime.send('你好')
    await ro.modules.memory.close?.()
    assert.equal(
      (() => { try { readFileSync(join(home, 'chonkyfish', 'skills', 'memory.json')); return true } catch { return false } })(),
      false,
    )
    const today = shanghaiStamp(Date.now()).date
    assert.equal(
      (() => { try { readFileSync(join(home, 'chonkyfish', 'memory', 'sessions', `${today}.md`)); return true } catch { return false } })(),
      false,
    )
  } finally {
    await ro.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('重启后不覆盖已有 memory 技能，且新对话 turn/seq 单调递增不冲突', async () => {
  const home = makeTempHome()
  const mockApi = await startMockOpenAi({
    mode: 'sse',
    extractMap: ({ recordId, userText }) => {
      if (userText.includes('拉面')) {
        return [{
          category: 'preference',
          type: 'like_expressed',
          target: '豚骨拉面',
          targetKind: 'object',
          polarity: 'positive',
          modality: 'asserted',
          sourceRecordId: recordId,
          sourceQuote: '我超爱吃豚骨拉面',
        }]
      }
      return []
    },
  })
  const first = await startPageServer({ homeRoot: home, dshRunning: false, logger: { warn: () => {} } })
  try {
    const base1 = `http://127.0.0.1:${first.port}`
    await fetch(`${base1}/chonkyfish/models`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        activeId: 'mock',
        providers: [{ id: 'mock', name: 'Mock', baseUrl: mockApi.baseUrl, model: 'm', apiKey: 'k' }],
      }),
    })
    await first.runtime.send('今天天气不错')
    await first.modules.events.runOnce()
  } finally {
    await first.close()
  }

  // 修改已有 memory 技能，验证重启不会覆盖用户自定义内容
  const memorySkillPath = join(home, 'chonkyfish', 'skills', 'memory.json')
  const customSkill = JSON.parse(readFileSync(memorySkillPath, 'utf8'))
  customSkill.snapshots.at(-1).guide += '\n\n自定义补充'
  writeFileSync(memorySkillPath, JSON.stringify(customSkill))

  const second = await startPageServer({ homeRoot: home, dshRunning: false, logger: { warn: () => {} } })
  try {
    const afterRestartSkill = JSON.parse(readFileSync(memorySkillPath, 'utf8'))
    assert.match(afterRestartSkill.snapshots.at(-1).guide, /自定义补充/)

    await second.runtime.send('我超爱吃豚骨拉面')
    const summary = await second.modules.events.runOnce()
    assert.equal(summary.succeeded, 1)

    const events = await (await fetch(`http://127.0.0.1:${second.port}/chonkyfish/events?limit=30`)).json()
    assert.equal(events.ok, true)
    assert.equal(events.events.length, 1)
    assert.equal(events.events[0].target, '豚骨拉面')
  } finally {
    await second.close()
    await mockApi.close()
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
