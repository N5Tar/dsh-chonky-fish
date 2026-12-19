/**
 * 本机 cua.json 配置的原子读写。
 * 只保存用户偏好（启停、投递模式、禁用工具、Codex 冲突策略与自定义路径），不保存任何截图或凭证。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { cuaRegistry } from '../../../core/modules/cua/registry.js'

export function readCuaConfig(file) {
  if (!file || !existsSync(file)) return cuaRegistry.normalizeConfig(null)
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return cuaRegistry.normalizeConfig(raw)
  } catch {
    return cuaRegistry.normalizeConfig(null)
  }
}

export function writeCuaConfig(file, patch = {}) {
  const current = readCuaConfig(file)
  const source = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {}
  const mergedScopes = {
    work: {
      ...current.scopes.work,
      ...(source.scopes?.work && typeof source.scopes.work === 'object' ? source.scopes.work : {}),
    },
    pet: {
      ...current.scopes.pet,
      ...(source.scopes?.pet && typeof source.scopes.pet === 'object' ? source.scopes.pet : {}),
    },
  }
  const next = cuaRegistry.normalizeConfig({
    ...current,
    ...source,
    scopes: mergedScopes,
  })
  const dir = dirname(file)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = join(dir, `.cua-${process.pid}-${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
  return next
}
