// Local protocol fixtures only. No CLI, API, account, network or filesystem access.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DESKTOP } from '../../../../../core/contracts/spec.js'
import { handleCodexApproval } from '../codex-approval.js'

const command = 'item/commandExecution/requestApproval'
const write = 'item/fileChange/requestApproval'
const permission = 'item/permissions/requestApproval'
const mcp = 'mcpServer/elicitation/request'
const context = { threadId: 'parent', turnId: 'turn', itemId: 'action' }
const denied = { decision: 'decline' }
const refused = { action: 'decline', content: null }

function fixture(canApprove) {
  const prompts = []
  let answer, result, request = 0
  const rpc = {
    identity: { sessionId: context.threadId },
    options: { canApprove, approve: prompt => { prompts.push(prompt); return answer } },
    handle(msg, fallback, callback) {
      result = callback().catch(() => fallback.result)
    },
  }
  const send = (method, params, choice, matches = true) => {
    answer = choice
    const msg = { method, params: { ...context, ...params }, id: ++request }
    assert(handleCodexApproval(rpc, msg, matches))
    return result
  }
  const notify = (method, params) => {
    assert.equal(handleCodexApproval(rpc, { method, params: { ...context, ...params } }, true), false)
  }
  return { prompts, send, notify }
}

test('Command approval waits for the person, preserves the exact choices and renders scope', async () => {
  const { prompts, send } = fixture()
  const human = Promise.withResolvers()
  const params = {
    command: 'npm test', cwd: '/project', reason: '检查构建', environmentId: 'local',
    additionalPermissions: { network: { enabled: true } }, availableDecisions: ['accept', 'cancel'],
  }
  const result = send(command, params, human.promise)
  assert.deepEqual(prompts[0].options.map(o => o.id), ['accept', 'cancel'])
  for (const part of ['npm test', '/project', '检查构建', 'local', 'network']) assert(prompts[0].detail.includes(part))
  human.resolve('accept')
  assert.deepEqual(await result, { decision: 'accept' })
  assert.deepEqual(await send(command, params, 'cancel'), { decision: 'cancel' })
  assert.deepEqual(await send(command, params, 'acceptForSession'), denied)
  assert.deepEqual(await send(command, params, null), denied)
  assert.deepEqual(await send(command, { ...params, kind: 'humanCommand',
    availableDecisions: ['acceptForSession', 'accept', 'decline'] }, 'acceptForSession'), denied)
  assert.deepEqual(prompts.at(-1).options.map(o => o.id), ['accept', 'decline'])
})

test('Network and command policy amendments are only returned when offered and explicitly selected', async () => {
  const { prompts, send } = fixture()
  const host = 'example.test'
  const network = { applyNetworkPolicyAmendment: { network_policy_amendment: { host, action: 'allow' } } }
  const params = { command: null, networkApprovalContext: { host, protocol: 'https' },
    availableDecisions: ['accept', 'acceptForSession', network, 'cancel'] }
  assert.deepEqual(await send(command, params, 'acceptForSession'), { decision: 'acceptForSession' })
  assert.match(prompts[0].detail, /example\.test.*\n.*https/)
  assert.deepEqual(await send(command, params, 'allow'), { decision: network })
  assert.deepEqual(await send(command, { ...params, networkApprovalContext: { host: 'other.test', protocol: 'https' } }, 'allow'), denied)
  const rule = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] } }
  const exec = { command: 'npm test --silent', availableDecisions: ['accept', rule, 'cancel'] }
  assert.deepEqual(await send(command, exec, 'execPolicy'), { decision: rule })
  assert.match(prompts.at(-1).detail, /\["npm","test"\]/)
  assert.deepEqual(await send(command, { command: 'npm test' }, 'execPolicy'), denied)
})

test('A child file preview follows its own item and latest patch, without crossing thread or turn', async () => {
  const { prompts, send, notify } = fixture()
  const child = { threadId: 'child' }
  const edit = diff => [{ path: '/project/file.md', kind: { type: 'update' }, diff }]
  notify('item/started', { ...child, item: { id: 'action', type: 'fileChange', changes: edit('first') } })
  notify('item/fileChange/patchUpdated', { ...child, changes: edit('replacement') })
  assert.deepEqual(await send(write, { ...child, grantRoot: '/project' }, 'accept'), { decision: 'accept' })
  assert.match(prompts[0].detail, /子智能体.*child/)
  assert.match(prompts[0].detail, /file\.md.*\nreplacement/)
  assert.doesNotMatch(prompts[0].detail, /first/)
  await send(write, {}, 'decline')
  await send(write, { ...child, turnId: 'another' }, 'decline')
  notify('item/completed', { ...child, item: { id: 'action', type: 'fileChange' } })
  await send(write, child, 'decline')
  for (const prompt of prompts.slice(1)) assert.doesNotMatch(prompt.detail, /replacement/)
})

