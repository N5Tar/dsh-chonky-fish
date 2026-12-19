/**
 * 工作台 Cua 桥接计划生成器。
 * 复用 core/modules/cua 策略算法与 work/mcp.js 的原生清单探测，防止与 Codex 原生 Computer Use 冲突。
 */
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { cuaRegistry } from '../../../core/modules/cua/registry.js'
import { readCuaConfig } from '../../shared/cua/store.js'
import { resolveCuaBinary } from '../../shared/cua/driver.js'
import { workMcpInventory } from './mcp.js'

const bridge = fileURLToPath(new URL('./cua-bridge.js', import.meta.url))

export function workCuaPlan(cuaFile, provider, cwd, runtime, home = homedir(), options = {}) {
  if (!cuaFile) return []
  const config = readCuaConfig(cuaFile)
  const binary = resolveCuaBinary(config, { home, ...options })
  const nativeInventory = provider === 'codex'
    ? (options.nativeInventory ?? workMcpInventory(provider, cwd, runtime, home))
    : []
  const decision = cuaRegistry.resolveWorkAttachment({
    config,
    provider,
    nativeInventory,
    binaryAvailable: binary.found,
  })
  if (!decision.attach) return []
  return [{
    name: DESKTOP.cua.serverName,
    command: process.execPath,
    args: [bridge, cuaFile],
    env: [],
  }]
}
