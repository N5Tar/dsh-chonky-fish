/**
 * 桌面版配置接口、首次设置、语音、后台任务测试：
 *
 *   node app/desktop/tests/run-settings-voice-tasks.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP, ROUTES } from '../../../core/contracts/spec.js'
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

async function waitFor(predicate, timeoutMs = 6000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error('waitFor timed out')
}

/** 本地假 OpenAI SSE 服务：根据请求内容区分主会话与后台任务循环。 */
async function startMockOpenAiServer() {
  const requests = []
  let resolveSecondMainTurn
  const secondMainTurnDone = new Promise(resolve => { resolveSecondMainTurn = resolve })

  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      requests.push(body)
      const messages = body.messages || []
      const systemText = String(messages[0]?.content || '')
      const isBackground = systemText.includes('后台任务执行器')
      const last = messages.at(-1)

      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      if (isBackground) {
        if (last?.role === 'user') {
          const args = JSON.stringify({ word: '小鱼干' })
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'bg_call_1', type: 'function', function: { name: 'echo_bg', arguments: args } }] }, finish_reason: 'tool_calls' }] })}\n\n`)
        } else if (last?.role === 'tool') {
          const parsed = JSON.parse(last.content)
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `后台拿到：${parsed.echoed}` }, finish_reason: 'stop' }] })}\n\n`)
        }
      } else {
        const isNoticeTurn = last?.role === 'user' && String(last.content || '').includes('受管理任务的真实状态更新')
        if (isNoticeTurn) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '主会话收到啦：后台拿到：小鱼干' }, finish_reason: 'stop' }] })}\n\n`)
          resolveSecondMainTurn?.()
        } else if (last?.role === 'user') {
          const args = JSON.stringify({ toolName: 'echo_bg', arguments: { word: '小鱼干' } })
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'main_call_1', type: 'function', function: { name: 'fish_task_start', arguments: args } }] }, finish_reason: 'tool_calls' }] })}\n\n`)
        } else if (last?.role === 'tool') {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '任务已启动，稍后告诉你结果' }, finish_reason: 'stop' }] })}\n\n`)
        }
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    requests,
    secondMainTurnDone,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

await test('config GET/PUT 支持修订号 CAS 校验', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-desktop-config-'))
  const server = await startPageServer({ homeRoot: home, dshRunning: false, sendTurn: async () => ({ text: '好' }) })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const initialRes = await fetch(`${base}${ROUTES.config}`)
    assert.equal(initialRes.status, 200)
    const initial = await initialRes.json()
    assert.equal(initial.ok, true)
    assert.match(initial.configRevision, /^[a-f0-9]{64}$/i)
    assert.equal(typeof initial.config?.diary?.enabled, 'boolean')

    const putRes = await fetch(`${base}${ROUTES.config}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-config-revision': initial.configRevision,
      },
      body: JSON.stringify({ proactive: { enabled: false } }),
    })
    assert.equal(putRes.status, 200)
    const updated = await putRes.json()
    assert.equal(updated.ok, true)
    assert.equal(updated.config.proactive.enabled, false)
    assert.notEqual(updated.configRevision, initial.configRevision)

    const staleRes = await fetch(`${base}${ROUTES.config}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-config-revision': initial.configRevision,
      },
      body: JSON.stringify({ proactive: { enabled: true } }),
    })
    assert.equal(staleRes.status, 409)
    assert.equal((await staleRes.json()).error.code, 'STALE_TARGET')
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('hello GET 返回首次设置引导状态并支持保存草稿与提交', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-desktop-hello-'))
  const server = await startPageServer({ homeRoot: home, dshRunning: false, sendTurn: async () => ({ text: '好' }) })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const res = await fetch(`${base}${ROUTES.hello}`)
    assert.equal(res.status, 200)
    const payload = await res.json()
    assert.equal(payload.ok, true)
    assert.equal(payload.data.state.entryKind, 'new')
    assert.equal(payload.data.state.status, 'draft')
    assert.equal(typeof payload.data.presetPrompt, 'string')
    assert.equal(typeof payload.data.current.abs.timeScale, 'number')

    const draftRes = await fetch(`${base}${ROUTES.hello}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'save-draft',
        expectedRevision: payload.data.state.revision,
        step: 'review',
        patch: { name: '桌面小肥鱼', perceptionRequested: false },
      }),
    })
    assert.equal(draftRes.status, 200)
    const draftPayload = await draftRes.json()
    assert.equal(draftPayload.ok, true)
    assert.equal(draftPayload.data.draft.name, '桌面小肥鱼')

    const applyRes = await fetch(`${base}${ROUTES.hello}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'apply-base',
        operationId: 'desktop-hello-op-1',
        expectedRevision: draftPayload.data.revision,
        expectedSources: payload.data.expectedSources,
      }),
    })
    assert.equal(applyRes.status, 200)
    const applyPayload = await applyRes.json()
    assert.equal(applyPayload.ok, true)
    assert.equal(applyPayload.data.status, 'completed')
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('voice capabilities / settings / preview catalog / assets / bundle 路由可用', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-desktop-voice-'))
  const server = await startPageServer({ homeRoot: home, dshRunning: false, sendTurn: async () => ({ text: '好' }) })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const capsRes = await fetch(`${base}${ROUTES.voiceCapabilities}`)
    assert.equal(capsRes.status, 200)
    const caps = await capsRes.json()
    assert.equal(caps.ok, true)
    assert.equal(caps.contractVersion, 1)
    assert.equal(caps.assets.endpoint, ROUTES.voiceAssets)
    assert.equal(typeof caps.ownership.serviceGeneration, 'string')

    const settingsRes = await fetch(`${base}${ROUTES.voiceSettings}`)
    assert.equal(settingsRes.status, 200)
    const settings = await settingsRes.json()
    assert.equal(settings.ok, true)
    assert.equal(settings.data.tts.providerId, 'windows-system-speech')

    const putSettingsRes = await fetch(`${base}${ROUTES.voiceSettings}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tts: {
          providerId: 'aliyun-qwen-tts',
          modelId: 'qwen-audio-3.1-tts-flash',
          region: 'cn-beijing',
          workspaceId: 'ws_desktop_test',
          credentialRef: 'DASHSCOPE_API_KEY',
          voiceId: 'longanhuan_v3.1',
        },
      }),
    })
    assert.equal(putSettingsRes.status, 200)
    const putSettings = await putSettingsRes.json()
    assert.equal(putSettings.ok, true)
    assert.equal(putSettings.data.tts.providerId, 'aliyun-qwen-tts')
    assert.equal(putSettings.data.tts.workspaceId, 'ws_desktop_test')

    const catalogRes = await fetch(`${base}${ROUTES.voicePreview}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'catalog' }),
    })
    assert.equal(catalogRes.status, 200)
    const catalog = await catalogRes.json()
    assert.equal(catalog.ok, true)
    assert.equal(Array.isArray(catalog.data.voices), true)
    assert.equal(catalog.data.voices.length > 0, true)

    const manifestRes = await fetch(`${base}${ROUTES.voiceAssets}?key=manifest.json`)
    assert.equal(manifestRes.status, 200)
    const manifest = await manifestRes.json()
    assert.equal(manifest.version, 1)

    const bundleRes = await fetch(`${base}/desktop/voice-bundle.js`)
    assert.equal(bundleRes.status, 200)
    const bundleJs = await bundleRes.text()
    assert.equal(bundleJs.includes('ChonkyFishVoiceBundle'), true)
    assert.equal(bundleJs.includes('createVoiceComposerControl'), true)

    // 通话租约 + 来源登记 + 前台状态检查
    const ref = { runtimeId: `desktop:${caps.ownership.serviceGeneration}`, conversationId: DESKTOP.sessionId, bindingRevision: 'bind-1' }
    const acqRes = await fetch(`${base}${ROUTES.voiceCalls}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'acquire', callId: 'call-dt-1', ownerId: 'owner-dt-1', conversationRef: ref }),
    })
    assert.equal(acqRes.status, 200)
    const lease = (await acqRes.json()).data
    assert.equal(typeof lease.leaseGeneration, 'string')

    const srcRes = await fetch(`${base}${ROUTES.voiceSources}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'register',
        callId: 'call-dt-1',
        ownerId: 'owner-dt-1',
        serviceGeneration: lease.serviceGeneration,
        leaseGeneration: lease.leaseGeneration,
        conversationRef: ref,
        inputId: 'inp-1',
        submissionId: 'sub-1',
        text: '测试语音输入',
      }),
    })
    assert.equal(srcRes.status, 200)
    assert.equal((await srcRes.json()).data.registered, true)

    const fgRes = await fetch(`${base}${ROUTES.voiceForeground}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'inspect',
        callId: 'call-dt-1',
        ownerId: 'owner-dt-1',
        serviceGeneration: lease.serviceGeneration,
        leaseGeneration: lease.leaseGeneration,
        conversationRef: ref,
      }),
    })
    assert.equal(fgRes.status, 200)
    assert.equal((await fgRes.json()).data.available, false)

    const relRes = await fetch(`${base}${ROUTES.voiceCalls}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'release',
        callId: 'call-dt-1',
        ownerId: 'owner-dt-1',
        serviceGeneration: lease.serviceGeneration,
        leaseGeneration: lease.leaseGeneration,
        conversationRef: ref,
      }),
    })
    assert.equal(relRes.status, 200)
    assert.equal((await relRes.json()).data.released, true)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('只读模式下 config/hello/voice 仅可读且不安装 tasks', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-desktop-ro-'))
  const seed = await startPageServer({ homeRoot: home, dshRunning: false, sendTurn: async () => ({ text: '好' }) })
  await seed.close()
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(join(home, 'chonkyfish', `tasks.db${suffix}`), { force: true })
  }

  const ro = await startPageServer({ homeRoot: home, dshRunning: true, sendTurn: async () => ({ text: '好' }) })
  try {
    const base = `http://127.0.0.1:${ro.port}`
    assert.equal(ro.hostMode.readOnly, true)

    const cfgGet = await fetch(`${base}${ROUTES.config}`)
    assert.equal(cfgGet.status, 200)
    assert.equal((await cfgGet.json()).readOnly, true)
    const cfgPut = await fetch(`${base}${ROUTES.config}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proactive: { enabled: false } }),
    })
    assert.equal(cfgPut.status, 409)

    const helloGet = await fetch(`${base}${ROUTES.hello}`)
    assert.equal(helloGet.status, 200)
    assert.equal((await helloGet.json()).ok, true)
    const helloPost = await fetch(`${base}${ROUTES.hello}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'skip-dingtalk', expectedRevision: 0 }),
    })
    assert.equal(helloPost.status, 409)

    const voiceCaps = await fetch(`${base}${ROUTES.voiceCapabilities}`)
    assert.equal(voiceCaps.status, 200)
    assert.equal((await voiceCaps.json()).readOnly, true)
    const voiceSettingsPut = await fetch(`${base}${ROUTES.voiceSettings}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tts: { providerId: 'windows-system-speech' } }),
    })
    assert.equal(voiceSettingsPut.status, 409)

    assert.equal(ro.runtime.tools.has('fish_task_start'), false)
    assert.equal(existsSync(join(home, 'chonkyfish', 'tasks.db')), false)
  } finally {
    await ro.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('fish_task_start 用假模型在独立后台循环跑完并用 runtime.deliver 投回旁白', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-desktop-tasks-'))
  const mockApi = await startMockOpenAiServer()
  const server = await startPageServer({ homeRoot: home, dshRunning: false })
  try {
    const base = `http://127.0.0.1:${server.port}`
    server.runtime.tools.register({
      name: 'echo_bg',
      description: '后台回显测试工具',
      parameters: { type: 'object', properties: { word: { type: 'string' } } },
      execute: async args => ({ echoed: args.word }),
    })

    const saveModelRes = await fetch(`${base}${ROUTES.models}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        activeId: 'mock',
        providers: [{ id: 'mock', name: 'Mock', baseUrl: mockApi.baseUrl, model: 'mock-model', apiKey: 'sk-mock' }],
      }),
    })
    assert.equal(saveModelRes.status, 200)

    const turnRes = await fetch(`${base}${DESKTOP.routes.turn}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '帮我后台跑一下 echo_bg' }),
    })
    const turnBody = await turnRes.json()
    assert.equal(turnBody.ok, true)
    assert.equal(turnBody.text, '任务已启动，稍后告诉你结果')

    await Promise.race([
      mockApi.secondMainTurnDone,
      new Promise((_, reject) => setTimeout(() => reject(new Error('等待任务旁白超时')), 6000)),
    ])
    await waitFor(() => server.runtime.getMessages().some(m => m.role === 'fish' && m.text.includes('主会话收到啦')))

    const entries = server.runtime.getEntries()
    // 后台工具过程不得写入主会话日志
    assert.equal(entries.some(e => Array.isArray(e.tool_calls) && e.tool_calls.some(c => c.function?.name === 'echo_bg')), false)
    // 旁白通过 runtime.deliver 投进主会话
    const noticeEntry = entries.find(e => e.role === 'user' && e.source?.kind === 'chonkyfish-task-notice')
    assert.ok(noticeEntry, '主会话应收到 chonkyfish-task-notice 旁白')
    assert.equal(noticeEntry.visible, false)
    assert.equal(String(noticeEntry.content).includes('后台拿到：小鱼干'), true)

    // 后台循环传给模型的工具里不包含 fish_task_*
    const bgRequest = mockApi.requests.find(r => String(r.messages?.[0]?.content || '').includes('后台任务执行器'))
    assert.ok(bgRequest, '应发起了独立后台工具循环请求')
    const bgToolNames = (bgRequest.tools || []).map(t => t.function?.name)
    assert.equal(bgToolNames.includes('echo_bg'), true)
    assert.equal(bgToolNames.some(name => name?.startsWith('fish_task_')), false)

    // 任务存储已落盘并完成
    const listOut = JSON.parse(await server.runtime.tools.execute('fish_task_list', {}))
    assert.equal(listOut.ok, true)
    assert.equal(listOut.tasks.length, 1)
    assert.equal(listOut.tasks[0].status, 'completed')
    assert.equal(listOut.tasks[0].result.text, '后台拿到：小鱼干')
  } finally {
    await server.close()
    await mockApi.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('主会话忙碌时后台任务旁白排队并在 turn/end 后投递', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-desktop-tasks-busy-'))
  let releaseMainTurn
  const mainTurnGate = new Promise(resolve => { releaseMainTurn = resolve })
  let noticeDeliveredCount = 0
  const busyMockApi = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const messages = body.messages || []
      const systemText = String(messages[0]?.content || '')
      const isBackground = systemText.includes('后台任务执行器')
      const last = messages.at(-1)
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      if (isBackground) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '忙时完成的后台结果' }, finish_reason: 'stop' }] })}\n\n`)
      } else if (last?.role === 'user' && String(last.content || '').includes('受管理任务的真实状态更新')) {
        noticeDeliveredCount += 1
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '收到忙时补投的旁白' }, finish_reason: 'stop' }] })}\n\n`)
      } else if (last?.role === 'user') {
        const args = JSON.stringify({ toolName: 'busy_job', arguments: {} })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'busy_call_1', type: 'function', function: { name: 'fish_task_start', arguments: args } }] }, finish_reason: 'tool_calls' }] })}\n\n`)
      } else if (last?.role === 'tool') {
        // 故意拖住主会话回复，让后台任务先完成并触发 agent-busy 重试
        await mainTurnGate
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '主会话先忙完啦' }, finish_reason: 'stop' }] })}\n\n`)
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise(resolve => busyMockApi.listen(0, '127.0.0.1', resolve))
  const mockUrl = `http://127.0.0.1:${busyMockApi.address().port}`
  const server = await startPageServer({ homeRoot: home, dshRunning: false })
  try {
    const base = `http://127.0.0.1:${server.port}`
    await fetch(`${base}${ROUTES.models}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        activeId: 'mock',
        providers: [{ id: 'mock', name: 'Mock', baseUrl: mockUrl, model: 'mock-model', apiKey: 'sk-mock' }],
      }),
    })
    const pendingMain = server.runtime.send('启动一个会在我忙时完成的任务')
    // 等待后台任务状态变为 completed（此时主会话仍被 mainTurnGate 卡住）
    await waitFor(async () => {
      const listed = JSON.parse(await server.runtime.tools.execute('fish_task_list', {}))
      return listed.tasks?.[0]?.status === 'completed'
    })
    assert.equal(noticeDeliveredCount, 0, '主会话忙碌期间不应提前触发旁白轮次')
    releaseMainTurn()
    await pendingMain
    await waitFor(() => noticeDeliveredCount === 1 && server.runtime.getMessages().some(m => m.text.includes('收到忙时补投的旁白')))
  } finally {
    releaseMainTurn?.()
    await server.close()
    await new Promise(resolve => busyMockApi.close(resolve))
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
