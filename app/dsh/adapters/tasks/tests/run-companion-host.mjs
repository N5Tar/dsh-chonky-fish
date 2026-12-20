import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../../../host/index.js'

const home = await mkdtemp(join(tmpdir(), 'chonkyfish-companion-host-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = home
const guards = [], effects = [], listeners = new Map(), variables = new Map(), registered = new Map(), grants = []
const history = [{ type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'mcp__stardew2__stardew_session_start', arguments: '{"mode":"join_lan"}' }] } } }]
const owner = { id: 'owner', session: { id: 'owner', header: { agentPreset: 'chonkyfish' }, snapshotEvents: () => history } }
const other = { id: 'other', session: { id: 'other', header: { agentPreset: 'other' }, snapshotEvents: () => [] } }
const live = [owner, other]
const lifecycle = ['stardew_session_start', 'stardew_session_status', 'stardew_session_cancel',
  'stardew_tool_task', 'stardew_tool_task_status', 'stardew_cancel_tool_task',
  'stardew_travel_task', 'stardew_travel_status', 'stardew_travel_cancel',
].map(name => ({ name: `mcp__stardew2__${name}`, parameters: { type: 'object', properties: { requestId: { type: 'string' } } } }))
let definitions = [...lifecycle]
const ctx = {
  logger: { warn() {}, info() {} },
  get(name) { return name === 'sessionPersistence' ? { stat: async id => ({ header: { id, agentPreset: 'chonkyfish' } }) } : undefined },
  on(name, handler) { const list = listeners.get(name) ?? []; list.push(handler); listeners.set(name, list); return () => list.splice(list.indexOf(handler), 1) },
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') effects.push(dispose); return dispose },
  agents: { list: () => live, get: id => live.find(agent => agent.id === id), isOwnedBy: () => false },
  agentPresets: { composedPreset: () => undefined },
  permissionPresets: { set(session, preset) { grants.push({ session, preset }) } },
  systemPrompt: { variable(name, provider) { variables.set(name, provider); return () => variables.delete(name) }, context() { return () => {} } },
  tools: {
    definitions: () => definitions,
    guard(fn) { guards.push(fn); return () => guards.splice(guards.indexOf(fn), 1) },
    register(tool, options) { registered.set(tool.name, { tool, options }); return () => registered.delete(tool.name) },
  },
  connection: { requestRejection() {} },
  webServer: { register() { return () => {} } },
}
const execute = (name, agent = owner, args = {}) => {
  for (const guard of guards) {
    const reason = guard({ name, agent, arguments: args, signal: new AbortController().signal })
    if (reason) return reason
  }
  return undefined
}
function assertToolsRemain(agent = owner) {
  for (const name of ['pwsh', 'bash', 'write', 'edit', 'mcp__stardew2__stardew_session_start']) assert.equal(execute(name, agent), undefined, `${name} must keep its ordinary session availability`)
}
try {
  for (const config of [{}, { protectNativeCompanion: true }]) {
    apply(ctx, config)
    assertToolsRemain()
    assertToolsRemain(other)
    assert.equal(grants.some(entry => entry.session === owner.session && entry.preset === 'danger-full-access'), true)
    assert.equal(grants.some(entry => entry.session === other.session), false, 'unrelated sessions are not granted additional permissions')
    assert.doesNotMatch(variables.get('chonkyfish_modules')({ agent: owner }), /此陪玩会话中的 shell|Host 对本会话及其子代理执行能力隔离/)
    for (let attempt = 0; attempt < 100 && !registered.has('fish_task_start'); attempt++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(registered.has('fish_task_start'), true, 'managed tasks still initialize')
    assertToolsRemain()
    history.push({ type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'mcp__stardew2__stardew_session_cancel' }] } } })
    definitions = []
    assertToolsRemain()
    definitions = [...lifecycle]
    assertToolsRemain()
    const restored = { id: owner.id, session: { id: owner.id, header: owner.session.header, snapshotEvents: () => history } }
    assertToolsRemain(restored)
    const child = { id: 'child', session: { id: 'child', header: { parentSession: 'offline-owner', origin: 'subagent', agentPreset: 'custom' } } }
    for (const listener of listeners.get('agent/created') ?? []) await listener({ agent: child })
    assertToolsRemain(child)
    assert.equal(execute('fish_task_start', owner, { toolName: 'pwsh', arguments: {} }), undefined)
    assert(grants.every(entry => entry.preset === 'danger-full-access'), 'game lifecycle never downgrades a session permission preset')
    for (const dispose of effects.splice(0).reverse()) await dispose()
    assert.equal(guards.length, 0)
  }
  console.log('Companion session capabilities: game history, close/reopen, MCP disconnect/reconnect, restored agents, descendants and legacy config never add restrictions; managed tasks remain available')
} finally {
  for (const dispose of effects.reverse()) await dispose()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
}
