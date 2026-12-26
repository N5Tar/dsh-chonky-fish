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
  assert(configColumns.includes('remoteHost') && configColumns.includes('defaultModel') && configColumns.includes('defaultEffort'))
  const commentSyncColumns = db.prepare('PRAGMA table_info(projectTaskCommentSync)').all().map(row => row.name)
  assert(commentSyncColumns.includes('issueNumber') && commentSyncColumns.includes('nextPage'))
  const taskColumns = db.prepare('PRAGMA table_info(workTask)').all().map(row => row.name)
  assert(taskColumns.includes('remoteHost') && taskColumns.includes('remoteRef') && taskColumns.includes('activeTurnId') && taskColumns.includes('deliveryBaseline'))
  assert.equal(db.prepare("SELECT strict FROM pragma_table_list WHERE name='workTask'").get().strict, 1)
  assert.ok(DESKTOP.work.schema >= 35)
  opened.close(); opened = undefined
  const legacy = openDatabase(directory)
  legacy.db.exec("ALTER TABLE projectTaskConfig DROP COLUMN defaultModel; ALTER TABLE projectTaskConfig DROP COLUMN defaultEffort; PRAGMA user_version = 36")
  legacy.close()
  opened = openDatabase(directory)
  const migrated = opened.db.prepare('PRAGMA table_info(projectTaskConfig)').all().map(row => row.name)
  assert(migrated.includes('defaultModel') && migrated.includes('defaultEffort'),'v36 migration adds both model default columns')
  assert.equal(opened.db.prepare('PRAGMA user_version').get().user_version, DESKTOP.work.schema)
  const migratedDb = opened.db
  migratedDb.exec('DROP INDEX work_task_unique_thread')
  migratedDb.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)').run('migration-project','migration','/tmp/migration-project','1','1')
  migratedDb.prepare("INSERT INTO thread(id,projectId,provider,draft,updatedAt,memoryMode) VALUES('migration-thread','migration-project','codex','',?,'enabled')")
    .run(new Date().toISOString())
  migratedDb.prepare(`INSERT INTO workTask(id,projectId,adapter,remoteHost,remoteRef,externalId,title,status,threadId,updatedAt)
    VALUES('migration-task','migration-project','github','github.com','acme/repo','1','Legacy task','inbox','migration-thread',?)`).run(Date.now())
  migratedDb.prepare(`INSERT INTO workTask(id,projectId,adapter,remoteHost,remoteRef,externalId,title,status,threadId,updatedAt)
    VALUES('migration-task-duplicate','migration-project','github','github.com','acme/repo','2','Duplicate owner','inbox','migration-thread',?)`).run(Date.now()+1)
  migratedDb.prepare("INSERT INTO turn(id,threadId,inputId,provider,status,updatedAt,startedAt,memoryEligible) VALUES('migration-turn','migration-thread','input-legacy','codex','completed',?,?,1)")
    .run(new Date().toISOString(),new Date().toISOString())
  migratedDb.prepare("INSERT INTO memoryStage1(threadId,status,sourceTurnId,sourceUpdatedAt,rawMemory) VALUES('migration-thread','succeeded','migration-turn',?,'legacy memory')")
    .run(new Date().toISOString())
  migratedDb.exec('PRAGMA user_version=37')
  opened.close(); opened = undefined
  opened = openDatabase(directory)
  assert.equal(opened.db.prepare('SELECT memoryMode FROM thread WHERE id=?').get('migration-thread').memoryMode,'disabled',
    'v39 migration disables memory for existing task-bound sessions')
  assert.equal(opened.db.prepare('SELECT memoryEligible FROM turn WHERE id=?').get('migration-turn').memoryEligible,0,
    'old completed task turns stay ineligible after a session opt-in')
  assert.equal(opened.db.prepare('SELECT count(*) count FROM memoryStage1 WHERE threadId=?').get('migration-thread').count,0,
    'historical task-session memory staging is removed')
  opened.db.prepare("UPDATE thread SET memoryMode='enabled' WHERE id='migration-thread'").run()
  assert.equal(opened.db.prepare('SELECT memoryEligible FROM turn WHERE id=?').get('migration-turn').memoryEligible,0)
  assert.equal(opened.db.prepare('PRAGMA user_version').get().user_version, DESKTOP.work.schema)
  assert.equal(opened.db.prepare("SELECT count(*) count FROM sqlite_schema WHERE name='work_task_unique_thread'").get().count,1)
  assert.equal(opened.db.prepare("SELECT threadId FROM workTask WHERE id='migration-task'").get().threadId,null,
    'older duplicate thread owner is detached before the v39 unique index is added')
  assert.equal(opened.db.prepare("SELECT threadId FROM workTask WHERE id='migration-task-duplicate'").get().threadId,'migration-thread')
  console.log('work task schema tests passed')
} finally {
  opened?.close()
  rmSync(directory, { recursive: true, force: true })
}
