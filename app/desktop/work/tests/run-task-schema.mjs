import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../database.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const directory = mkdtempSync(join(tmpdir(), 'chonkyfish-task-schema-'))
let opened
try {
  opened = openDatabase(directory)
  const { db } = opened
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, DESKTOP.work.schema)
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name))
  assert(tables.has('projectTaskConfig'))
  assert(tables.has('workTask'))
  assert(tables.has('workTaskComment'))
  assert(tables.has('projectTaskCommentSync'))
  const configColumns = db.prepare('PRAGMA table_info(projectTaskConfig)').all().map(row => row.name)
  assert(configColumns.includes('remoteHost'))
  const commentSyncColumns = db.prepare('PRAGMA table_info(projectTaskCommentSync)').all().map(row => row.name)
  assert(commentSyncColumns.includes('issueNumber') && commentSyncColumns.includes('nextPage'))
  const taskColumns = db.prepare('PRAGMA table_info(workTask)').all().map(row => row.name)
  assert(taskColumns.includes('remoteHost') && taskColumns.includes('remoteRef') && taskColumns.includes('activeTurnId') && taskColumns.includes('deliveryBaseline'))
  assert.equal(db.prepare("SELECT strict FROM pragma_table_list WHERE name='workTask'").get().strict, 1)
  assert.ok(DESKTOP.work.schema >= 35)
  console.log('work task schema tests passed')
} finally {
  opened?.close()
  rmSync(directory, { recursive: true, force: true })
}
