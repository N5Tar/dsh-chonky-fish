import { randomUUID } from 'node:crypto'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { now, reject } from './database.js'

export function installHistoryViews(db) {
  // A fork shares immutable rows, including step output and child transcripts.
  // Keep the physical owner separate from the thread currently reading a row.
  db.exec(`
    CREATE TEMP VIEW visibleMessage AS
      SELECT m.threadId viewId,m.* FROM message m
      UNION ALL SELECT h.threadId,m.* FROM forkHistory h JOIN message m ON m.turnId=h.turnId;
    CREATE TEMP VIEW visibleTurn AS
      SELECT t.threadId viewId,t.rowid ordinal,t.* FROM turn t
      UNION ALL SELECT h.threadId,t.rowid,t.* FROM forkHistory h JOIN turn t ON t.id=h.turnId;
  `)
}

// Like T3's ThreadForkService, fork the run, not an arbitrary text offset.
// A new CLI session is only acquired if the owner sends a message in the fork.
export function forkThread(db, workspaces, { threadId, messageId }) {
  const source = db.prepare(`SELECT h.*,t.id boundary,t.ordinal,f.rootThreadId
    FROM thread h JOIN visibleTurn t ON t.viewId=h.id JOIN message m ON m.turnId=t.id
    LEFT JOIN threadFork f ON f.threadId=h.id
    WHERE h.id=? AND m.id=? AND m.role='assistant' AND trim(m.text)<>''
      AND m.status!='continuation' AND t.status='completed'`).get(threadId, messageId)
  if (!source) reject('这条回复尚未完成或已不可用，无法分叉。')
  workspaces.assertReady(source.projectId, threadId)
  const id = randomUUID()
  const suffix = ' fork'
  const title = Array.from(source.title || '新会话').slice(0, DESKTOP.work.maxTitleChars - suffix.length).join('') + suffix
  db.prepare(`INSERT INTO thread(id,projectId,provider,instanceId,model,effort,turnId,title,updatedAt)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(id, source.projectId, source.provider, source.instanceId, source.model,
      source.effort, source.boundary, title, now())
  db.prepare('INSERT INTO threadFork(threadId,sourceThreadId,rootThreadId,turnId) VALUES(?,?,?,?)')
    .run(id, threadId, source.rootThreadId || threadId, source.boundary)
  db.prepare(`INSERT INTO forkHistory(threadId,turnId)
    SELECT ?,id FROM visibleTurn WHERE viewId=? AND ordinal<=? AND status IN ('completed','failed','cancelled')`)
    .run(id, threadId, source.ordinal)
  db.prepare(`INSERT INTO checkout(threadId,id,mode,branch,isRemote,startFromOrigin,path,device,inode,cleaned)
    SELECT ?,?,mode,branch,isRemote,startFromOrigin,path,device,inode,cleaned FROM checkout WHERE threadId=?`)
    .run(id, randomUUID(), threadId)
  return { threadId: id, projectId: source.projectId }
}

// Private native refs are never part of a work-window snapshot. The selected
// instance and working directory must still match at the time of the first send.
export function forkSource(db, thread, cwd) {
  return db.prepare(`SELECT n.sessionId,n.nativeId FROM threadFork f
    JOIN turn t ON t.id=f.turnId LEFT JOIN nativeTurn n ON n.turnId=t.id AND n.cwd=?
      AND coalesce(t.instanceId,t.provider)=? AND t.provider='codex'
    WHERE f.threadId=? AND f.turnId=?`).get(cwd, thread.instanceId || thread.provider, thread.id, thread.turnId)
}
