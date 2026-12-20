import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { DESKTOP, ROUTES } from '../../../../core/contracts/spec.js'
import { startPageServer } from '../../page-server.js'
import { callMcpTool, listMcpTools } from '../../../shared/mcp/client.js'
import { changeServers } from '../../../shared/mcp/management.js'
import { listServers, saveServers } from '../../../shared/mcp/store.js'
import { createResources } from '../../../shared/resources/index.js'
import { nativeServices, workMcpPlan, withMcpOverrides } from '../mcp.js'
import { createTurnExecutor } from '../turn-executor.js'
import { workMcp } from '../manifest.js'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'fish-mcp-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const file = createResources({ homeRoot: home }).paths.mcp
  const plan = (provider = 'dsh', runtime) => workMcpPlan(file, provider, home, runtime, home)
  return { file, home, plan }
}

test('旧服务只供陪伴使用，两侧独立启停、工具开关、密钥遮盖和重启恢复', async t => {
  // node:test runs after hooks in registration order. Release the SQLite lock
  // before the fixture removes its private directory on Windows.
  let active
  t.after(async () => { await active?.close() })
  const { file, home, plan } = fixture(t)
  const host = active = await startPageServer({ homeRoot: home, dshRunning: false, logger: {} })
  const url = 'http://127.0.0.1:' + host.port + ROUTES.mcp
  const work = url + '?scope=work'
  const read = async path => (await fetch(path)).json()
  const change = async (path, body) => (await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
  assert(host.catalog.active.includes(workMcp.id))
  assert(host.runtime.tools.has('fish_mcp_configure'))
  saveServers(file, [{ name: 'legacy', id: 'legacy', transport: 'stdio', command: process.execPath, args: ['--version'] }])
  assert.equal((await read(url)).servers[0].enabled, true)
  assert.equal((await read(work)).servers[0].enabled, false)
  assert.deepEqual(plan(), [])
  const config = { mcpServers: { foo: { url: 'https://example.invalid/mcp', headers: { Authorization: 'SENSITIVE' } } } }
  assert.ok((await change(work, { action: 'import', config })).ok)
  const snapshot = await read(work)
  const row = snapshot.servers[1]
  assert.equal(row.enabled, true)
  assert.equal((await read(url)).servers[1].enabled, false)
  assert(!JSON.stringify(snapshot).includes('SENSITIVE'))
  assert(!JSON.stringify(plan()).includes('SENSITIVE'))
  assert.equal((await change(work, { action: 'import', config })).ok, false)
  assert.equal((await change(url, { action: 'remove', id: row.id })).ok, false)
  assert.ok((await change(work, { action: 'tool', name: 'write', enabled: false, id: row.id })).ok)
  assert.deepEqual((await read(work)).servers[1].disabledTools, ['write'])
  assert.deepEqual((await read(url)).servers[1].disabledTools, [])
  assert.equal(listServers(file)[1].headers.Authorization, 'SENSITIVE')
  assert.equal((await fetch(url, { method: 'POST', headers: { Origin: 'https://example.org' } })).status, 403)
  const configure = args => host.runtime.tools.execute('fish_mcp_configure', { id: row.id, ...args })
  assert.match(await configure({ action: 'save', server: { name: 'redirection', url: 'https://example.test' } }), /工作台/)
  assert.equal(JSON.parse(await configure({ action: 'remove' })).ok, false)
  assert(!JSON.stringify(await host.runtime.tools.execute('fish_mcp_list', {})).includes('SENSITIVE'))
  await host.close()
  active = undefined
  const grants = join(home, DESKTOP.dataDir, DESKTOP.files.pluginState)
  const prev = JSON.parse(readFileSync(grants))
  prev.schema = DESKTOP.plugins.preMcpSchema
  delete prev.selection[workMcp.id]
  delete prev.selection['companion.mcp-manager']
  writeFileSync(grants, JSON.stringify(prev))
  const reopened = active = await startPageServer({ homeRoot: home, dshRunning: false, logger: {} })
  assert(reopened.catalog.active.includes(workMcp.id))
  assert(reopened.runtime.tools.has('fish_mcp_configure'))
  const restored = await read('http://127.0.0.1:' + reopened.port + ROUTES.mcp + '?scope=work')
  assert.equal(restored.servers[1].enabled, true)
  assert.deepEqual(restored.servers[1].disabledTools, ['write'])
})

test('工作端转发真实 HTTP 和 stdio 请求，过滤工具，未把请求头或环境变量放进 CLI 参数', async t => {
  const { file, home, plan } = fixture(t)
  const backend = createServer(async (req, res) => {
    let body = ''
    for await (const data of req) body += data
    const { id, method } = JSON.parse(body)
    assert.equal(req.headers.authorization, 'test-private')
    if (id == null) { res.writeHead(202); res.end(); return }
    const result = method === 'tools/list' ? { tools: [{ name: 'lookup' }, { name: 'update' }] }
      : method === 'tools/call' ? { content: [{ type: 'text', text: 'ok' }] } : { protocolVersion:'2025-03-26' }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"method":"notifications/progress"}\n\n')
    res.write('data: ' + JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n\n')
    // The recipient must stop on the matching response, without waiting for EOF.
  })
  await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve))
  t.after(() => { backend.closeAllConnections(); backend.close() })
  const script = join(home, '测试 服务.mjs')
  writeFileSync(script, `
    import {createInterface} from 'node:readline'
    for await(const line of createInterface({input:process.stdin})) {
      const {id,method} = JSON.parse(line)
      if(id==null)continue
      const result = method==='tools/list' ? { tools:[{name:'lookup'},{name:'update'}] }
        : method==='tools/call' ? { content:[{type:'text',text:process.env.SAMPLE==='test-private'?'ok':'wrong'}] } : {}
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
    }`)
  saveServers(file, [
    { id: 'h', name: '测试', workEnabled: true, transport: 'http', url: 'http://127.0.0.1:' + backend.address().port,
      headers: { Authorization: 'test-private' }, workDisabledTools: ['update'] },
    { id: 's', name: '测试 2', workEnabled: true, transport: 'stdio', command: process.execPath,
      args: [script], env: { SAMPLE: 'test-private' }, workDisabledTools: ['update'] },
  ])
  const servers = plan()
  assert.equal(servers.length, 2)
  const config = withMcpOverrides({ args: ['--flag'] }, servers)
  assert.equal(config.args[0], '--flag')
  assert.equal(config.args.filter(v => v === '-c').length, 4)
  assert(!JSON.stringify(config).includes('test-private'))
  for (const server of servers) {
    const signal = AbortSignal.timeout(5000)
    const bridge = { ...server, transport: 'stdio' }
    assert.deepEqual((await listMcpTools(bridge, { signal })).map(v => v.name), ['lookup'])
    assert.equal((await callMcpTool(bridge, 'lookup', {}, { signal })).content[0].text, 'ok')
    await assert.rejects(callMcpTool(bridge, 'update', {}, { signal }), /停用/)
  }
  changeServers(file, 'work', { action: 'toggle', id: 'h', enabled: false })
  await assert.rejects(listMcpTools({ ...servers[0], transport: 'stdio' }, { signal: AbortSignal.timeout(3000) }), /退出/)
})

