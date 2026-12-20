// Opt-in Windows package smoke. Real signed CLI, isolated profile, fake local
// Responses API. No account, user project, API key or remote inference needed.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
const { windowsPlugins } = await use('app/windows/host/plugins.js')
const { createPluginHost, createPluginGrantReader } = await use('app/desktop/plugin-host.js')
const { windowsWorkPlugins } = await use('app/desktop/work/windows-session.js')
const { encodeDraft } = await use('app/desktop/work/algorithms/composer.js')
const { requireWindowsPrivateDirectory } = await use('app/shared/platform/windows-work-security.js')
const temp = mkdtempSync(join(tmpdir(), 'cf-work-smoke-'))
const text = '这是一条本地模拟回复。'
const prompt = '本地工作台测试 ' + randomUUID()
let matched = false, quoted = false, replies = 0
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const piece of req) chunks.push(piece)
  const body = Buffer.concat(chunks).toString()
  if (body.includes(prompt)) matched = true
  if (body.includes('shared notes') && body.includes('本地模拟') && !body.includes(text) &&
      !body.includes(prompt) && !body.includes('CHONKYFISH_ISSUE')) quoted = true
  replies++
  const id = 'resp_test'
  const message = { id: 'msg_test', type: 'message', role: 'assistant',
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
  writeFileSync(join(profile, DESKTOP.mcp.native.codex.file), [
    'model = "gpt-5"', 'model_provider = "loopback"', 'check_for_update_on_startup = false',
    '[model_providers.loopback]', 'name = "Local test"',
    'base_url = "http://127.0.0.1:' + server.address().port + '/v1"', 'wire_api = "responses"',
    'requires_openai_auth = false', 'request_max_retries = 0', 'stream_max_retries = 0',
  ].join('\n'))
  const definitions = windowsPlugins.filter(p => p.id.startsWith('work.')).map(p => ({ ...p, start() {} }))
  parent = createPluginHost({ directory, definitions })
  await parent.start({})
  assert(!parent.catalog.active.includes('work.codex'))
  assert(!parent.catalog.active.includes('work.details'))
  parent.setEnabled({ id: 'work.codex', enabled: true, revision: parent.catalog.revision })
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
  child = spawn(join(bundle, 'node.exe'), [join(resources, 'app/desktop/work/host.js')], {
    cwd: resources, windowsHide: true, timeout: 45000,
    env: { ...Object.fromEntries(keys.map(k => [k, process.env[k]])), CODEX_HOME: profile, NO_PROXY: '127.0.0.1',
      DSH_HOME: join(temp, 'DSH'), CHONKYFISH_DESKTOP_HOME: data, CHONKYFISH_DESKTOP_PARENT: '1',
      CHONKYFISH_WORK_PLUGINS: parent.catalog.active.join(',') },
  })
  exited = once(child, 'exit')
  child.stderr.resume()
  const input = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function receive() {
    const line = await input.next()
    assert(!line.done, 'work process disconnected or timed out')
    return JSON.parse(line.value)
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
  assert(matched && replies === 1)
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
  assert(quoted && replies === 2, 'Only the shared excerpt should be sent to the new thread')
  console.log('Signed Codex with Git details enabled passed model discovery, local-only request, streamed reply, history and scoped issue references')
} finally {
  child?.stdin.end()
  if (exited) await exited
  await parent?.close()
  server.closeAllConnections()
  server.close()
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
}
