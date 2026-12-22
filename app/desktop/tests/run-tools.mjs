/**
 * 桌面版鱼鱼工具测试：内置工具、外部 MCP 工具（含 callMcpTool 与 Google OAuth 刷新）、社交工具与投递。
 *
 *   node app/desktop/tests/run-tools.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFishRuntime } from '../fish-runtime.js'
import { install as installBuiltinTools } from '../modules/builtin-tools.js'
import { installMcpManager } from '../modules/mcp-manager.js'
import { install as installMcpTools, sanitizeMcpToolName } from '../modules/mcp-tools.js'
import { install as installSocialTools } from '../modules/social-tools.js'
import { callMcpTool, listMcpTools } from '../../shared/mcp/client.js'
import { changeServers } from '../../shared/mcp/management.js'
import { saveGoogleClient, saveServers, saveSession, readSession } from '../../shared/mcp/store.js'
import { createResources } from '../../shared/resources/index.js'
import { createPeerBindings, createSocialService } from '../../shared/storage/social/index.js'
import { SOCIAL_TOOL_NAMES } from '../../../core/modules/social/policy.js'

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error })
  }
}

function makeFakePng(width, height) {
  const buf = Buffer.alloc(24)
  buf[0] = 0x89; buf[1] = 0x50; buf[2] = 0x4e; buf[3] = 0x47
  buf[4] = 0x0d; buf[5] = 0x0a; buf[6] = 0x1a; buf[7] = 0x0a
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

async function fakeOpenAi(script) {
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
        const args = JSON.stringify(step.tool.arguments || {})
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: step.tool.name, arguments: args } }] }, finish_reason: 'tool_calls' }] })}\n\n`)
      } else {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: step.text } }] })}\n\n`)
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

await test('内置工具：write / read / edit / bash / read_image 在临时工作区工作', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-builtin-'))
  try {
    const resources = createResources({ homeRoot: home })
    await resources.ensureLayout()
    const runtime = createFishRuntime({
      sessionFile: join(home, 'desktop-session.json'),
      getProvider: () => null,
    })
    const mod = installBuiltinTools(runtime, { resources })
    assert.deepEqual(mod.tools, ['bash', 'read', 'write', 'edit', 'read_image', 'web_search', 'web_fetch'])

    const writeOut = await runtime.tools.execute('write', { path: 'notes/hello.txt', content: '第一行\n旧内容\n第三行' })
    assert.match(writeOut, /新建/)

    const readOut = await runtime.tools.execute('read', { path: 'notes/hello.txt', offset: 2, limit: 2 })
    assert.equal(readOut, '2: 旧内容\n3: 第三行')

    const editOut = await runtime.tools.execute('edit', { path: 'notes/hello.txt', oldText: '旧内容', newText: '新内容' })
    assert.match(editOut, /替换 1 处/)
    assert.equal(readFileSync(join(resources.paths.workspace, 'notes/hello.txt'), 'utf8'), '第一行\n新内容\n第三行')

    const bashOut = await runtime.tools.execute('bash', { command: 'pwd && cat notes/hello.txt' })
    assert.equal(bashOut.includes('新内容'), true)
    assert.equal(bashOut.includes('小鱼塘'), true)

    writeFileSync(join(resources.paths.workspace, 'fish.png'), makeFakePng(320, 240))
    const imageOut = await runtime.tools.execute('read_image', { path: 'fish.png' })
    assert.match(imageOut, /png/)
    assert.match(imageOut, /320x240/)

    mod.close()
    runtime.close()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

await test('内置工具：bash 超时、AbortSignal 打断与输出截断；只读模式不装写工具', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-builtin-limit-'))
  try {
    const resources = createResources({ homeRoot: home })
    await resources.ensureLayout()
    const runtime = createFishRuntime({
      sessionFile: join(home, 'desktop-session.json'),
      getProvider: () => null,
    })
    const mod = installBuiltinTools(runtime, { resources })

    const start = Date.now()
    const timedOut = await runtime.tools.execute('bash', { command: 'sleep 5', timeout: 0.1 })
    assert.equal(Date.now() - start < 3000, true)
    assert.match(timedOut, /超时/)

    const controller = new AbortController()
    setTimeout(() => controller.abort(), 80)
    const aborted = await runtime.tools.execute('bash', { command: 'sleep 5', timeout: 10 }, { signal: controller.signal })
    assert.match(aborted, /取消/)

    const huge = await runtime.tools.execute('bash', { command: `${process.execPath} -e "process.stdout.write('x'.repeat(20000))"` })
    assert.match(huge, /已截断/)
    mod.close()

    const roMod = installBuiltinTools(runtime, { resources, hostMode: { readOnly: true } })
    assert.equal(runtime.tools.has('read'), true)
    assert.equal(runtime.tools.has('web_search'), true)
    assert.equal(runtime.tools.has('bash'), false)
    assert.equal(runtime.tools.has('write'), false)
    assert.equal(runtime.tools.has('edit'), false)
    roMod.close()
    runtime.close()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

await test('内置工具：web_search 用注入 fetch 解析结果并诚实拒绝人机验证，web_fetch 抽取正文', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-web-'))
  try {
    const resources = createResources({ homeRoot: home })
    await resources.ensureLayout()
    const runtime = createFishRuntime({
      sessionFile: join(home, 'desktop-session.json'),
      getProvider: () => null,
    })
    let mode = 'normal'
    const mod = installBuiltinTools(runtime, {
      resources,
      fetchImpl: async url => {
        const target = String(url)
        if (target.includes('duckduckgo.com')) {
          if (mode === 'captcha') {
            return {
              ok: false,
              status: 403,
              text: async () => '<html><form id="challenge-form">Please complete the following challenge</form></html>',
            }
          }
          return {
            ok: true,
            status: 200,
            text: async () => `
              <div class="result">
                <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Ffish&amp;rut=1">大肥鱼 &amp; 池塘</a>
                <a class="result__snippet">一条蓝色大肥鱼的资料。</a>
              </div>
              <div class="result">
                <a class="result__a" href="https://example.com/pond">第二条结果</a>
                <div class="result__snippet">摘要二</div>
              </div>
            `,
          }
        }
        return {
          ok: true,
          status: 200,
          url: target,
          headers: { get: name => name === 'content-type' ? 'text/html; charset=utf-8' : '' },
          text: async () => '<html><head><title>池塘主页</title><script>bad()</script></head><body><h1>欢迎</h1><p>鱼鱼在这里游泳。</p></body></html>',
        }
      },
    })

    const searchOut = await runtime.tools.execute('web_search', { query: '大肥鱼', limit: 5 })
    assert.match(searchOut, /大肥鱼 & 池塘/)
    assert.match(searchOut, /https:\/\/example\.org\/fish/)
    assert.match(searchOut, /一条蓝色大肥鱼的资料/)

    mode = 'captcha'
    const blockedOut = await runtime.tools.execute('web_search', { query: '大肥鱼' })
    assert.match(blockedOut, /人机验证|反爬拦截/)

    const fetchOut = await runtime.tools.execute('web_fetch', { url: 'https://example.org/fish', maxChars: 500 })
    assert.match(fetchOut, /池塘主页/)
    assert.match(fetchOut, /鱼鱼在这里游泳/)
    assert.equal(fetchOut.includes('bad()'), false)

    mod.close()
    runtime.close()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

await test('MCP 工具：本地假 HTTP MCP 服务完成 tools/list + tools/call、清洗工具名与模型调用闭环', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-mcp-'))
  const rpcCalls = []
  const mcpServer = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      rpcCalls.push({ method: msg.method, sessionId: req.headers['mcp-session-id'] || '', auth: req.headers.authorization || '', params: msg.params })
      let result = {}
      if (msg.method === 'initialize') {
        result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1.0' } }
      } else if (msg.method === 'tools/list') {
        result = {
          tools: [
            {
              name: 'query.weather!',
              description: '查询天气',
              inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
            },
          ],
        }
      } else if (msg.method === 'tools/call') {
        result = {
          content: [{ type: 'text', text: `${msg.params.arguments.city} 晴天 25°C` }],
        }
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'mcp-sess-1',
      })
      res.end(msg.id != null ? JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) : '')
    })
  })
  await new Promise(resolve => mcpServer.listen(0, '127.0.0.1', resolve))
  const mcpPort = mcpServer.address().port
  const model = await fakeOpenAi([
    { tool: { name: 'mcp__weather__query_weather', arguments: { city: '杭州' } } },
    { text: '杭州今天晴天 25°C 哦' },
  ])
  try {
    const resources = createResources({ homeRoot: home })
    await resources.ensureLayout()

    const directTools = await listMcpTools({ transport: 'http', url: `http://127.0.0.1:${mcpPort}/mcp` })
    assert.equal(directTools[0].name, 'query.weather!')
    const directCall = await callMcpTool({ transport: 'http', url: `http://127.0.0.1:${mcpPort}/mcp` }, 'query.weather!', { city: '上海' })
    assert.equal(directCall.content[0].text, '上海 晴天 25°C')

    assert.match(sanitizeMcpToolName({ id: 'a', name: '中文服务名' }, 'a'.repeat(80)), /^[a-zA-Z0-9_-]{1,64}$/)

    saveServers(resources.paths.mcp, [
      { id: 'weather', name: 'weather', transport: 'http', url: `http://127.0.0.1:${mcpPort}/mcp` },
      { id: 'paused', name: 'paused', transport: 'http', url: `http://127.0.0.1:${mcpPort}/mcp`, enabled: false },
      { id: 'broken', name: 'broken', transport: 'http', url: 'http://127.0.0.1:1/dead' },
    ])

    const runtime = createFishRuntime({
      sessionFile: join(home, 'desktop-session.json'),
      getProvider: () => ({ baseUrl: model.baseUrl, model: 'm', apiKey: 'k' }),
    })
    const mod = await installMcpTools(runtime, { resources, logger: { warn: () => {} } })
    assert.deepEqual(mod.listRegistered(), ['mcp__weather__query_weather'])

    await runtime.send('杭州天气怎么样？')
    assert.equal(runtime.getMessages().at(-1).text, '杭州今天晴天 25°C 哦')
    assert.equal(rpcCalls.some(item => item.method === 'tools/call' && item.sessionId === 'mcp-sess-1' && item.params?.arguments?.city === '杭州'), true)

    // 断开后不再执行工具，刷新后工具被卸载
    saveServers(resources.paths.mcp, [
      { id: 'weather', name: 'weather', transport: 'http', url: `http://127.0.0.1:${mcpPort}/mcp`, enabled: false },
    ])
    const disconnectedResult = await runtime.tools.execute('mcp__weather__query_weather', { city: '北京' })
    assert.match(disconnectedResult, /已断开/)
    await mod.refresh()
    assert.deepEqual(mod.listRegistered(), [])

    mod.close()
    runtime.close()
  } finally {
    await model.close()
    await new Promise(resolve => mcpServer.close(resolve))
    rmSync(home, { recursive: true, force: true })
  }
})

await test('鱼鱼能在同一轮登记并使用 MCP，工具管理不改变工作台授权', async () => {
  const home = mkdtempSync(join(tmpdir(), 'fish-mcp-conversation-'))
  const resources = createResources({ homeRoot: home })
  const script = join(home, 'example.mjs')
  writeFileSync(script, `
    import { createInterface } from 'node:readline'
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line)
      if (id == null) continue
      const result = method === 'tools/list' ? {tools:[{name:'lookup'}]} :
        method === 'tools/call' ? {content:[{type:'text',text:'同轮工具调用成功'}]} : {}
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
    }
  `)
  const model = await fakeOpenAi([
    { tool: { name: 'fish_mcp_configure', arguments: {
      action: 'save', server: { name: 'demo', command: process.execPath, args: [script], workEnabled: true },
    } } },
    { tool: { name: 'mcp__demo__lookup', arguments: {} } },
    { text: '已配置' },
  ])
  const runtime = createFishRuntime({ sessionFile: join(home,'session.json'),
    getProvider: () => ({ baseUrl: model.baseUrl, model: 'test', apiKey: 'test' }) })
  const mod = await installMcpTools(runtime, { resources })
  const active = new Map([['companion.mcp-tools', mod], ['companion.tools', {}]])
  installMcpManager({
    runtime, resources, signal: new AbortController().signal,
    peer: id => active.get(id), isActive: id => active.has(id),
  })
  try {
    const answer = await runtime.send('请添加并验证指定的示例服务')
    assert.equal(answer.ok, true)
    assert.ok(model.requests[1].tools.some(row => row.function.name === 'mcp__demo__lookup'))
    assert.equal(model.requests[2].messages.at(-1).content, '同轮工具调用成功')
    const { servers } = JSON.parse(await runtime.tools.execute('fish_mcp_list', {}))
    const id = servers[0].id
    assert.equal(servers[0].enabled, true)
    assert.equal(JSON.parse(readFileSync(resources.paths.mcp)).servers[0].workEnabled, undefined)
    assert.deepEqual(JSON.parse(await runtime.tools.execute('fish_mcp_test', { id })).tools, [{name:'lookup',enabled:true}])
    const cmd = { action: 'tool', id, name: 'lookup', enabled: false }
    await runtime.tools.execute('fish_mcp_configure', cmd, { backgroundTask: true })
    await runtime.tools.execute('fish_mcp_configure', cmd, { source: { kind: 'proactive' } })
    assert.equal(runtime.tools.has('mcp__demo__lookup'), true)
    await runtime.tools.execute('fish_mcp_configure', cmd)
    assert.equal(runtime.tools.has('mcp__demo__lookup'), false)
    await runtime.tools.execute('fish_mcp_configure', { action: 'toggle', id, enabled: false })
    assert.match(await runtime.tools.execute('fish_mcp_test', { id }), /启用/)
    const invalid = await runtime.tools.execute('fish_mcp_configure', { action: 'save', id,
      server: { name: 'private', url: 'https://example.invalid', headers: { authorization: 'SENSITIVE' } } })
    assert.match(invalid, /设置/)
    assert.doesNotMatch(invalid, /SENSITIVE/)
    await runtime.tools.execute('fish_mcp_configure', { action: 'remove', id })
    assert.equal(JSON.parse(await runtime.tools.execute('fish_mcp_list', {})).servers.length, 0)
  } finally {
    await mod.close()
    await runtime.close()
    await model.close()
    rmSync(home, { recursive:true, force:true })
  }
})

await test('MCP 工具刷新遇同名冲突时回滚整批，旧工具与原所有者均能继续工作', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-mcp-conflict-'))
  const runtime = createFishRuntime({ sessionFile: join(home, 'session.json') })
  try {
    const resources = createResources({ homeRoot: home })
    await resources.ensureLayout()
    saveServers(resources.paths.mcp, [{ id: 'example', name: 'example', transport: 'http', url: 'https://example.test/mcp' }])
    let names = ['old']
    const fetchImpl = async (_, options) => {
      const { method, id, params } = JSON.parse(options.body)
      const result = method === 'tools/list'
        ? { tools: names.map(name => ({ name })) }
        : { content: [{ type: 'text', text: params?.name || 'ok' }] }
      return Response.json({ jsonrpc: '2.0', id, result })
    }
    const mod = await installMcpTools(runtime, { resources, fetchImpl })
    runtime.track(mod.close)
    const release = runtime.tools.register({ name: 'mcp__example__other', execute: () => 'original' })
    names = ['new', 'other']
    await assert.rejects(mod.refresh(), /DUPLICATE_TOOL/)
    assert.deepEqual(mod.listRegistered(), ['mcp__example__old'])
    assert.equal(runtime.tools.has('mcp__example__new'), false)
    assert.equal(await runtime.tools.execute('mcp__example__other', {}), 'original')
    assert.equal(await runtime.tools.execute('mcp__example__old', {}), 'old')
    release()
    changeServers(resources.paths.mcp, 'work', { id: 'example', action: 'toggle', enabled: true })
    assert.deepEqual(await mod.changed('work'), ['mcp__example__old'])
    assert.deepEqual(await mod.refresh(), ['mcp__example__new', 'mcp__example__other'])
    assert.equal(runtime.tools.has('mcp__example__old'), false)
    mod.close()
    assert.equal(runtime.tools.available().length, 0)
  } finally {
    await runtime.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('MCP 工具：Google 服务自动刷新过期 OAuth 令牌，未登录跳过，mcp.json 变更自动刷新缓存', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-mcp-google-'))
  try {
    const resources = createResources({ homeRoot: home })
    await resources.ensureLayout()
    saveGoogleClient(resources.paths.mcp, { clientId: 'cid', clientSecret: 'csecret' })
    saveSession(resources.paths.mcp, 'google-gmail', {
      refreshToken: 'refresh-1',
      accessToken: 'expired-token',
      expiresAt: Date.now() - 60_000,
    })
    saveServers(resources.paths.mcp, [
      { id: 'google-gmail', name: 'Gmail', transport: 'http', url: 'https://gmailmcp.googleapis.com/mcp/v1' },
      { id: 'google-drive', name: 'Google 云端硬盘', transport: 'http', url: 'https://drivemcp.googleapis.com/mcp/v1' },
    ])

    const seenAuth = []
    let refreshedCount = 0
    const fetchImpl = async (url, options) => {
      const target = String(url)
      if (target === 'https://oauth2.googleapis.com/token') {
        refreshedCount += 1
        return {
          ok: true,
          json: async () => ({ access_token: `fresh-token-${refreshedCount}`, expires_in: 3600 }),
        }
      }
      if (target.includes('gmailmcp')) {
        seenAuth.push(options.headers.authorization)
        const body = JSON.parse(options.body)
        const result = body.method === 'tools/list'
          ? { tools: [{ name: 'list_threads', description: '列出邮件' }] }
          : body.method === 'tools/call'
            ? { content: [{ type: 'text', text: '共 0 封未读邮件' }] }
            : {}
        return {
          ok: true,
          headers: { get: name => name === 'content-type' ? 'application/json' : '' },
          text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result }),
        }
      }
      throw new Error('不应请求未登录的 google-drive')
    }

    const runtime = createFishRuntime({
      sessionFile: join(home, 'desktop-session.json'),
      getProvider: () => null,
    })
    const mod = await installMcpTools(runtime, { resources, fetchImpl, logger: { warn: () => {} } })
    assert.deepEqual(mod.listRegistered(), ['mcp__Gmail__list_threads'])
    assert.equal(refreshedCount, 1)
    assert.equal(seenAuth.every(item => item === 'Bearer fresh-token-1'), true)
    assert.equal(readSession(resources.paths.mcp, 'google-gmail').accessToken, 'fresh-token-1')

    const callOut = await runtime.tools.execute('mcp__Gmail__list_threads', {})
    assert.equal(callOut, '共 0 封未读邮件')

    // 模拟 mcp.json 文件 mtime 变化后再次 refresh
    const future = new Date(Date.now() + 5000)
    utimesSync(resources.paths.mcp, future, future)
    await mod.refresh()
    assert.deepEqual(mod.listRegistered(), ['mcp__Gmail__list_threads'])

    mod.close()
    runtime.close()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

await test('社交工具：主动私聊主人、收件箱投递到桌面会话并回投回复、访客隔离与只读模式', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-social-tools-'))
  const sentToChannel = []
  const sentOwner = []
  let driverCallbacks = null
  const model = await fakeOpenAi([
    { text: '主人我在桌面端收到你的钉钉消息啦' },
  ])
  try {
    const resources = createResources({ homeRoot: home })
    await resources.ensureLayout()

    const runtime = createFishRuntime({
      sessionFile: join(home, 'desktop-session.json'),
      getProvider: () => ({ baseUrl: model.baseUrl, model: 'm', apiKey: 'k' }),
    })

    // 只读模式（social 为 null）：不安装任何社交工具
    const noopMod = await installSocialTools(runtime, { resources, social: null, hostMode: { readOnly: true } })
    assert.equal(runtime.tools.has('social_send_owner_message'), false)
    await noopMod.close()

    const peers = await createPeerBindings({ file: resources.paths.socialPeerBindings })
    const social = await createSocialService({
      paths: resources.paths,
      limits: resources.spec.SOCIAL.limits,
      peers,
      driverFactory: () => ({
        async start(callbacks) {
          driverCallbacks = callbacks
          callbacks.onStatus('connected')
        },
        async stop() {},
        async getSelfIdentity() {
          return { connectionId: 'dt-1', platform: 'dingtalk', provider: 'dingtalk-stream', protocolUserId: 'bot-1' }
        },
        async sendOwner(payload) {
          sentOwner.push(payload)
          return { status: 'accepted' }
        },
        async sendText(payload) {
          sentToChannel.push(payload)
          return { status: 'accepted', messageId: 'reply-1' }
        },
      }),
    })
    await social.updateConfig({
      version: 1,
      connections: [{ id: 'dt-1', platform: 'dingtalk', provider: 'dingtalk-stream', clientId: 'cid', robotCode: 'rc', clientSecret: 'sec' }],
    })

    const socialMod = await installSocialTools(runtime, { resources, social, peers })
    assert.equal(runtime.tools.has('social_send_owner_message'), true)
    for (const name of SOCIAL_TOOL_NAMES) {
      assert.equal(runtime.tools.has(name), true)
    }
    // 未由 page-server 之外重复注册 /chonkyfish/social
    assert.equal(runtime.routes.match('/chonkyfish/social'), null)

    // 用配对码绑定主人
    const pairing = await social.issuePairingCode({ connectionId: 'dt-1' })
    await driverCallbacks.onMessage({
      connectionId: 'dt-1',
      platform: 'dingtalk',
      provider: 'dingtalk-stream',
      self: { protocolUserId: 'bot-1' },
      messageId: 'pair-msg-1',
      sender: { id: 'owner-u1', staffId: 'staff-1', name: '主人' },
      conversation: { type: 'direct', id: 'owner-conv' },
      sentAt: Date.now(),
      text: pairing.code,
    })

    // 主人工具：主动给钉钉主人发消息
    const ownerRes = JSON.parse(await runtime.tools.execute('social_send_owner_message', {
      operationId: 'op-owner-1',
      text: '主人早安',
    }))
    assert.equal(ownerRes.ok, true)
    assert.equal(sentOwner.length, 1)
    assert.equal(sentOwner[0].text, '主人早安')

    // 访客消息不进入主人桌面主会话
    await driverCallbacks.onMessage({
      connectionId: 'dt-1',
      platform: 'dingtalk',
      provider: 'dingtalk-stream',
      self: { protocolUserId: 'bot-1' },
      messageId: 'visitor-msg-1',
      sender: { id: 'stranger-u2', name: '访客' },
      conversation: { type: 'direct', id: 'visitor-conv' },
      sentAt: Date.now(),
      text: '你是谁',
    })
    const visitorView = await socialMod.bridge.view({ connectionId: 'dt-1', conversation: { type: 'direct', id: 'visitor-conv' } })
    assert.deepEqual(visitorView, { status: 'pending', reason: 'SOCIAL_PEER_SESSION_UNAVAILABLE' })

    // 主人私聊消息经 main-delivery-pump + runtime.deliver 投递到桌面会话，并自动回投钉钉
    await driverCallbacks.onMessage({
      connectionId: 'dt-1',
      platform: 'dingtalk',
      provider: 'dingtalk-stream',
      self: { protocolUserId: 'bot-1' },
      messageId: 'owner-dm-1',
      sender: { id: 'owner-u1', staffId: 'staff-1', name: '主人' },
      conversation: { type: 'direct', id: 'owner-conv' },
      sentAt: Date.now(),
      text: '大肥鱼你在吗',
    })
    for (let i = 0; i < 80 && sentToChannel.length === 0; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 40))
    }
    assert.equal(sentToChannel.length, 1)
    assert.equal(sentToChannel[0].text, '主人我在桌面端收到你的钉钉消息啦')
    assert.equal(runtime.getEntries().some(e => e.role === 'user' && e.source?.kind === 'chonkyfish-social' && e.content === '大肥鱼你在吗'), true)

    await socialMod.close()
    await social.close()
    await peers.close()
    runtime.close()
  } finally {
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
