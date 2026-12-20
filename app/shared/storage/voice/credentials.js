import { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

const regions = new Set(['cn-beijing', 'ap-southeast-1'])
const fail = code => Object.assign(new Error(code), { code })

/** Host-only credentials, outside config.json and the migration export allowlist. */
export function createVoiceCredentials({ path, env = process.env } = {}) {
  function read() {
    if (!path) return {}
    try {
      const value = JSON.parse(readFileSync(path, 'utf8'))
      if (value?.version !== 1 || !value.keys || typeof value.keys !== 'object' || Array.isArray(value.keys)) throw fail('VOICE_CREDENTIAL_STORE_UNAVAILABLE')
      return value.keys
    } catch (error) {
      if (error.code === 'ENOENT') return {}
      throw fail('VOICE_CREDENTIAL_STORE_UNAVAILABLE')
    }
  }
  function get(region) {
    if (!regions.has(region)) return null
    const saved = read()[region]
    return typeof saved === 'string' && saved.trim() ? saved : typeof env.DASHSCOPE_API_KEY === 'string' ? env.DASHSCOPE_API_KEY.trim() || null : null
  }
  return {
    get,
    inspect(region) {
      try { return { configured: Boolean(get(region)), source: read()[region] ? 'local' : env.DASHSCOPE_API_KEY?.trim() ? 'environment' : null } }
      catch { return { configured: false, source: null, error: 'VOICE_CREDENTIAL_STORE_UNAVAILABLE' } }
    },
    save({ region, apiKey }) {
      if (!regions.has(region) || typeof apiKey !== 'string' || !/^sk-[A-Za-z0-9_-]{8,1020}$/.test(apiKey.trim())) throw fail('VOICE_CREDENTIAL_INVALID')
      if (!path) throw fail('VOICE_CREDENTIAL_STORE_UNAVAILABLE')
      const keys = { ...read(), [region]: apiKey.trim() }
      const temporary = `${path}.${randomUUID()}.tmp`
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        writeFileSync(temporary, JSON.stringify({ version: 1, keys }) + '\n', { mode: 0o600, flag: 'wx' })
        renameSync(temporary, path)
      } catch { throw fail('VOICE_CREDENTIAL_STORE_UNAVAILABLE') }
      finally { rmSync(temporary, { force: true }) }
      return { configured: true, source: 'local' }
    },
  }
}
