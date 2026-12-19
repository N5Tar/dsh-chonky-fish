import { fileURLToPath } from 'node:url'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { listServers, serverEnabled } from '../../shared/mcp/store.js'
import { endpoint, workDeclarations } from '../../shared/mcp/algorithms/identity.js'
import { isComputerServer } from './algorithms/codex-computer.js'
import { providerNames } from './drivers.js'

const bridge = fileURLToPath(new URL('./mcp-bridge.js', import.meta.url))

// Only inspect local declarations. Do not start a CLI, call a model, or send
// any command, credential or endpoint from the native config to the WebView.
function inventory(provider, cwd, runtime, home) {
  const spec = DESKTOP.mcp.native[provider]
  if (!spec) return []
  const root = provider === 'codex' ? runtime?.homePath || runtime?.env?.CODEX_HOME || process.env.CODEX_HOME
    : provider === 'grok' ? runtime?.env?.GROK_HOME || process.env.GROK_HOME : null
  const files = [root ? join(root, spec.file) : join(home, spec.home)]
  if (cwd) files.push(join(cwd, spec.project))
  const rows = new Map()
  for (const file of files) {
    try {
      const stat = statSync(file)
      if (!stat.isFile() || stat.size > DESKTOP.mcp.maxConfigBytes) continue
      const text = readFileSync(file, 'utf8')
      const config = file.endsWith('.toml') ? parse(text) : JSON.parse(text)
      for (const [name, item] of Object.entries(config.mcp_servers ?? config.mcpServers ?? {})) {
        if (!item || typeof item !== 'object') continue
        rows.set(name, { name, enabled: item.enabled !== false && !item.disabled, endpoint: endpoint(item),
          computer: provider === 'codex' && isComputerServer(name) })
      }
      if (provider === 'codex') {
        for (const [name, plugin] of Object.entries(config.plugins ?? {})) {
          if (isComputerServer(name.split('@')[0]) && plugin?.enabled) rows.set(name, { name, computer: true, enabled: true })
        }
      }
    } catch { /* Optional config files are owned by the CLI. */ }
  }
  return [...rows.values()]
}

export function workMcpInventory(provider, cwd, runtime, home = homedir()) {
  return inventory(provider, cwd, runtime, home)
}

export function nativeServices(home = homedir()) {
  return Object.keys(DESKTOP.mcp.native).flatMap(provider =>
    inventory(provider, null, null, home).map(({ name, enabled }) => ({ name, enabled, provider: providerNames[provider] })))
}

export function workMcpPlan(file, provider, cwd, runtime, home = homedir()) {
  const servers = listServers(file).filter(server => serverEnabled(server, 'work'))
  if (!servers.length) return []
  const native = inventory(provider, cwd, runtime, home)
  return workDeclarations(servers, native).map(({ key, identity }) => ({
    name: key, command: process.execPath, args: [bridge, file, identity], env: [],
  }))
}

export function withMcpOverrides(runtime, servers) {
  if (!servers.length) return runtime
  const args = [...(runtime?.args ?? [])]
  for (const { name, command, args: parameters } of servers) {
    const key = 'mcp_servers.' + name
    args.push('-c', key + '.command=' + JSON.stringify(command), '-c', key + '.args=' + JSON.stringify(parameters))
  }
  return { ...runtime, args }
}
