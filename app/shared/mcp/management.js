// One catalog. The caller supplies its surface, never an arbitrary project or CLI.
import { GOOGLE_MCP } from '../connections/presets.js'
import { cleanServer, listServers, publicServer, saveServers, serverEnabled } from './store.js'

const google = id => GOOGLE_MCP.some(service => service.id === id)
const other = scope => scope === 'work' ? 'pet' : 'work'
function fail(message) { throw Object.assign(new Error(message), { status: 400 }) }

export function scopedServer(server, scope) {
  const { workEnabled, workDisabledTools, ...row } = publicServer(server)
  return { ...row, enabled: serverEnabled(server, scope), google: google(row.id),
    shared: serverEnabled(server, other(scope)), disabledTools: (scope === 'work' ? workDisabledTools : row.disabledTools) ?? [] }
}

function customServer(input, previous) {
  if (!input || typeof input !== 'object') fail('请填写服务配置')
  const { name, command, args, env, headers } = input
  const url = input.url ?? input.serverUrl
  if (!!command === !!url) fail('请指定一个命令或 HTTP 地址')
  if (args != null && (!Array.isArray(args) || args.some(v => typeof v !== 'string'))) fail('参数应为字符串数组')
  const server = cleanServer({ id: previous?.id, name, command, args, env, headers, url, transport: command ? 'stdio' : 'http' })
  if (!server) fail('请检查服务名称、地址、参数和变量格式')
  if (!previous) return server
  if (google(previous.id)) fail('Google 服务由登录授权管理')
  const same = previous.transport === server.transport && previous.url === server.url &&
    previous.command === server.command && JSON.stringify(previous.args) === JSON.stringify(server.args)
  const field = command ? 'env' : 'headers'
  if (same && previous[field] && input[field] == null) server[field] = previous[field]
  return { ...server, enabled: previous.enabled, workEnabled: previous.workEnabled,
    disabledTools: previous.disabledTools, workDisabledTools: previous.workDisabledTools }
}

// Modify just one row against the latest document. A stale window cannot undo
// another window's toggle, tool exclusions or OAuth renewal.
export function changeServers(file, scope, input) {
  const rows = listServers(file)
  const current = rows.find(row => row.id === input.id)
  if (input.id != null && !current) fail('服务已移除，请刷新')
  const key = scope === 'work' ? 'workEnabled' : 'enabled'
  const toolsKey = scope === 'work' ? 'workDisabledTools' : 'disabledTools'
  function insert(data) {
    const server = customServer(data)
    if (rows.some(row => row.name === server.name)) fail('已有同名服务，请直接启用或更换名称')
    rows.push({ ...server, enabled: scope === 'pet', workEnabled: scope === 'work' })
  }
  if (input.action === 'import') {
    const items = input.config?.mcpServers ?? input.config?.mcp_servers
    if (!items || typeof items !== 'object' || Array.isArray(items) || !Object.keys(items).length) fail('需要包含 mcpServers 的 JSON 对象')
    for (const [name, config] of Object.entries(items)) insert({ ...config, name })
  } else if (input.action === 'save' && !current) insert(input.server)
  else if (!current) fail('请指定服务')
  else if (input.action === 'save') {
    const next = customServer(input.server, current)
    if (rows.some(row => row !== current && row.name === next.name)) fail('已有同名服务')
    rows[rows.indexOf(current)] = next
  } else if (input.action === 'remove') {
    if (serverEnabled(current, other(scope))) fail('另一端仍在使用该服务，可在这里停用')
    if (google(current.id)) fail('请先解除 Google 授权')
    rows.splice(rows.indexOf(current), 1)
  } else if (input.action === 'toggle' && typeof input.enabled === 'boolean') {
    current[key] = input.enabled
  } else if (input.action === 'tool' && typeof input.name === 'string' && typeof input.enabled === 'boolean') {
    const names = new Set(current[toolsKey])
    if (input.enabled) names.delete(input.name)
    else names.add(input.name)
    current[toolsKey] = [...names]
  } else fail('未知 MCP 设置操作')
  saveServers(file, rows)
}
