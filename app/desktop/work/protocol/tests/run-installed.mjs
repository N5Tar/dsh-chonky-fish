// Opt-in compatibility probe for the real macOS applications. Never start a
// user thread, send a prompt, print an account identifier, or trigger login.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { installation, launchCli } from '../../cli.js'
import { listModels } from '../../models.js'
import { initializeCodex } from '../codex.js'
import { Connection } from '../rpc.js'
import { DESKTOP } from '../../../../../core/contracts/spec.js'

for (const provider of ['codex', 'agy']) {
  test(provider + ' uses the local CLI login and accepts a handshake without starting a session', async t => {
    if (!installation(provider).available) return t.skip('No supported signed ' + provider + ' installation')
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'cf-local-handshake-')))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const cli = launchCli(provider, cwd)
    const { child } = cli
    t.after(() => cli.close())
    assert(child.pid)
    const methods = []
    const allowed = provider === 'codex' ? ['initialize', 'initialized', 'account/read'] : ['initialize']
    const write = child.stdin.write.bind(child.stdin)
    child.stdin.write = (line, callback) => {
      const { method } = JSON.parse(line)
      if (allowed[methods.length] !== method) throw new Error('Unexpected request')
      methods.push(method)
      return write(line, callback)
    }
    const result = await new Connection({ provider, child, cwd }).run(async rpc => {
      if (provider === 'codex') {
        await initializeCodex(rpc)
        const { account } = await rpc.setup('account/read', { refreshToken: false })
        return { status: 'completed', loggedIn: ['chatgpt', 'apiKey'].includes(account?.type) }
      }
      const hello = await rpc.setup('initialize', {
        protocolVersion: 1, clientInfo: { name: 'chonkyfish_work', version: '1.0.0' },
        clientCapabilities: { session: { notices: {}, compaction: {} } },
      })
      assert.equal(hello.protocolVersion, 1)
      assert(hello.agentCapabilities)
      return { status: 'completed' }
    })
    assert.equal(result.status, 'completed', result.error)
    assert.deepEqual(methods, allowed)
    await cli.close()
    const check = spawnSync(child.spawnfile, provider === 'codex' ? ['login', 'status'] : ['login', '--status'],
      { cwd, stdio: 'ignore', timeout: DESKTOP.work.setupTimeoutMs })
    assert(!check.error && [0, 1].includes(check.status))
    if (provider === 'codex') assert.equal(result.loggedIn, check.status === 0)
    t.diagnostic(check.status === 0 ? 'Local CLI reports signed in' : 'Local CLI reports signed out')
    if (check.status === 0) {
      const models = await listModels(provider)
      assert(models.length > 0 && models.length <= DESKTOP.work.maxModelsPerProvider)
      assert.equal(new Set(models.map(item => item.id)).size, models.length)
      t.diagnostic('Visible models: ' + models.length)
    }
  })
}
