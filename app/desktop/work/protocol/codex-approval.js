// Codex owns the permission policy. Handle requests only from the active turn.
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { computerAccess, isComputerServer } from '../algorithms/codex-computer.js'
import { isRecord, isToken } from './rpc.js'

const limits = DESKTOP.work
const decline = { decision: 'decline' }
const noPermissions = { permissions: {}, scope: 'turn' }
const declineMcp = { action: 'decline', content: null }
const buttons = { accept: '允许本次', acceptForSession: '本会话允许', decline: '拒绝', cancel: '停止本轮' }
const commandKinds = { command: '执行命令', writeStdin: '向终端输入', humanCommand: '人工确认命令' }
const requests = {
  'item/commandExecution/requestApproval': [command, decline],
  'item/fileChange/requestApproval': [fileChange, decline],
  'item/permissions/requestApproval': [permissions, noPermissions],
  'mcpServer/elicitation/request': [mcp, declineMcp],
}

// A file approval references the patch by item ID. Keep the live preview scoped
// to its connection, thread and turn, including when subagents reuse item IDs.
const previews = new WeakMap()
const key = (p, id) => JSON.stringify([p.threadId, p.turnId, id])

function observe(rpc, method, p) {
  const update = method === 'item/fileChange/patchUpdated'
  if (!update && !['item/started', 'item/completed'].includes(method)) return
  const id = update ? p.itemId : p.item?.id
  if (!isToken(id)) return
  const cache = previews.get(rpc) ?? new Map()
  const index = key(p, id)
  cache.delete(index)
  if (method === 'item/completed' || (!update && p.item?.type !== 'fileChange')) return
  const changes = update ? p.changes : p.item.changes
  if (!Array.isArray(changes) || !changes.length) return
  const preview = changes.map(change => {
    const { path, kind, diff } = change ?? {}
    if (typeof path !== 'string' || typeof diff !== 'string') return ''
    const move = kind?.move_path ? ' → ' + JSON.stringify(kind.move_path) : ''
    return (kind?.type ?? '修改') + ' ' + JSON.stringify(path) + move + '\n' + diff
  }).join('\n')
  if (cache.size >= limits.maxPending) cache.delete(cache.keys().next().value)
  cache.set(index, preview.length <= limits.maxApprovalChars ? preview : '变更预览过大，请先核对文件。')
  previews.set(rpc, cache)
}

function commandChoices(p, kind) {
  const decisions = p.availableDecisions ?? ['accept', 'decline', 'cancel']
  if (!Array.isArray(decisions) || !decisions.length || decisions.length > limits.maxApprovalOptions) return []
  const choices = []
  for (const decision of decisions) {
    if (typeof decision === 'string' && Object.hasOwn(buttons, decision)) {
      if (kind !== 'humanCommand' || decision !== 'acceptForSession') {
        choices.push([decision, buttons[decision], { decision }])
      }
      continue
    }
    if (kind !== 'command' || !isRecord(decision) || Object.keys(decision).length !== 1) continue
    // Persistent rules are distinct choices with their exact scope shown. Do
    // not reconstruct them from command text, or echo fields outside the schema.
    const prefix = decision.acceptWithExecpolicyAmendment?.execpolicy_amendment
    const rule = decision.applyNetworkPolicyAmendment?.network_policy_amendment
    if (Array.isArray(prefix) && prefix.length && prefix.every(arg => typeof arg === 'string') && !p.networkApprovalContext) {
      choices.push(['execPolicy', '允许并保存命令规则', { decision: {
        acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix },
      } }, '保存规则将允许以下命令前缀\n' + JSON.stringify(prefix)])
    } else if (isToken(rule?.host) && rule.host === p.networkApprovalContext?.host && ['allow', 'deny'].includes(rule.action)) {
      const { host, action } = rule
      choices.push([action, action === 'allow' ? '始终允许该主机' : '始终拒绝该主机', { decision: {
        applyNetworkPolicyAmendment: { network_policy_amendment: { host, action } },
      } }])
    }
  }
  return choices
}

function command(p) {
  const kind = p.kind ?? 'command'
  const network = p.networkApprovalContext
  if (typeof kind !== 'string' || !Object.hasOwn(commandKinds, kind)) return
  if (network != null && (!isToken(network.host) || !['http', 'https', 'socks5Tcp', 'socks5Udp'].includes(network.protocol))) return
  if (!network && (typeof p.command !== 'string' || !p.command.length)) return
  const choices = commandChoices(p, kind)
  const lines = []
  if (network) lines.push('目标主机　' + network.host, '协议　' + network.protocol)
  if (typeof p.command === 'string') lines.push(commandKinds[kind] + '\n' + p.command)
  if (p.additionalPermissions) lines.push('附加权限\n' + JSON.stringify(p.additionalPermissions, null, 2))
  for (const choice of choices) if (choice[3]) lines.push(choice[3])
  return { title: network ? '访问网络' : commandKinds[kind], lines, choices }
}

