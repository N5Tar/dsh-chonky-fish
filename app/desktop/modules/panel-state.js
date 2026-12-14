/** 桌面面板和首次设置共用一条写入队列。每次比较磁盘上的版本，导入完成后也能识别旧页面。 */
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { normalizeProfileDirectory } from '../../../core/modules/persona/profile-directory.js'
import { platform } from '../../shared/platform/index.js'

const rejectWrite = (code, status = 409) => Object.assign(new Error(code), { code, status, outcome: 'not_applied' })

async function readSaved(path) {
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'))
    if (!saved?.state || typeof saved.state !== 'object' || Array.isArray(saved.state)) throw new Error('INVALID_PANEL_STATE')
    return { ...saved, generation: Number.isSafeInteger(saved.generation) && saved.generation >= 0 ? saved.generation : 0 }
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function publish(path, payload) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  let file, renamed = false
  try {
    await mkdir(dirname(path), { recursive: true })
    file = await open(temporary, 'wx', 0o600)
    await file.writeFile(JSON.stringify(payload), 'utf8')
    await file.sync()
    await file.close()
    await rename(temporary, path)
    renamed = true
    await platform.syncDirectory(dirname(path))
  } catch (error) {
    if (!renamed) error.outcome = 'not_applied'
    throw error
  } finally {
    if (file && !renamed) {
      await file.close().catch(() => {})
      await unlink(temporary).catch(() => {})
    }
  }
}

async function readPayload(request, limit) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size <= limit) chunks.push(chunk)
  }
  if (size > limit) throw rejectWrite('STATE_TOO_LARGE', 413)
  let payload
  try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw rejectWrite('INVALID_JSON', 400) }
  if (!payload?.state || typeof payload.state !== 'object' || Array.isArray(payload.state)) throw rejectWrite('INVALID_PANEL_STATE', 400)
  return payload
}

export function statePlugin({ resources, hostMode, route, isActive }) {
  const path = resources.paths.state
  let writes = Promise.resolve()
  let closed = false

  async function read() {
    await writes
    if (closed) throw rejectWrite('STATE_CLOSED')
    return resources.withMigrationRead(() => readSaved(path))
  }

  async function write(expectedGeneration, update) {
    if (closed) throw rejectWrite('STATE_CLOSED')
    if (hostMode.readOnly) throw rejectWrite('STATE_HOSTED_BY_DSH')
    // 入队时即取得迁移写入资格，确保导入会等到已受理的保存全部落盘。
    const pending = resources.withMigrationWrite(() => writes.then(async () => {
      const latest = await readSaved(path) ?? { generation: 0, state: {} }
      if ((expectedGeneration ?? 0) !== latest.generation) throw rejectWrite('STALE_TARGET')
      const payload = update(latest)
      payload.generation = latest.generation + 1
      await publish(path, payload)
      return payload
    }))
    writes = pending.catch(() => {})
    return pending
  }

  const panel = {
    async read() { return await read() ?? { generation: 0, state: {} } },
    patchIdentity({ expectedGeneration, name, prompt }) {
      return write(expectedGeneration, latest => {
        if (!isActive('companion.persona')) throw rejectWrite('HELLO_PERSONA_UNAVAILABLE')
        if (prompt !== undefined && latest.state.prompt?.trim() && latest.state.prompt !== prompt) {
          throw rejectWrite('HELLO_PERSONA_EXISTS')
        }
        return { ...latest, state: { ...latest.state, name, ...(prompt === undefined ? {} : { prompt }) } }
      })
    },
  }

  function save(payload) {
    return write(payload.generation, latest => {
      function preserve(keys) {
        for (const key of keys) {
          if (Object.hasOwn(latest.state, key)) payload.state[key] = latest.state[key]
          else delete payload.state[key]
        }
      }
      if (!isActive('companion.wallet')) preserve(['balance', 'ledger'])
      if (!isActive('companion.persona')) preserve(['profileDirectory', 'name', 'persona', 'ownerName', 'prompt'])
      else {
        try { payload.state.profileDirectory = normalizeProfileDirectory(payload.state.profileDirectory, resources.paths.personalProfile) }
        catch { throw rejectWrite('INVALID_PROFILE_DIRECTORY', 400) }
      }
      return payload
    })
  }

  route(resources.routes.state, async (request, response) => {
    function reply(status, body) {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(request.method === 'HEAD' ? undefined : JSON.stringify(body))
    }
    try {
      if (resources.isMigrationBusy()) throw rejectWrite('MIGRATION_BUSY')
      if (request.method === 'GET' || request.method === 'HEAD') return reply(200, await read() ?? {})
      if (request.method !== 'PUT' && request.method !== 'POST') return reply(405)
      if (hostMode.readOnly) return reply(409, { ok: false, error: 'STATE_HOSTED_BY_DSH', reason: hostMode.reason })
      await save(await readPayload(request, resources.limits.stateBodyBytes))
      reply(204)
    } catch (error) {
      if (error.code === 'MIGRATION_BUSY' || error.status) {
        return reply(error.status || 409, { ok: false, error: { code: error.code } })
      }
      throw error
    }
  })
  return { panel, close() { closed = true; return writes } }
}
