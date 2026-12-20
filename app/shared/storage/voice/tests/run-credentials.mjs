import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createVoiceCredentials } from '../credentials.js'

const root = mkdtempSync(join(tmpdir(), 'fish-voice-credentials-'))
try {
  const path = join(root, 'credentials.json')
  const store = createVoiceCredentials({ path, env: {} })
  assert.deepEqual(store.inspect('cn-beijing'), { configured: false, source: null })
  const key = 'sk-local-test-only-123456789'
  const status = store.save({ region: 'cn-beijing', apiKey: ` ${key} ` })
  assert.deepEqual(status, { configured: true, source: 'local' })
  assert(!JSON.stringify(status).includes(key))
  assert.equal(store.get('cn-beijing'), key)
  assert.equal(store.get('ap-southeast-1'), null, 'keys never cross regions')
  const restart = createVoiceCredentials({ path, env: { DASHSCOPE_API_KEY: 'sk-environment-test-only' } })
  assert.equal(restart.get('cn-beijing'), key, 'local key survives a Host restart and takes precedence')
  assert.equal(restart.get('ap-southeast-1'), 'sk-environment-test-only')
  restart.save({ region: 'ap-southeast-1', apiKey: 'sk-singapore-test-only' })
  assert.equal(restart.get('cn-beijing'), key)
  assert.equal(restart.get('ap-southeast-1'), 'sk-singapore-test-only')
  for (const value of [{ region: 'cn-beijing', apiKey: 'bad-key' }, { region: 'https://evil', apiKey: key }, { region: 'cn-beijing', apiKey: key + '\r\nInjected: header' }]) {
    assert.throws(() => store.save(value), { code: 'VOICE_CREDENTIAL_INVALID' })
  }
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).keys['cn-beijing'], key)
  assert.deepEqual(readdirSync(root), ['credentials.json'], 'atomic writes leave no secret temporary files')
  writeFileSync(path, '{broken')
  assert.deepEqual(store.inspect('cn-beijing'), { configured: false, source: null, error: 'VOICE_CREDENTIAL_STORE_UNAVAILABLE' })
  assert.throws(() => store.save({ region: 'cn-beijing', apiKey: key }), { code: 'VOICE_CREDENTIAL_STORE_UNAVAILABLE' })
  console.log('Voice credentials: persistence, region isolation, redacted status, input validation and corruption handling passed')
} finally { rmSync(root, { recursive: true, force: true }) }