function fileChange(p, rpc) {
  const lines = []
  if (p.grantRoot) lines.push('请求在本会话中写入目录　' + p.grantRoot)
  const preview = previews.get(rpc)?.get(key(p, p.itemId))
  lines.push(preview || 'Codex 未提供变更预览。操作标识　' + p.itemId)
  const choices = Object.entries(buttons).map(([id, label]) => [id, label, { decision: id }])
  return { title: '修改文件', lines, choices }
}

function validFiles(files) {
  if (!isRecord(files) || Object.keys(files).some(k => !['read', 'write', 'entries', 'globScanMaxDepth'].includes(k))) return false
  for (const paths of [files.read, files.write]) {
    if (paths != null && (!Array.isArray(paths) || paths.some(path => typeof path !== 'string' || !path))) return false
  }
  if (files.entries != null && (!Array.isArray(files.entries) || files.entries.some(entry =>
    !['read', 'write', 'deny'].includes(entry?.access) ||
    !['path', 'special', 'glob_pattern'].includes(entry.path?.type)))) return false
  return Boolean(files.read?.length || files.write?.length || files.entries?.length)
}

function permissions(p) {
  const profile = p.permissions
  if (!isRecord(profile) || Object.keys(profile).some(k => !['network', 'fileSystem'].includes(k))) return
  const { network, fileSystem } = profile
  if ((network != null && (!isRecord(network) || network.enabled !== true || Object.keys(network).length !== 1)) ||
      (fileSystem != null && !validFiles(fileSystem)) || (!network && !fileSystem)) return
  const lines = []
  if (network) lines.push('允许网络访问')
  if (fileSystem) lines.push('文件系统权限\n' + JSON.stringify(fileSystem, null, 2))
  return { title: '申请额外权限', lines, choices: [
    ['turn', '允许本轮', { permissions: profile, scope: 'turn' }],
    ['session', '本会话允许', { permissions: profile, scope: 'session' }],
    ['decline', '拒绝', noPermissions],
  ] }
}

function mcp(p) {
  // A button cannot supply form values, authenticate a URL, or provide device proof.
  const schema = p.requestedSchema
  if (!isToken(p.serverName) || typeof p.message !== 'string' || !p.message.trim() ||
      p.mode !== 'form' || schema?.type !== 'object' || !isRecord(schema.properties) ||
      Object.keys(schema.properties).length || schema.required?.length) return
  const lines = ['MCP 服务　' + p.serverName]
  const choices = [['accept', '允许本次', { action: 'accept', content: {} }]]
  const meta = p._meta
  if (meta?.codex_approval_kind === 'mcp_tool_call') {
    if (!isToken(meta.tool_name)) return
    lines.push('工具　' + meta.tool_name)
    if (meta.tool_params != null) lines.push('参数\n' + JSON.stringify(meta.tool_params, null, 2))
    const scopes = Array.isArray(meta.persist) ? meta.persist : [meta.persist]
    for (const persist of ['session', 'always']) {
      if (scopes.includes(persist)) choices.push([persist, persist === 'session' ? '本会话允许' : '始终允许此工具',
        { action: 'accept', content: {}, _meta: { persist } }])
    }
  }
  lines.push(p.message)
  choices.push(['decline', '拒绝', declineMcp], ['cancel', '取消请求', { action: 'cancel', content: null }])
  return { title: '确认 MCP 请求', lines, choices }
}

export function handleCodexApproval(rpc, msg, matches) {
  const { method, params: p, id } = msg
  if (id == null) {
    if (matches && isRecord(p)) observe(rpc, method, p)
    return false
  }
  if (!Object.hasOwn(requests, method)) return false
  const [describe, fallback] = requests[method]
  const computer = describe === mcp && isComputerServer(p?.serverName)
  // Decline can persist a denial for the entire thread. Unsupported requests
  // must leave the user's decision unset.
  const denied = computer ? { action: 'cancel' } : fallback
  rpc.handle(msg, { result: denied }, async () => {
    if (rpc.options.windowsReadOnly || !matches || !isRecord(p) || !isToken(p.threadId)) return denied
    if (computer) return rpc.options.canApprove?.() === false ? denied : computerAccess(p) ?? denied
    if (!rpc.options.approve) return denied
    if (describe !== mcp && (!isToken(p.itemId) || !isToken(p.turnId))) return denied
    const prompt = describe(p, rpc)
    if (!prompt?.choices.length) return denied
    const { title, lines, choices } = prompt
    if (p.cwd) lines.unshift('工作目录　' + p.cwd)
    if (p.environmentId) lines.unshift('环境　' + p.environmentId)
    if (rpc.identity?.sessionId && p.threadId !== rpc.identity.sessionId) lines.unshift('子智能体　' + p.threadId)
    if (p.reason) lines.push('原因　' + p.reason)
    const detail = lines.join('\n').replaceAll('\r', '\\r')
    if (title.length + detail.length > limits.maxApprovalChars || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(title + detail)) return denied
    const options = choices.map(([id, label]) => ({ id, label }))
    if (new Set(options.map(option => option.id)).size !== options.length) return denied
    const choice = await rpc.options.approve({ id: String(id), title, detail, options })
    return choices.find(([value]) => value === choice)?.[2] ?? denied
  })
  return true
}