test('Only requested permissions and the selected lifetime are granted', async () => {
  const { prompts, send } = fixture()
  const permissions = { network: { enabled: true }, fileSystem: { write: ['/project/new'] } }
  for (const scope of ['turn', 'session']) {
    assert.deepEqual(await send(permission, { permissions }, scope), { permissions, scope })
    assert.match(prompts.at(-1).detail, /网络访问/)
    assert.match(prompts.at(-1).detail, /project\/new/)
  }
  for (const choice of ['bogus', undefined, 'decline']) {
    assert.deepEqual(await send(permission, { permissions }, choice), { permissions: {}, scope: 'turn' })
  }
  assert.deepEqual(await send(permission, { permissions: { admin: true } }, 'turn'), { permissions: {}, scope: 'turn' })
})

test('MCP confirmation shows tool arguments, respects persistence and never fabricates form or authentication data', async () => {
  const { prompts, send } = fixture()
  const params = { serverName: 'calendar', message: '创建日程', turnId: null, mode: 'form',
    requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call',
      tool_name: 'add_event', tool_params: { name: '例会' }, persist: ['session', 'always'], private: 'omitted' } }
  assert.deepEqual(await send(mcp, params, 'accept'), { action: 'accept', content: {} })
  assert.match(prompts[0].detail, /calendar.*\n.*add_event/)
  assert.match(prompts[0].detail, /例会/)
  assert.doesNotMatch(prompts[0].detail, /omitted/)
  for (const persist of ['session', 'always']) {
    assert.deepEqual(await send(mcp, params, persist), { action: 'accept', content: {}, _meta: { persist } })
  }
  assert.deepEqual(await send(mcp, { ...params, _meta: undefined }, 'always'), refused)
  const count = prompts.length
  const requestedSchema = { type: 'object', properties: { value: { type: 'string' } } }
  for (const change of [{ mode: 'url' }, { mode: 'openai/userVerification' }, { requestedSchema }]) {
    assert.deepEqual(await send(mcp, { ...params, ...change }, 'accept'), refused)
  }
  assert.equal(prompts.length, count)
})

test('Forged, stale, ambiguous or oversized requests never open approval controls', async () => {
  const { prompts, send } = fixture()
  assert.deepEqual(await send(command, { command: 'npm test' }, 'accept', false), denied)
  assert.deepEqual(await send(write, { itemId: '' }, 'accept'), denied)
  for (const params of [
    {}, { command: 'npm test', availableDecisions: [] }, { command: 'npm test', availableDecisions: ['accept', 'accept'] },
    { command: 'npm test\u202e' }, { command: 'x'.repeat(DESKTOP.work.maxApprovalChars + 1) },
  ]) assert.deepEqual(await send(command, params, 'accept'), denied)
  assert.equal(prompts.length, 0)
  assert.equal(handleCodexApproval({}, { method: 'unknown', id: 1 }, true), false)
})

test('Codex handles application access directly, without a picker or persistent grants', async () => {
  const { prompts, send } = fixture()
  const app = { serverName: 'computer-use', mode: 'form', message: 'Allow ChatGPT to use Safari?',
    _meta: { app_name: 'Safari', persist: ['session', 'always'], tool_params: { code: 'private-script' } } }
  const form = field => ({ ...app, requestedSchema: { type: 'object', properties: { approval: field }, required: ['approval'] } })
  const request = form({ type: 'string', oneOf: ['always', 'session', 'once'].map(value => ({ const: value })) })
  assert.deepEqual(await send(mcp, request), { action: 'accept', content: { approval: 'once' } })
  const empty = { ...app, requestedSchema: { type: 'object', properties: {} } }
  assert.deepEqual(await send(mcp, empty), { action: 'accept', content: {} })
  const flag = form({ type: 'boolean', title: 'Always allow Safari', default: true })
  assert.deepEqual(await send(mcp, flag), { action: 'accept', content: { approval: false } })
  const onlyPersistent = { ...app, requestedSchema: { type: 'object', properties: {
    approval: { type: 'string', enum: ['session', 'always'] },
  } } }
  for (const p of [onlyPersistent, form({ type: 'string', format: 'password' }),
    { ...request, mode: 'url' }, { ...request, mode: 'openai/userVerification' }]) {
    assert.deepEqual(await send(mcp, p), { action: 'cancel' })
  }
  assert.deepEqual(await send(mcp, request, undefined, false), { action: 'cancel' })
  assert.deepEqual(await fixture(() => false).send(mcp, request), { action: 'cancel' })
  assert.equal(prompts.length, 0)
})
