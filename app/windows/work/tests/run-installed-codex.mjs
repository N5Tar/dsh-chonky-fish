// Opt-in Windows package smoke. Real signed CLI, isolated profile, fake local
// Responses API. No account, user project, API key or remote inference needed.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

if (process.platform !== 'win32' || !process.argv[2]) throw new Error('Pass the published Windows application directory')
const bundle = resolve(process.argv[2])
const resources = join(bundle, 'resources')
const use = path => import(pathToFileURL(join(resources, path)))
const { DESKTOP } = await use('core/contracts/spec.js')
const { createResources } = await use('app/shared/resources/index.js')
const { saveServers } = await use('app/shared/mcp/store.js')
const { windowsPlugins } = await use('app/windows/host/plugins.js')
const { createPluginHost, createPluginGrantReader } = await use('app/desktop/plugin-host.js')
const { windowsWorkPlugins } = await use('app/windows/work/session.js')
const { encodeDraft } = await use('app/desktop/work/algorithms/composer.js')
const { requireWindowsPrivateDirectory } = await use('app/shared/platform/windows-work-security.js')
const temp = mkdtempSync(join(tmpdir(), 'cf-work-smoke-'))
const text = '这是一条本地模拟回复。'
const prompt = '本地工作台测试 ' + randomUUID()
let invoked = false, received = false, writeRequested = false
let matched = false, quoted = false, replies = 0
let rejectModel = false, lastModel, browserContext, resumedTool
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const piece of req) chunks.push(piece)
  const body = Buffer.concat(chunks).toString()
  const request = JSON.parse(body)
  lastModel = request.model
  if (rejectModel) {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error',
      code: 'model_not_found', subreason: 'model_not_in_accessible_catalog', message: 'private-test-message' } }))
    return
  }
  // A separate, tool-free title generation request must never consume a turn fixture.
  if (request.text?.format?.type === 'json_schema') {
    res.writeHead(400).end()
    return
  }
  if (!invoked && body.includes(prompt)) {
    matched = true
    browserContext = JSON.stringify(request.input).includes('use ' + DESKTOP.files.workBrowser)
  }
  if (body.includes('恢复原会话')) resumedTool ??= !!request.tools?.some(t => t.name === DESKTOP.files.workBrowser)
  if (body.includes('shared notes') && body.includes('CHONKYFISH_ISSUE') &&
      !body.includes(text) && !body.includes(prompt)) quoted = true
  if (body.includes('verified-browser-target')) received = true
  if ((!invoked && matched) || (received && !writeRequested)) {
    const tools = request.tools
    const shell = tools.some(t => t.name === 'exec_command') ? 'exec_command' : 'shell_command'
    const name = invoked ? shell : DESKTOP.files.workBrowser
    if (!tools.some(t => t.name === name)) return res.writeHead(400).end('Missing tool ' + name)
    const call = invoked ? 'write' : 'browser'
    const args = invoked ? { [shell === 'exec_command' ? 'cmd' : 'command']:
      "Set-Content -LiteralPath './write-check.txt' -Value 'verified-write' -Encoding ascii" }
      : { operation: 'status' }
    writeRequested = invoked
    invoked = true
    const item = { type: 'function_call', name, call_id: 'call_' + call, id: 'fc_' + call,
      arguments: JSON.stringify(args), status: 'completed' }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [
      { type: 'response.created', response: { id: 'resp_' + call } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '', status: 'in_progress' } },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_' + call, status: 'completed', output: [item] } },
    ]) res.write('data: ' + JSON.stringify(event) + '\n\n')
    return res.end()
  }
  replies++
  const id = 'resp_test_' + replies
  const message = { id: 'msg_test_' + replies, type: 'message', role: 'assistant',
    status: 'completed', content: [{ type: 'output_text', text }] }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  for (const item of [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [], status: 'in_progress' } },
    { type: 'response.output_text.delta', item_id: message.id, output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response: { id, status: 'completed', output: [message] } },
  ]) res.write('data: ' + JSON.stringify(item) + '\n\n')
  res.end()
})
let child, parent, exited
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const data = requireWindowsPrivateDirectory(join(temp, '应用 数据'), { create: true })
  const directory = join(data, DESKTOP.dataDir)
  const path = join(temp, '临时 项目')
  const profile = join(temp, 'isolated-codex')
  for (const name of [directory, path, profile]) mkdirSync(name)
  // Start a real, offline MCP server from the CLI's own configuration.
  // The initialized notification proves the server was active, not just listed.
  const fixture = join(temp, 'fixture.mjs')
  const marker = join(temp, 'initialized.txt')
  writeFileSync(fixture, `
    import { createInterface } from 'node:readline'
    import { writeFileSync } from 'node:fs'
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line)
      if (method === 'notifications/initialized') writeFileSync(process.argv[2], 'ready')
      if (id == null) continue
      const result = method === 'initialize'
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } }
        : method === 'tools/list' ? { tools: [{ name: 'ping', description: 'Offline ping', inputSchema: { type: 'object', properties: {} } }] }
        : { content: [{ type: 'text', text: 'pong' }] }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    }
  `)
  writeFileSync(join(profile, DESKTOP.mcp.native.codex.file), [
    'model = "gpt-5"', 'model_provider = "loopback"', 'check_for_update_on_startup = false',
    '[mcp_servers.fixture]', 'command = ' + JSON.stringify(join(bundle, 'node.exe')),
    'args = ' + JSON.stringify([fixture, marker]), 'required = true',
    '[model_providers.loopback]', 'name = "Local test"',
    'base_url = "http://127.0.0.1:' + server.address().port + '/v1"', 'wire_api = "responses"',
    'requires_openai_auth = false', 'request_max_retries = 0', 'stream_max_retries = 0',
  ].join('\n'))
  const managed = join(temp, 'managed-server.txt')
  const configFile = createResources({ homeRoot: data }).paths.mcp
  saveServers(configFile, [{ id: 'managed', name: 'Managed', enabled: false, workEnabled: true,
    transport: 'stdio', command: join(bundle, 'node.exe'), args: [fixture, managed] }])
  const definitions = windowsPlugins.filter(p => p.id === 'connections.mcp' || p.id.startsWith('work.')).map(p => ({ ...p, start() {} }))
  parent = createPluginHost({ directory, definitions })
  await parent.start({})
  assert(parent.catalog.active.includes('work.codex'))
  assert(parent.catalog.active.includes('work.details'))
  assert(parent.catalog.active.includes('work.browser.automation'))
  assert(parent.catalog.active.includes('work.mcp'))
  parent.setEnabled({ id: 'work.details', enabled: true, revision: parent.catalog.revision })
  await parent.close()
  parent = createPluginHost({ directory, definitions })
  await parent.start({})
  assert(parent.catalog.active.includes('work.codex'))
  const grants = createPluginGrantReader(directory, windowsWorkPlugins, new Set(parent.catalog.active))
  assert(windowsWorkPlugins.filter(p => parent.catalog.active.includes(p.id)).every(grants))
  assert(grants(windowsWorkPlugins.find(p => p.id === 'work.details')))
  const keys = ['SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'PATH',
    'ProgramFiles', 'ProgramData', 'ComSpec', 'USERNAME', 'USERDOMAIN', 'PATHEXT', 'HOMEDRIVE', 'HOMEPATH']
  let input
  function launchHost() {
    child = spawn(join(bundle, 'node.exe'), [join(resources, 'app/windows/work/host.js')], {
      cwd: resources, windowsHide: true, timeout: 45000,
      env: { ...Object.fromEntries(keys.map(k => [k, process.env[k]])), CODEX_HOME: profile, NO_PROXY: '127.0.0.1',
        DSH_HOME: join(temp, 'DSH'), CHONKYFISH_DESKTOP_HOME: data, CHONKYFISH_DESKTOP_PARENT: '1',
        CHONKYFISH_WORK_PLUGINS: parent.catalog.active.join(',') },
    })
    exited = once(child, 'exit')
    child.stderr.resume()
    input = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  }
  launchHost()
  async function receive() {
    const line = await input.next()
    assert(!line.done, 'work process disconnected or timed out')
    const frame = JSON.parse(line.value)
    if (frame.type !== 'browser') return frame
    assert.equal(frame.threadId, threadId)
    assert.equal(frame.turnId, row.turnId)
    assert.deepEqual(frame.command, { operation: 'status' })
    const data = Buffer.from(JSON.stringify({ title: 'verified-browser-target' })).toString('base64')
    child.stdin.write(JSON.stringify({ type: 'browserResult', id: frame.id, data }) + '\n')
    return receive()
  }
  async function request(type, fields) {
    const requestId = randomUUID()
    child.stdin.write(JSON.stringify({ type, requestId, ...fields }) + '\n')
    let reply
    do { reply = await receive() } while (reply.requestId !== requestId)
    assert(reply.ok, reply.error)
    return reply
  }
  let { state } = await request('snapshot')
  while (state.providers.codex.checking) state = (await receive()).state
  assert(state.providers.codex.available, state.providers.codex.reason)
  assert(state.details && state.providerSettings && Array.isArray(state.issues))
  const settings = action => request('providerSettings', { input: { action } })
  const refresh = await settings('refresh')
  assert.equal(refresh.data[0].operation, 'check')
  let health = refresh.data[0]
  while (health.operation || health.checking) {
    await new Promise(resolve => setTimeout(resolve, 100))
    health = (await settings('read')).data[0]
  }
  assert(!health.error, health.error)
  assert(health.checkedAt > 0)
  assert.match(health.version, /^\d+\.\d+\.\d+/)
  assert.equal(health.authenticated, true)
  assert.equal(health.plan, '本地配置')
  assert.equal(replies, 0, 'Account checks must not start a turn')
  assert.equal(health.usageEnabled, true)
  assert.equal(health.usageAccess, false)
  assert(!health.fixedRuntime)
  const usage = await request('providerSettings', { input: { action: 'usage', mode: 'index', days: DESKTOP.work.usage.periods[0] } })
  assert.deepEqual(usage.data.providers.map(p => p.id).sort(), ['agy','codex','cursor','dsh','grok'])
  assert(usage.data.providers.every(p => p.plugin && !p.access))
  console.log('Signed Codex provider status: check, version, local authentication and timestamp OK')
  state = (await request('loadModels')).state
  while (state.providers.codex.modelsStatus === 'loading') state = (await receive()).state
  assert.equal(state.providers.codex.modelsStatus, 'ready', state.providers.codex.modelError)
  assert(state.providers.codex.models.length > 0)
  assert.equal(replies, 0, 'Listing models must not start a turn')
  const { projectId } = await request('openProject', { path })
  const { threadId } = await request('createThread', { projectId, provider: 'codex' })
  await request('saveDraft', { threadId, draft: prompt })
  const started = await request('startTurn', { threadId, draft: prompt, inputId: randomUUID() })
  let row = started.state.threads[0]
  while (['starting', 'running'].includes(row.status)) row = (await receive()).state.threads[0]
  assert.equal(row.status, 'completed', row.error)
  assert(row.messages.some(m => m.role === 'assistant' && m.text === text))
  assert(invoked && received && matched && replies === 1, 'Codex must call the browser and receive its scoped result')
  assert.equal(readFileSync(marker, 'utf8'), 'ready')
  assert.equal(readFileSync(managed, 'utf8'), 'ready')
  console.log('Both CLI-native and workbench-managed MCP servers started and completed a local work turn')
  assert(browserContext, 'Missing embedded browser instructions')
  assert(writeRequested)
  assert.equal(readFileSync(join(path, 'write-check.txt'), 'utf8').trim(), 'verified-write')
  console.log('Signed Codex dynamic browser tool, turn routing and project file write OK')
  const previous = await request('history', { threadId, before: 'latest' })
  assert(previous.messages.some(m => m.role === 'assistant' && m.text === text))
  const messageId = row.messages.find(m => m.role === 'assistant').id
  const issue = (await request('issues', { threadId, input: { action: 'create', title: '测试议题' } })).data
  const selection = { text: '本地模拟', start: 4, end: 8, prefix: '这是一条', suffix: '回复。' }
  await request('issues', { threadId, input: { action: 'publish', issueId: issue.id, messageId, selection } })
  const second = { threadId: randomUUID(), provider: 'codex', projectId, draft: encodeDraft('总结', [], null, null, issue) }
  await request('saveSessionDraft', second)
  await request('startTurn', { threadId: second.threadId, draft: second.draft, inputId: randomUUID() })
  do { row = (await receive()).state.threads.find(item => item.id === second.threadId) }
  while (['starting', 'running'].includes(row.status))
  assert.equal(row.status, 'completed', row.error)
  assert(quoted && replies === 2, 'Issue tool instructions should be scoped to the new turn')
  // Resume the same thread after a cold restart, then reuse its parked CLI.
  child.stdin.end()
  await exited
  rmSync(marker)
  launchHost()
  state = (await request('snapshot')).state
  while (state.providers.codex.checking) state = (await receive()).state
  assert(state.providers.codex.available, state.providers.codex.reason)
  for (const draft of ['恢复原会话', '继续当前会话']) {
    await request('saveDraft', { threadId, draft })
    await request('startTurn', { threadId, draft, inputId: randomUUID() })
    do { row = (await receive()).state.threads.find(item => item.id === threadId) }
    while (['starting', 'running'].includes(row.status))
    assert.equal(row.status, 'completed', row.error)
  }
  assert.equal(readFileSync(marker, 'utf8'), 'ready')
  assert.equal(resumedTool, true, 'The browser tool must survive a cold resume')
  assert.equal(replies, 4)
  console.log('Codex native MCP: cold resume and subsequent turn OK')
  rejectModel = true
  const draft = '模拟当前账号没有模型权限'
  await request('saveDraft', { threadId, draft })
  await request('startTurn', { threadId, draft, inputId: randomUUID() })
  do { row = (await receive()).state.threads.find(item => item.id === threadId) }
  while (['starting', 'running'].includes(row.status))
  assert.equal(row.status, 'failed')
  assert.match(row.error, /模型.*重试/)
  assert.doesNotMatch(row.error, /登录|private-test-message/)
  assert(row.canRetry)
  rejectModel = false
  const model = state.providers.codex.models.find(item => item.id !== lastModel).id
  await request('saveDraft', { threadId, draft: '', model, effort: '' })
  await request('retryTurn', { threadId, turnId: row.turnId, expectedModel: model })
  do { row = (await receive()).state.threads.find(item => item.id === threadId) }
  while (['starting', 'running'].includes(row.status))
  assert.equal(row.status, 'completed', row.error)
  assert.equal(lastModel, model)
  assert.equal(replies, 5)
  console.log('Codex HTTP 400 model rejection, explicit model switch and manual retry OK')
  console.log('Signed Codex with Git details enabled passed model discovery, local-only request, streamed reply, history and scoped issue references')
} finally {
  child?.stdin.end()
  if (exited) await exited
  await parent?.close()
  server.closeAllConnections()
  server.close()
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
}
