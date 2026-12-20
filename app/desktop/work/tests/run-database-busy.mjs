import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { openDatabase } from '../database.js'

if (!isMainThread) {
  // Hold a real shared lock until the writer asks us to release it. A timer
  // on the writer's thread cannot run while DatabaseSync is inside COMMIT.
  const reader = new DatabaseSync(workerData, { readOnly: true })
  reader.exec('BEGIN')
  parentPort.postMessage(reader.prepare('SELECT revision FROM settings').get().revision)
  parentPort.once('message', ms => setTimeout(() => {
    reader.exec('COMMIT')
    reader.close()
  }, ms))
}

async function fixture(t) {
  const temp = realpathSync(tmpdir())
  const directory = mkdtempSync(join(temp, 'cf-work-db-reader-'))
  let store, reader
  t.after(async () => {
    await reader?.terminate()
    store?.close()
    assert.equal(dirname(directory), temp)
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  store = openDatabase(directory)
  const { db } = store
  const timeout = db.prepare('PRAGMA busy_timeout').get().timeout
  t.diagnostic('SQLite busy timeout ' + timeout + ' ms')
  const file = join(directory, DESKTOP.files.workDirectory, DESKTOP.files.workStore)
  reader = new Worker(new URL(import.meta.url), { workerData: file })
  const [revision] = await once(reader, 'message')
  const state = () => ({ ...db.prepare('SELECT revision, noticeLevel FROM settings').get() })
  assert.deepEqual(state(), { revision, noticeLevel: 'off' })
  return { ...store, reader, revision, state, timeout }
}

if (isMainThread) test('a short concurrent read delays commit without repeating the write callback', async t => {
  const { db, reader, transaction, revision, state } = await fixture(t)
  let writes = 0
  const releaseAfter = 120
  const start = performance.now()
  const result = transaction(() => {
    writes++
    db.exec("UPDATE settings SET noticeLevel = 'on'")
    reader.postMessage(releaseAfter)
    return 'saved'
  })
  const elapsed = Math.round(performance.now() - start)
  t.diagnostic('Commit with a ' + releaseAfter + ' ms reader took ' + elapsed + ' ms')
  assert.ok(elapsed >= releaseAfter - 10)
  assert.equal(result, 'saved')
  assert.equal(writes, 1)
  assert.deepEqual(state(), { revision: revision + 1, noticeLevel: 'on' })
})

if (isMainThread) test('a persistent read still returns SQLITE_BUSY and rolls back without replay', async t => {
  const { db, transaction, revision, state, timeout } = await fixture(t)
  assert.ok(timeout > 0 && timeout <= 1500)
  let writes = 0
  const start = performance.now()
  assert.throws(() => transaction(() => {
    writes++
    db.exec("UPDATE settings SET noticeLevel = 'on'")
  }), { errcode: 5 })
  const elapsed = Math.round(performance.now() - start)
  t.diagnostic('Persistent reader returned SQLITE_BUSY after ' + elapsed + ' ms')
  assert.ok(elapsed >= timeout - 100)
  assert.equal(writes, 1)
  assert.equal(db.isTransaction, false)
  assert.deepEqual(state(), { revision, noticeLevel: 'off' })
})
