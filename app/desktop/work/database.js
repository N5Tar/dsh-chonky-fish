import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { defaultAgentRoles } from './algorithms/agent-routing.js'
import { viewedImagePath } from './algorithms/step.js'
import { issueVisuals } from './issue-visuals.js'
import { acquireDesktopLock } from '../plugin-host.js'
import { requireWindowsPrivateDirectory, requireWindowsPrivateFile } from '../../shared/platform/windows-work-security.js'

export class WorkError extends Error {}
export function reject(message, code) {
  const error = new WorkError(message)
  if (typeof code === 'string' && code) error.code = code
  throw error
}
export const locked = "('starting','running','waiting','cancelling','background')"
export const now = () => new Date().toISOString()

export function openDatabase(directory) {
  if (!lstatSync(directory).isDirectory()) reject('工作目录不可用。')
  const data = join(directory, DESKTOP.files.workDirectory)
  if (process.platform === 'win32') requireWindowsPrivateDirectory(data, { create: true })
  else {
    mkdirSync(data, { recursive: true, mode: 0o700 })
    const folder = lstatSync(data)
    if (!folder.isDirectory() || folder.uid !== process.getuid() || folder.mode & 0o077) reject('工作目录不可用。')
  }
  for (const name of [DESKTOP.files.workStore, DESKTOP.files.pluginLock]) {
    const path = join(data, name)
    if (process.platform === 'win32') {
      for (const suffix of ['', '-journal', '-wal', '-shm']) {
        if (lstatSync(path + suffix, { throwIfNoEntry: false })) requireWindowsPrivateFile(path + suffix)
      }
    } else if (existsSync(path)) {
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.nlink !== 1) reject('工作记录不可用。')
    }
  }
  // Only one work host can schedule turns against this database.
  const release = acquireDesktopLock(data)
  let db
  function close() { try { db?.close() } finally { release() } }
  function transaction(action) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec('UPDATE settings SET revision = revision + 1')
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  try {
    db = new DatabaseSync(join(data, DESKTOP.files.workStore))
    // Let short-lived readers finish before COMMIT needs an exclusive lock.
    // SQLite waits on the lock without replaying any transaction callbacks.
    db.exec('PRAGMA busy_timeout = 1500')
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = OFF; PRAGMA secure_delete = ON; BEGIN IMMEDIATE')
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (version > DESKTOP.work.schema || version < 0) reject('工作库版本不兼容。')
    if (version === 0) db.exec(`
      CREATE TABLE project(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT UNIQUE NOT NULL,
        device TEXT NOT NULL, inode TEXT NOT NULL, UNIQUE(device, inode)
      ) STRICT;
      CREATE TABLE thread(
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        draft TEXT NOT NULL DEFAULT '', updatedAt TEXT NOT NULL
      ) STRICT;
    `)
    if (version < 2) db.exec(`
      ALTER TABLE thread ADD COLUMN title TEXT NOT NULL DEFAULT '';
      ALTER TABLE thread ADD COLUMN sessionId TEXT;
      ALTER TABLE thread ADD COLUMN accountKey TEXT;
      ALTER TABLE thread ADD COLUMN model TEXT NOT NULL DEFAULT '';
      ALTER TABLE thread ADD COLUMN turnId TEXT;
      CREATE TABLE settings(revision INTEGER NOT NULL, noticeLevel TEXT NOT NULL) STRICT;
      INSERT INTO settings VALUES(0, 'off');
      CREATE TABLE turn(
        id TEXT PRIMARY KEY, threadId TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
        inputId TEXT NOT NULL UNIQUE, status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '',
        pid INTEGER, updatedAt TEXT NOT NULL
      ) STRICT;
      CREATE INDEX turn_lock ON turn(status,threadId);
      CREATE TABLE message(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, threadId TEXT NOT NULL,
        turnId TEXT NOT NULL REFERENCES turn(id) ON DELETE CASCADE,
        role TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL
      ) STRICT;
      CREATE INDEX timeline ON message(threadId,seq);
      CREATE INDEX by_turn ON message(turnId,role);
      CREATE TABLE pending(
        id TEXT PRIMARY KEY, turnId TEXT NOT NULL REFERENCES turn(id) ON DELETE CASCADE, body TEXT NOT NULL
      ) STRICT;
    `)
    if (version < 4) {
      // Previous CLI session IDs belonged to private homes. They must never
      // select a session in the user's local CLI or trigger replay of old text.
      if (version >= 2) {
        const linked = db.prepare(`SELECT t.id,t.turnId FROM thread t
          JOIN turn ON turn.id=t.turnId AND turn.threadId=t.id WHERE t.sessionId IS NOT NULL`).all()
        const note = db.prepare(`INSERT INTO message(id,threadId,turnId,role,title,text,status)
          VALUES(?,?,?,'system','','工作台已改用本机 CLI 登录。旧消息仅供查看，下一条消息会开启新的 CLI 上下文。','')`)
        for (const row of linked) note.run(randomUUID(), row.id, row.turnId)
        db.exec(`
          UPDATE thread SET sessionId=NULL,accountKey=NULL,model='';
          UPDATE turn SET error='上次未能连接执行器。再次发送会使用本机 CLI 登录。'
            WHERE status='failed' AND error IN (
              '执行器尚未登录或登录已失效，请在对应的隔离环境中登录。',
              '无法确认当前 Codex 账号与原线程一致，请使用原账号重新登录。',
              '无法验证或启动隔离执行器。'
            );
          DROP TABLE IF EXISTS retire;
        `)
      }
      if (version === 3) db.exec('ALTER TABLE thread DROP COLUMN legacyProvider')
    }
    if (version < 5) db.exec(`
      ALTER TABLE thread ADD COLUMN effort TEXT NOT NULL DEFAULT ''
        CHECK(effort='' OR (provider='codex' AND model!=''));
    `)
    if (version < 6) db.exec(`
      ALTER TABLE turn ADD COLUMN provider TEXT;
      UPDATE turn SET provider=(SELECT provider FROM thread WHERE id=turn.threadId);
      CREATE TABLE providerSession(
        threadId TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        sessionId TEXT NOT NULL, accountKey TEXT, seenSeq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(threadId,provider)
      ) STRICT;
      INSERT INTO providerSession(threadId,provider,sessionId,accountKey,seenSeq)
        SELECT id,provider,sessionId,accountKey,coalesce((SELECT max(seq) FROM message WHERE threadId=thread.id),0)
        FROM thread WHERE sessionId IS NOT NULL;
      ALTER TABLE thread DROP COLUMN sessionId;
      ALTER TABLE thread DROP COLUMN accountKey;
    `)
    // Pre-v7 CLI history contains the workbench's old tool restrictions. Start
    // clean on the next explicit send, retaining local history.
    if (version < 7) db.exec("UPDATE providerSession SET sessionId='',seenSeq=0")
    // Pre-v8 steps may only have a title. Never infer historical tool output.
    if (version < 8) db.exec(`
      CREATE TABLE IF NOT EXISTS stepInfo(
        messageId TEXT PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, summary TEXT NOT NULL, startedAt INTEGER NOT NULL,
        exitCode INTEGER, durationMs INTEGER
      ) STRICT;
    `)
    if (version < 9) db.exec(`
      CREATE TABLE IF NOT EXISTS agentThread(
        messageId TEXT PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
        nativeTurnId TEXT, childId TEXT NOT NULL, revision INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agentItem(
        seq INTEGER PRIMARY KEY, messageId TEXT NOT NULL REFERENCES agentThread(messageId) ON DELETE CASCADE,
        itemKey TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(messageId,itemKey)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS agent_timeline ON agentItem(messageId,seq);
    `)
    if (version < 10) db.exec(`
      CREATE TABLE IF NOT EXISTS checkout(
        threadId TEXT PRIMARY KEY REFERENCES thread(id) ON DELETE CASCADE,
        id TEXT UNIQUE NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('local','worktree')),
        branch TEXT NOT NULL, isRemote INTEGER NOT NULL, startFromOrigin INTEGER NOT NULL,
        path TEXT, device TEXT, inode TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS checkout_path ON checkout(path);
    `)
    // A missing directory alone must never authorize recreating a worktree.
    if (version < 11 && !db.prepare('PRAGMA table_info(checkout)').all().some(c => c.name === 'cleaned')) {
      db.exec('ALTER TABLE checkout ADD COLUMN cleaned INTEGER NOT NULL DEFAULT 0 CHECK(cleaned IN (0,1))')
    }
    // Settlement is an explicit conversation choice, independent of a turn's outcome.
    if (version < 12 && !db.prepare('PRAGMA table_info(thread)').all().some(c => c.name === 'settledAt')) {
      db.exec('ALTER TABLE thread ADD COLUMN settledAt TEXT')
    }
    if (version < 13) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS followUp(
          seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,
          threadId TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
          turnId TEXT NOT NULL REFERENCES turn(id) ON DELETE CASCADE,
          text TEXT NOT NULL, savedDraft TEXT, state TEXT NOT NULL CHECK(state IN ('queued','steering','held','unconfirmed'))
        ) STRICT;
        CREATE INDEX IF NOT EXISTS followUp_thread ON followUp(threadId,seq);
      `)
      if (!db.prepare('PRAGMA table_info(settings)').all().some(c => c.name === 'followUpMode')) {
        db.exec("ALTER TABLE settings ADD COLUMN followUpMode TEXT NOT NULL DEFAULT 'steer'")
      }
    }
    if (version < 14) {
      // updatedAt changes during approvals. Old turns have no reliable start time.
      if (!db.prepare('PRAGMA table_info(turn)').all().some(c => c.name === 'startedAt')) {
        db.exec('ALTER TABLE turn ADD COLUMN startedAt TEXT')
      }
      const columns = db.prepare('PRAGMA table_info(message)').all().map(c => c.name)
      if (!columns.includes('steeredAt')) db.exec('ALTER TABLE message ADD COLUMN steeredAt TEXT')
      if (!columns.includes('phase')) db.exec('ALTER TABLE message ADD COLUMN phase TEXT')
    }
    if (version < 15 && !db.prepare('PRAGMA table_info(stepInfo)').all().some(c => c.name === 'viewedImagePath')) {
      db.exec('ALTER TABLE stepInfo ADD COLUMN viewedImagePath TEXT')
      // Before v15, only Codex imageView had a dedicated, path-only label.
      // Never grant external access based on general tool summaries or prose.
      const prior = db.prepare(`SELECT s.messageId,s.summary FROM stepInfo s JOIN message m ON m.id=s.messageId
        JOIN turn t ON t.id=m.turnId WHERE t.provider='codex' AND s.kind='read' AND m.title='查看图片'`)
      const save = db.prepare('UPDATE stepInfo SET viewedImagePath=? WHERE messageId=?')
      for (const { messageId, summary } of prior.iterate()) {
        const path = viewedImagePath(summary, DESKTOP.work)
        if (path) save.run(path, messageId)
      }
    }
    if (version < 16) {
      if (!db.prepare('PRAGMA table_info(settings)').all().some(c => c.name === 'providerRefreshSeconds')) {
        db.exec('ALTER TABLE settings ADD COLUMN providerRefreshSeconds INTEGER NOT NULL DEFAULT 0')
      }
      for (const table of ['thread', 'turn']) {
        if (!db.prepare('PRAGMA table_info(' + table + ')').all().some(c => c.name === 'instanceId')) {
          db.exec('ALTER TABLE ' + table + ' ADD COLUMN instanceId TEXT')
        }
      }
      // Keep the concrete driver constraints on turns/threads. A native session
      // belongs to one instance of that driver, even inside a shared account.
      db.exec(`CREATE TABLE instanceSession(
        threadId TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
        provider TEXT NOT NULL, sessionId TEXT NOT NULL, accountKey TEXT, seenSeq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(threadId,provider)
      ) STRICT;
      INSERT INTO instanceSession SELECT threadId,provider,sessionId,accountKey,seenSeq FROM providerSession;
      DROP TABLE providerSession;
      ALTER TABLE instanceSession RENAME TO providerSession;
      CREATE TABLE IF NOT EXISTS workProvider(id TEXT PRIMARY KEY, config TEXT NOT NULL, secrets BLOB) STRICT;
      CREATE TABLE IF NOT EXISTS providerOverride(
        projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE, provider TEXT NOT NULL,
        enabled INTEGER NOT NULL, PRIMARY KEY(projectId,provider)
      ) STRICT;`)
    }
    if (version < 17) db.exec(`
      CREATE TABLE IF NOT EXISTS contextUsage(
        threadId TEXT PRIMARY KEY REFERENCES thread(id) ON DELETE CASCADE,
        provider TEXT NOT NULL, model TEXT NOT NULL, used INTEGER NOT NULL, size INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS textGenerator(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, endpoint TEXT NOT NULL,
        secret BLOB, models TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS textTask(task TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL) STRICT;
    `)
    if (version < 19) db.exec('CREATE TABLE IF NOT EXISTS usagePreferences(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL) STRICT')
    // The request boundary checks the current registry. A stored driver ID is history,
    // including IDs of plugins that are no longer installed. Remove the old closed list
    // while preserving rowids (timeline order), child references and secondary indexes.
    if (version > 0 && version < 23) {
      for (const table of ['thread', 'turn']) {
        const { sql } = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table)
        const indices = db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table)
        const expanded = sql.replace(/\s+CHECK\s*\(\s*provider\s+IN\s*\([^)]+\)\s*\)/i, '')
        if (expanded === sql) continue
        db.exec(expanded.replace(/^CREATE TABLE [^(]+/, 'CREATE TABLE expanded'))
        const columns = db.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name).join(',')
        db.exec('INSERT INTO expanded(rowid,' + columns + ') SELECT rowid,* FROM ' + table)
        db.exec('DROP TABLE ' + table + '; ALTER TABLE expanded RENAME TO ' + table)
        for (const index of indices) db.exec(index.sql)
      }
      if (db.prepare('PRAGMA foreign_key_check').get()) reject('工作库迁移后引用异常。')
    }
    if (version < 20) db.exec(`
      CREATE TABLE IF NOT EXISTS threadFork(
        threadId TEXT PRIMARY KEY REFERENCES thread(id) ON DELETE CASCADE,
        sourceThreadId TEXT NOT NULL, rootThreadId TEXT NOT NULL, turnId TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS forkHistory(
        threadId TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
        turnId TEXT NOT NULL REFERENCES turn(id) ON DELETE CASCADE,
        PRIMARY KEY(threadId,turnId)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS inherited_turn ON forkHistory(turnId);
      CREATE TABLE IF NOT EXISTS nativeTurn(
        turnId TEXT PRIMARY KEY REFERENCES turn(id) ON DELETE CASCADE,
        sessionId TEXT NOT NULL, nativeId TEXT NOT NULL, accountKey TEXT, cwd TEXT NOT NULL
      ) STRICT;
    `)
    // Existing native sessions already have a model. Seed the local selection
    // so the first resume after upgrading does not configure it again.
    if (version < 21 && !db.prepare('PRAGMA table_info(providerSession)').all().some(c => c.name === 'appliedModel')) db.exec(`
      ALTER TABLE providerSession ADD COLUMN appliedModel TEXT NOT NULL DEFAULT '';
      UPDATE providerSession SET appliedModel=t.model FROM thread t
      WHERE t.id=providerSession.threadId AND coalesce(t.instanceId,t.provider)=providerSession.provider
        AND providerSession.sessionId<>'';
    `)
    // Only a live adapter can suggest retrying a completed turn. Never infer status from stored prose.
    if (version < 23 && !db.prepare('PRAGMA table_info(turn)').all().some(c => c.name === 'retrySuggested')) {
      db.exec('ALTER TABLE turn ADD COLUMN retrySuggested INTEGER NOT NULL DEFAULT 0')
    }
    if (version < 24) {
      // A thread's current picker cannot tell us which model produced a past reply.
      const columns = new Set(db.prepare('PRAGMA table_info(turn)').all().map(c => c.name))
      if (!columns.has('selectedModel')) db.exec('ALTER TABLE turn ADD COLUMN selectedModel TEXT')
      if (!columns.has('forkHandoffFrom')) db.exec('ALTER TABLE turn ADD COLUMN forkHandoffFrom TEXT')
    }
    if (version < 25) {
      const columns = new Set(db.prepare('PRAGMA table_info(project)').all().map(c => c.name))
      if (!columns.has('scratch')) db.exec('ALTER TABLE project ADD COLUMN scratch INTEGER NOT NULL DEFAULT 0')
      if (!columns.has('pinned')) db.exec('ALTER TABLE project ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_scratch_project ON project(scratch) WHERE scratch=1')
    }
    if (version < 26 && !db.prepare('PRAGMA table_info(stepInfo)').all().some(c => c.name === 'appId')) {
      db.exec('ALTER TABLE stepInfo ADD COLUMN appId TEXT')
    }
    if (version < 27) {
      // A delayed draft must never resolve to a different issue after deletion.
      db.exec(`
        CREATE TABLE IF NOT EXISTS issue(
          id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, createdAt TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS issueThread(
          threadId TEXT PRIMARY KEY REFERENCES thread(id) ON DELETE CASCADE,
          issueId INTEGER NOT NULL REFERENCES issue(id) ON DELETE CASCADE
        ) STRICT;
        CREATE INDEX IF NOT EXISTS issue_threads ON issueThread(issueId);
        CREATE TABLE IF NOT EXISTS issueNote(
          id INTEGER PRIMARY KEY AUTOINCREMENT, issueId INTEGER NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
          threadId TEXT REFERENCES thread(id) ON DELETE SET NULL,
          messageId TEXT REFERENCES message(id) ON DELETE SET NULL,
          kind TEXT NOT NULL CHECK(kind IN ('answer','selection')), text TEXT NOT NULL, createdAt TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS issue_notes ON issueNote(issueId, id);
        CREATE INDEX IF NOT EXISTS issue_source_thread ON issueNote(threadId);
        CREATE INDEX IF NOT EXISTS issue_source_message ON issueNote(messageId);
      `)
    }
    // Older queues stored the body alongside the draft. The draft itself
    // already carries the stable issue ID, including for retries and steers.
    if (version < 29) {
      for (const table of ['turn', 'followUp']) {
        if (db.prepare('PRAGMA table_info(' + table + ')').all().some(c => c.name === 'issueSnapshot')) {
          db.exec('ALTER TABLE ' + table + ' DROP COLUMN issueSnapshot')
        }
      }
    }
    // Only new completions should light up the inbox after an upgrade.
    if (version < 28 && !db.prepare('PRAGMA table_info(thread)').all().some(c => c.name === 'unread')) {
      db.exec('ALTER TABLE thread ADD COLUMN unread INTEGER NOT NULL DEFAULT 0')
    }
    if (version < 29 && !db.prepare('PRAGMA table_info(issueNote)').all().some(c => c.name === 'visuals')) {
      db.exec('ALTER TABLE issueNote ADD COLUMN visuals TEXT')
      // Recover only whole answers whose original messages still exist.
      const update = db.prepare('UPDATE issueNote SET visuals=? WHERE id=?')
      const answers = db.prepare("SELECT id,messageId FROM issueNote WHERE kind='answer' AND messageId IS NOT NULL")
      for (const note of answers.all()) {
        const visuals = issueVisuals(db, note.messageId)
        if (visuals) update.run(JSON.stringify(visuals), note.id)
      }
    }
    if (version < 30 && !db.prepare('PRAGMA table_info(agentThread)').all().some(c => c.name === 'nativeSessionId')) {
      db.exec('ALTER TABLE agentThread ADD COLUMN nativeSessionId TEXT')
    }
    if (version < 31) {
      const memoryColumns = [
        ['settings', 'useMemories', 'INTEGER NOT NULL DEFAULT 1 CHECK(useMemories IN (0,1))'],
        ['settings', 'generateMemories', 'INTEGER NOT NULL DEFAULT 1 CHECK(generateMemories IN (0,1))'],
        ['thread', 'memoryMode', "TEXT NOT NULL DEFAULT 'enabled' CHECK(memoryMode IN ('enabled','disabled'))"],
        ['message', 'memoryCitations', 'TEXT'],
        ['turn', 'memoryGeneration', 'INTEGER NOT NULL DEFAULT 0 CHECK(memoryGeneration>=0)'],
        ['turn', 'memoryEligible', 'INTEGER NOT NULL DEFAULT 1 CHECK(memoryEligible IN (0,1))'],
      ]
      for (const [table, name, definition] of memoryColumns) {
        if (!db.prepare('PRAGMA table_info(' + table + ')').all().some(column => column.name === name)) {
          db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + definition)
        }
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS memoryStage1(
          threadId TEXT PRIMARY KEY REFERENCES thread(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK(status IN ('pending','succeeded','succeeded_no_output','failed')),
          sourceTurnId TEXT,
          sourceUpdatedAt TEXT NOT NULL,
          rolloutSlug TEXT NOT NULL DEFAULT '',
          rolloutSummary TEXT NOT NULL DEFAULT '',
          rawMemory TEXT NOT NULL DEFAULT '',
          usageCount INTEGER NOT NULL DEFAULT 0,
          lastUsageAt TEXT,
          selectedForPhase2 INTEGER NOT NULL DEFAULT 0 CHECK(selectedForPhase2 IN (0,1)),
          selectedSourceUpdatedAt TEXT,
          generatedAt TEXT,
          attemptStatus TEXT CHECK(attemptStatus IS NULL OR attemptStatus IN ('pending','failed')),
          attemptSourceTurnId TEXT,
          attemptSourceUpdatedAt TEXT,
          retryCount INTEGER NOT NULL DEFAULT 0,
          retryAfter TEXT,
          lastError TEXT NOT NULL DEFAULT ''
        ) STRICT;
        CREATE INDEX IF NOT EXISTS memory_stage1_phase2 ON memoryStage1(status,usageCount DESC,lastUsageAt DESC);
        CREATE TABLE IF NOT EXISTS memoryJob(
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle','running','succeeded','failed')),
          generation INTEGER NOT NULL DEFAULT 0 CHECK(generation>=0),
          watermark TEXT NOT NULL DEFAULT '',
          lastRunAt TEXT,
          lastSuccessAt TEXT,
          lastError TEXT NOT NULL DEFAULT ''
        ) STRICT;
        INSERT OR IGNORE INTO memoryJob(id,status) VALUES('phase2','idle');
      `)
    }
    if (version < 32) {
      const agentThreadColumns = new Set(db.prepare('PRAGMA table_info(agentThread)').all().map(column => column.name))
      if (!agentThreadColumns.has('instanceId')) db.exec("ALTER TABLE agentThread ADD COLUMN instanceId TEXT NOT NULL DEFAULT ''")
      if (!agentThreadColumns.has('model')) db.exec("ALTER TABLE agentThread ADD COLUMN model TEXT NOT NULL DEFAULT ''")
      if (!db.prepare('PRAGMA table_info(turn)').all().some(column => column.name === 'selectedEffort')) {
        db.exec('ALTER TABLE turn ADD COLUMN selectedEffort TEXT')
      }
      db.exec(`CREATE TABLE IF NOT EXISTS agentRole(
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        providerId TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        effort TEXT NOT NULL DEFAULT '',
        whenToUse TEXT NOT NULL DEFAULT '',
        locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0,1)),
        updatedAt TEXT NOT NULL
      ) STRICT`)
      const insertRole = db.prepare('INSERT OR IGNORE INTO agentRole(id,title,whenToUse,updatedAt) VALUES(?,?,?,?)')
      const timestamp = new Date().toISOString()
      for (const role of defaultAgentRoles) insertRole.run(role.id, role.title, role.whenToUse, timestamp)
    }
    if (version < 33 && db.prepare('PRAGMA table_info(agentRole)').all().some(column => column.name === 'locked')) {
      db.exec('ALTER TABLE agentRole DROP COLUMN locked')
    }
    if (version < 34) db.exec(`
      CREATE TABLE IF NOT EXISTS projectTaskConfig(
        projectId TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
        adapter TEXT NOT NULL DEFAULT '', remoteHost TEXT NOT NULL DEFAULT 'github.com', remoteRef TEXT NOT NULL DEFAULT '', assignee TEXT NOT NULL DEFAULT '',
        authenticatedUser TEXT NOT NULL DEFAULT '', autoDispatch INTEGER NOT NULL DEFAULT 0 CHECK(autoDispatch IN (0,1)),
        initialized INTEGER NOT NULL DEFAULT 0 CHECK(initialized IN (0,1)), defaultProvider TEXT NOT NULL DEFAULT '',
        defaultModel TEXT NOT NULL DEFAULT '', defaultEffort TEXT NOT NULL DEFAULT '',
        defaultBranch TEXT NOT NULL DEFAULT '',
        syncCursor INTEGER NOT NULL DEFAULT 0, syncHighWater INTEGER NOT NULL DEFAULT 0, syncPage INTEGER NOT NULL DEFAULT 1,
        lastSyncAt INTEGER, lastSyncError TEXT NOT NULL DEFAULT '', updatedAt INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS workTask(
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
        adapter TEXT NOT NULL, remoteHost TEXT NOT NULL DEFAULT 'github.com', remoteRef TEXT NOT NULL DEFAULT '',
        externalId TEXT NOT NULL, number TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', remoteState TEXT NOT NULL DEFAULT 'open' CHECK(remoteState IN ('open','closed')),
        status TEXT NOT NULL CHECK(status IN ('inbox','running','needs_human','in_review','done','failed')),
        threadId TEXT REFERENCES thread(id) ON DELETE SET NULL, activeTurnId TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT '',
        prNumber TEXT NOT NULL DEFAULT '', prUrl TEXT NOT NULL DEFAULT '', lastHandledCommentId TEXT NOT NULL DEFAULT '',
        lastError TEXT NOT NULL DEFAULT '', deliveryBaseline TEXT NOT NULL DEFAULT '',
        remoteUpdatedAt INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL,
        UNIQUE(projectId,adapter,externalId)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS work_task_project_status ON workTask(projectId,status,updatedAt DESC);
      CREATE TABLE IF NOT EXISTS workTaskComment(
        id TEXT PRIMARY KEY, taskId TEXT NOT NULL REFERENCES workTask(id) ON DELETE CASCADE,
        externalCommentId TEXT, author TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('agent','human')),
        meta TEXT NOT NULL DEFAULT '', body TEXT NOT NULL,
        syncState TEXT NOT NULL DEFAULT 'synced' CHECK(syncState IN ('synced','pending','failed')),
        createdAt INTEGER NOT NULL, UNIQUE(taskId,externalCommentId)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS work_task_comment_order ON workTaskComment(taskId,createdAt,id);
      CREATE TABLE IF NOT EXISTS projectTaskCommentSync(
        projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE, adapter TEXT NOT NULL,
        issueNumber TEXT NOT NULL, nextPage INTEGER NOT NULL CHECK(nextPage >= 0), updatedAt INTEGER NOT NULL,
        PRIMARY KEY(projectId,adapter,issueNumber)
      ) STRICT;
    `)
    if (version >= 34 && version < 35) db.exec(`ALTER TABLE projectTaskConfig ADD COLUMN syncPage INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE projectTaskConfig ADD COLUMN syncHighWater INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE IF NOT EXISTS projectTaskCommentSync(
        projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE, adapter TEXT NOT NULL,
        issueNumber TEXT NOT NULL, nextPage INTEGER NOT NULL CHECK(nextPage >= 0), updatedAt INTEGER NOT NULL,
        PRIMARY KEY(projectId,adapter,issueNumber)
      ) STRICT`)
    if (version < 37) {
      const taskConfigColumns = new Set(db.prepare('PRAGMA table_info(projectTaskConfig)').all().map(column => column.name))
      if (!taskConfigColumns.has('defaultModel')) db.exec("ALTER TABLE projectTaskConfig ADD COLUMN defaultModel TEXT NOT NULL DEFAULT ''")
      if (!taskConfigColumns.has('defaultEffort')) db.exec("ALTER TABLE projectTaskConfig ADD COLUMN defaultEffort TEXT NOT NULL DEFAULT ''")
    }
    if (version < 39) db.exec(`
      UPDATE thread SET memoryMode='disabled'
        WHERE id IN (SELECT threadId FROM workTask WHERE threadId IS NOT NULL);
      UPDATE turn SET memoryEligible=0
        WHERE threadId IN (SELECT threadId FROM workTask WHERE threadId IS NOT NULL);
      DELETE FROM memoryStage1
        WHERE threadId IN (SELECT threadId FROM workTask WHERE threadId IS NOT NULL);
      UPDATE workTask SET threadId=NULL
        WHERE threadId IS NOT NULL AND rowid NOT IN (
          SELECT max(rowid) FROM workTask WHERE threadId IS NOT NULL GROUP BY threadId
        );
      CREATE UNIQUE INDEX IF NOT EXISTS work_task_unique_thread
        ON workTask(threadId) WHERE threadId IS NOT NULL;
    `)
    if (version < 36 && !db.prepare('PRAGMA table_info(agentThread)').all().some(column => column.name === 'roleId')) {
      db.exec('ALTER TABLE agentThread ADD COLUMN roleId TEXT')
    }
    // Refresh on every open so deleting an owning thread always fences
    // inherited fork history before transferring ownership.
    db.exec(`DROP TRIGGER IF EXISTS temp.retain_fork_history;
      CREATE TEMP TRIGGER retain_fork_history BEFORE DELETE ON thread
      WHEN EXISTS(SELECT 1 FROM turn t JOIN forkHistory h ON h.turnId=t.id WHERE t.threadId=OLD.id)
      BEGIN
        DELETE FROM memoryStage1 WHERE sourceTurnId IN (
          SELECT t.id FROM turn t JOIN forkHistory h ON h.turnId=t.id WHERE t.threadId=OLD.id
        );
        UPDATE turn SET threadId=(SELECT threadId FROM forkHistory WHERE turnId=turn.id LIMIT 1),memoryEligible=0
          WHERE threadId=OLD.id AND EXISTS(SELECT 1 FROM forkHistory WHERE turnId=turn.id);
        UPDATE message SET threadId=(SELECT threadId FROM turn WHERE id=message.turnId)
          WHERE threadId=OLD.id AND EXISTS(SELECT 1 FROM forkHistory WHERE turnId=message.turnId);
        DELETE FROM forkHistory WHERE (threadId,turnId) IN (SELECT threadId,id FROM turn);
      END;
    `)
    if (version < 40 && !db.prepare('PRAGMA table_info(thread)').all().some(column => column.name === 'agyPermission')) {
      db.exec("ALTER TABLE thread ADD COLUMN agyPermission TEXT NOT NULL DEFAULT 'full' CHECK(agyPermission IN ('full','ask'))")
    }
    if (version < DESKTOP.work.schema) db.exec(`PRAGMA user_version = ${DESKTOP.work.schema}`)
    // Crash recovery is a view-only transition. Replaying a prompt or old approval is unsafe.
    db.exec(`
      CREATE INDEX IF NOT EXISTS turn_thread ON turn(threadId);
      UPDATE turn SET status='unknown',error='连接已中断，上次执行结果未知。'
        WHERE status IN ('starting','running','waiting','cancelling');
      UPDATE turn SET status='cancelled',error='执行器已断开，后台任务未恢复。' WHERE status='background';
      UPDATE message SET status='failed' WHERE status='running';
      DELETE FROM pending;
      UPDATE followUp SET state='unconfirmed' WHERE state='steering';
      UPDATE followUp SET state='held' WHERE state='queued';
      UPDATE settings SET revision = revision + 1;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `)
    return { db, close, transaction }
  } catch (error) { close(); throw error }
}