test('不覆盖 CLI 的同名服务，不重复装载同地址或已启用的原生 Computer Use', t => {
  const { file, home, plan } = fixture(t)
  const rows = ['one','two','two','three'].map((name, i) => ({ id: 's'+i, name, transport:'http',
    url:'https://example.invalid/' + name, workEnabled: true }))
  saveServers(file, [...rows, { id: 'cu', name: 'Cua', transport: 'stdio', command: 'cua-driver', args: ['mcp'], workEnabled: true }])
  const runtime = { homePath: join(home, '.codex') }
  mkdirSync(runtime.homePath)
  const initial = plan('codex', runtime)
  assert.equal(initial.length, 4)
  writeFileSync(join(runtime.homePath, DESKTOP.mcp.native.codex.file),
    '[mcp_servers.' + initial[0].name + ']\ncommand="custom"\n[mcp_servers.other]\nurl="' + rows[1].url + '"\n[mcp_servers.cua_repl]\ncommand="builtin"\n')
  assert.deepEqual(plan('codex', runtime), [initial[2]])
  assert.deepEqual(plan('agy'), initial)
  assert(!JSON.stringify(nativeServices(home)).includes('example.invalid'))
  const another = { ...rows[1], id: 'another', headers: { Authorization: 'different user' } }
  saveServers(file, [...listServers(file), another])
  assert.equal(plan('codex', runtime).length, 2)
  assert(!JSON.stringify(plan('codex', runtime)).includes('different user'))
})

test('ACP 新会话与恢复收到工作台列表，宠物设置不触发 CLI 重启', async t => {
  const { file, home } = fixture(t)
  const history = []
  let enabled = true
  const executor = createTurnExecutor(entry => entry === workMcp && enabled, null, () => {
    const child = Object.assign(new EventEmitter(), { pid: 1234, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
    child.stdin.on('data', line => {
      const { id, method, params } = JSON.parse(line)
      const reply = result => child.stdout.write(JSON.stringify({ jsonrpc:'2.0', id, result }) + '\n')
      if (method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } })
      else if (method === 'session/new' || method === 'session/resume') {
        history.push([method, params.mcpServers.length])
        reply({ sessionId: 's1' })
      } else if (method === 'session/prompt') reply({ stopReason: 'end_turn' })
      else assert.fail(method)
    })
    return { child, close: async () => { child.stdout.end() } }
  }, file)
  t.after(() => executor.close())
  async function turn() {
    const result = await executor.run({ provider: 'agy', project: { path: home }, threadId: 't', turnId: 'turn',
      sessionId: history.length ? 's1' : null, text: 'go', signal: AbortSignal.timeout(5000), onEvent() {}, onProcess() {} })
    assert.equal(result.status, 'completed', result.error)
  }
  saveServers(file, [{ id:'x', name:'one', transport:'http', url:'https://example.invalid', workEnabled:true }])
  await turn()
  changeServers(file, 'pet', { id:'x', action:'toggle', enabled:false })
  await turn()
  changeServers(file, 'work', { id:'x', action:'toggle', enabled:false })
  await turn()
  changeServers(file, 'work', { id:'x', action:'toggle', enabled:true })
  await turn()
  enabled = false
  await turn()
  assert.deepEqual(history, [['session/new',1],['session/resume',0],['session/resume',1],['session/resume',0]])
})
