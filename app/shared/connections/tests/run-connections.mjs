/**
 * 模型厂商的 stream 接入，和外部 MCP 的工具列表。
 *
 *   node app/shared/connections/tests/run-connections.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { streamChat } from '../../models/openai-stream.js'
import { listProviders, saveProviders } from '../../models/store.js'
import { listMcpTools } from '../../mcp/client.js'
import { listServers, readSession, saveGoogleClient, saveServers, saveSession } from '../../mcp/store.js'
import { createConnectionHandler } from '../http.js'
import { connectionPage } from '../pages.js'
import { GOOGLE_MCP, MODEL_SHORTCUTS } from '../presets.js'

const results = []
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => results.push({ name, ok: true }), error => results.push({ name, ok: false, error }))
}

function sse(parts) {
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    },
  })
  return { ok: true, body: stream, headers: { get: () => 'text/event-stream' }, text: async () => '' }
}

await test('快捷接入带上 OpenAI、DeepSeek 和谷歌 MCP', () => {
  assert.deepEqual(MODEL_SHORTCUTS.map(item => item.name), ['OpenAI', 'DeepSeek'])
  assert.equal(MODEL_SHORTCUTS[0].baseUrl, 'https://api.openai.com/v1')
  assert.equal(MODEL_SHORTCUTS[0].model, 'gpt-6.3-astra')
  assert.deepEqual(MODEL_SHORTCUTS[0].models, ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.4'])
  assert.equal(MODEL_SHORTCUTS[1].baseUrl, 'https://api.deepseek.com')
  assert.equal(MODEL_SHORTCUTS[1].model, 'deepseek-chat')
  assert.deepEqual(MODEL_SHORTCUTS[1].models, ['deepseek-chat', 'deepseek-reasoner'])
  assert.equal(GOOGLE_MCP.length, 10)
  assert.equal(GOOGLE_MCP.some(item => item.url === 'https://gmailmcp.googleapis.com/mcp/v1'), true)
  assert.equal(GOOGLE_MCP.some(item => item.url === 'https://mapstools.googleapis.com/mcp'), true)
  const models = connectionPage({ kind: 'models' })
  assert.equal(models.includes('快捷接入'), true)
  assert.equal(models.includes('data-model="deepseek"'), true)
  const mcp = connectionPage({ kind: 'mcp' })
  assert.equal(mcp.includes('data-auth="google-gmail"'), true)
  assert.equal(mcp.includes('data-disconnect="google-gmail"'), true)
  assert.equal(mcp.includes('>连接</button>'), true)
  assert.equal(mcp.includes('>断开</button>'), true)
  assert.equal(mcp.includes('data-toggle-mcp'), true)
  assert.equal(mcp.includes('gmailmcp.googleapis.com'), true)
})

await test('Google 登录使用离线授权和 PKCE', async () => {
  const { beginGoogleLogin } = await import('../../mcp/google-oauth.js')
  let opened = ''
  const login = await beginGoogleLogin({
    clientId: 'client',
    clientSecret: 'secret',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    openImpl(url) { opened = url },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://oauth2.googleapis.com/token')
      assert.equal(options.body.get('grant_type'), 'authorization_code')
      assert.equal(typeof options.body.get('code_verifier'), 'string')
      return { ok: true, json: async () => ({ refresh_token: 'refresh', access_token: 'access', expires_in: 3600 }) }
    },
  })
  const auth = new URL(opened)
  assert.equal(auth.origin + auth.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(auth.searchParams.get('access_type'), 'offline')
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  const callback = new URL(login.redirectUri)
  callback.searchParams.set('code', 'abc')
  callback.searchParams.set('state', auth.searchParams.get('state'))
  const done = await fetch(callback)
  assert.equal(done.status, 200)
  const token = await login.done
  assert.equal(token.refresh_token, 'refresh')
})

await test('OpenAI 兼容接口按 stream 拼出回复', async () => {
  let body
  const text = await streamChat({
    baseUrl: 'https://example.test/v1',
    apiKey: 'secret',
    model: 'demo',
    messages: [{ role: 'user', content: '你好' }],
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://example.test/v1/chat/completions')
      assert.equal(options.headers.authorization, 'Bearer secret')
      body = JSON.parse(options.body)
      return sse([
        'data: {"choices":[{"delta":{"content":"你"}}]}\n',
        'data: {"choices":[{"delta":{"content":"好"}}]}\n',
        'data: [DONE]\n',
      ])
    },
  })
  assert.equal(body.stream, true)
  assert.equal(body.model, 'demo')
  assert.equal(text, '你好')
})

await test('HTTP MCP 先初始化再列出工具', async () => {
  const methods = []
  const tools = await listMcpTools({ transport: 'http', url: 'https://mcp.test/mcp' }, {
    fetchImpl: async (url, options) => {
      const message = JSON.parse(options.body)
      methods.push(message.method)
      const result = message.method === 'tools/list'
        ? { tools: [{ name: 'lookup', description: '查一下' }] }
        : { protocolVersion: '2024-11-05' }
      return {
        ok: true,
        headers: { get: name => name === 'content-type' ? 'application/json' : name === 'mcp-session-id' ? 'sess-1' : '' },
        text: async () => JSON.stringify({ jsonrpc: '2.0', id: message.id, result }),
      }
    },
  })
  assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/list'])
  assert.equal(tools[0].name, 'lookup')
})

await test('stdio MCP 从本机进程读取工具', async () => {
  const tools = await listMcpTools({ transport: 'stdio', command: 'fake', args: [] }, {
    spawnImpl() {
      const stdout = new EventEmitter()
      const child = {
        stdout,
        stdin: {
          write(line) {
            const message = JSON.parse(line.trim())
            if (message.id == null) return
            const result = message.method === 'tools/list' ? { tools: [{ name: 'local', description: '' }] } : {}
            stdout.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n'))
          },
        },
        once() {},
        kill() {},
      }
      return child
    },
  })
  assert.equal(tools[0].name, 'local')
})

await test('保存后的厂商可以用假接口试一句，并支持拉取模型与切换默认模型', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chonkyfish-conn-'))
  const server = createServer(createConnectionHandler({
    modelsFile: join(dir, 'models.json'),
    mcpFile: join(dir, 'mcp.json'),
    fetchImpl: async url => {
      if (String(url).endsWith('/models')) {
        return { ok: true, json: async () => ({ data: [{ id: 'deepseek-reasoner' }, { id: 'deepseek-chat' }] }) }
      }
      return sse(['data: {"choices":[{"delta":{"content":"好"}}]}\n', 'data: [DONE]\n'])
    },
  }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const saved = saveProviders(join(dir, 'models.json'), [{ name: '演示', baseUrl: 'https://example.test/v1', model: 'demo', apiKey: 'k' }])
    assert.equal(listProviders(join(dir, 'models.json'))[0].name, '演示')
    const probe = await (await fetch(base + '/chonkyfish/models/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: saved[0].id }),
    })).json()
    assert.deepEqual(probe, { ok: true, text: '好', model: 'demo' })

    const catalog = await (await fetch(base + '/chonkyfish/models/catalog', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: saved[0].id }),
    })).json()
    assert.deepEqual(catalog, { ok: true, models: ['deepseek-chat', 'deepseek-reasoner'] })

    const updated = await (await fetch(base + '/chonkyfish/models', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providers: [{ id: saved[0].id, name: '演示', baseUrl: 'https://example.test/v1', model: 'deepseek-reasoner' }],
        activeId: saved[0].id,
      }),
    })).json()
    assert.equal(updated.ok, true)
    assert.equal(updated.activeId, saved[0].id)
    assert.equal(updated.providers[0].model, 'deepseek-reasoner')
    assert.equal(updated.providers[0].hasApiKey, true)
    assert.equal(typeof updated.providers[0].apiKeyMask, 'string')
    assert.equal(listProviders(join(dir, 'models.json'))[0].apiKey, 'k')

    const replaced = await (await fetch(base + '/chonkyfish/models', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providers: [{ id: saved[0].id, name: '演示', baseUrl: 'https://example.test/v1', model: 'deepseek-chat', apiKey: 'sk-1234567890abcd' }],
        activeId: saved[0].id,
      }),
    })).json()
    assert.equal(replaced.ok, true)
    assert.equal(replaced.providers[0].apiKeyMask, 'sk-1…abcd')
    assert.equal(replaced.providers[0].apiKey, undefined)
    assert.equal(listProviders(join(dir, 'models.json'))[0].apiKey, 'sk-1234567890abcd')

    const page = await (await fetch(base + '/chonkyfish/models/page')).text()
    assert.equal(page.includes('OpenAI 兼容'), true)
    assert.equal(page.includes('拉取模型'), true)
    assert.equal(page.includes('当前对话模型'), true)
    assert.equal(page.includes('data-toggle-key'), true)
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('MCP 支持断开 Google 授权（撤回令牌+清会话+移出服务）与自定义 MCP 断开/重连', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chonkyfish-mcp-disc-'))
  const mcpFile = join(dir, 'mcp.json')
  const revokedTokens = []
  const server = createServer(createConnectionHandler({
    modelsFile: join(dir, 'models.json'),
    mcpFile,
    fetchImpl: async (url, options) => {
      if (String(url) === 'https://oauth2.googleapis.com/revoke') {
        revokedTokens.push(options.body.get('token'))
        return { ok: true, text: async () => '' }
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
  }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    saveGoogleClient(mcpFile, { clientId: 'cid', clientSecret: 'csec' })
    saveSession(mcpFile, 'google-gmail', { refreshToken: 'ref-gmail', accessToken: 'acc-gmail', expiresAt: Date.now() + 3600_000 })
    saveServers(mcpFile, [
      { id: 'google-gmail', name: 'Gmail', transport: 'http', url: 'https://gmailmcp.googleapis.com/mcp/v1' },
      { id: 'custom-1', name: '自定义服务', transport: 'http', url: 'https://mcp.example.test/mcp' },
    ])

    const disc = await (await fetch(base + '/chonkyfish/mcp/google/auth', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'google-gmail' }),
    })).json()
    assert.deepEqual(disc, { ok: true, id: 'google-gmail', revoked: true })
    assert.deepEqual(revokedTokens, ['ref-gmail'])
    assert.equal(readSession(mcpFile, 'google-gmail'), null)
    assert.deepEqual(listServers(mcpFile).map(s => s.id), ['custom-1'])

    const afterState = await (await fetch(base + '/chonkyfish/mcp')).json()
    assert.deepEqual(afterState.google.signedIn, [])

    const paused = await (await fetch(base + '/chonkyfish/mcp', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        servers: [{ id: 'custom-1', name: '自定义服务', transport: 'http', url: 'https://mcp.example.test/mcp', enabled: false }],
      }),
    })).json()
    assert.equal(paused.ok, true)
    assert.equal(paused.servers[0].enabled, false)

    const toolsRes = await fetch(base + '/chonkyfish/mcp/tools', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'custom-1' }),
    })
    assert.equal(toolsRes.status, 400)
    const toolsBody = await toolsRes.json()
    assert.match(toolsBody.error, /已断开/)
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const item of results) {
  if (!item.ok) {
    console.error('FAIL', item.name)
    console.error(item.error)
    process.exitCode = 1
  } else console.log('ok', item.name)
}
if (results.some(item => !item.ok)) process.exit(1)
console.log(`${results.length} passed`)
