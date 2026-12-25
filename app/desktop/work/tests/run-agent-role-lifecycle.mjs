import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultAgentRoles } from '../algorithms/agent-routing.js'
import { providerRuntime } from '../provider-runtime.js'
import { openWorkspace } from '../store.js'

test('agent role defaults seed once; deleting the full roster persists until explicit restore', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-agent-role-lifecycle-')))
  const directory = join(root, 'work')
  mkdirSync(directory)
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))

  const runtime = providerRuntime(directory, () => false)
  const runner = {
    ...runtime,
    notices: () => false,
    inspect(id) { return { ...runtime.inspect(id), available: true, reason: '', modelsStatus: 'ready' } },
    releaseInstance() {},
  }
  let workspace = openWorkspace({ runner, directory, protectedRoots: [] })
  t.after(async () => { await workspace?.close(); runtime.close?.() })

  const roles = (action, body = {}) => {
    const result = workspace.handle({ requestId: randomUUID(), type: 'agentRoles', input: { action, ...body } })
    assert.equal(result.ok, true, result.error)
    return result.data
  }

  const defaults = defaultAgentRoles.map(role => role.id).sort()
  assert.deepEqual(roles('read').roles.map(role => role.id), defaults, 'a new database starts with all four defaults')

  for (const id of defaults) {
    roles('delete', { id })
    assert.equal(roles('read').roles.some(role => role.id === id), false, `${id} can be deleted through the RPC`)
  }
  assert.deepEqual(roles('read').roles, [], 'the final preset can be deleted')
  assert.deepEqual(roles('read').roles, [], 'ordinary reads do not recreate deleted presets')

  await workspace.close()
  workspace = openWorkspace({ runner, directory, protectedRoots: [] })
  assert.deepEqual(roles('read').roles, [], 'restarting the workspace does not recreate deleted presets')

  const restored = roles('reset').roles
  assert.deepEqual(restored.map(role => role.id), defaults, 'explicit restore recreates all four defaults')
  assert.ok(restored.every(role => role.providerId === '' && role.model === '' && role.effort === ''))
})
