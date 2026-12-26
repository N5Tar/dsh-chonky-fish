import { randomUUID } from 'node:crypto'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { rebindDraft } from './algorithms/composer.js'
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
  db.prepare(`INSERT INTO thread(id,projectId,provider,instanceId,model,effort,turnId,title,updatedAt,memoryMode,agyPermission)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, source.projectId, source.provider, source.instanceId, source.model,
      source.effort, source.boundary, title, now(), source.memoryMode, source.agyPermission)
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

// Fork from the completed turn immediately before a user message (or create a
// fresh draft if none exists) and prefill that message so the user can edit
// and resend without mutating the original thread.
export function correctMessage(db, workspaces, { threadId, messageId }) {
  const source = db.prepare(`SELECT h.*,p.scratch,t.ordinal,f.rootThreadId,m.text draftText
    FROM thread h JOIN project p ON p.id=h.projectId
    JOIN visibleTurn t ON t.viewId=h.id JOIN message m ON m.turnId=t.id
    LEFT JOIN threadFork f ON f.threadId=h.id
    WHERE h.id=? AND m.id=? AND m.role='user' AND trim(m.text)<>''`).get(threadId, messageId)
  if (!source) reject('这条消息已不可用，无法纠错。')
  workspaces.assertReady(source.projectId, threadId)
  const boundary = db.prepare(`SELECT id,ordinal FROM visibleTurn
    WHERE viewId=? AND ordinal<? AND status='completed' ORDER BY ordinal DESC LIMIT 1`)
    .get(threadId, source.ordinal)
  const id = randomUUID()
  const time = now()
  const suffix = ' fork'
  const title = boundary
    ? Array.from(source.title || '新会话').slice(0, DESKTOP.work.maxTitleChars - suffix.length).join('') + suffix
    : ''
  db.prepare(`INSERT INTO thread(id,projectId,provider,instanceId,model,effort,turnId,title,draft,updatedAt,memoryMode,agyPermission)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, source.projectId, source.provider, source.instanceId, source.model,
      source.effort, boundary?.id ?? null, title, '', time, source.memoryMode, source.agyPermission)
  if (boundary) {
    db.prepare('INSERT INTO threadFork(threadId,sourceThreadId,rootThreadId,turnId) VALUES(?,?,?,?)')
      .run(id, threadId, source.rootThreadId || threadId, boundary.id)
    db.prepare(`INSERT INTO forkHistory(threadId,turnId)
      SELECT ?,id FROM visibleTurn WHERE viewId=? AND ordinal<=? AND status IN ('completed','failed','cancelled')`)
      .run(id, threadId, boundary.ordinal)
  }
  if (boundary || !source.scratch) {
    db.prepare(`INSERT INTO checkout(threadId,id,mode,branch,isRemote,startFromOrigin,path,device,inode,cleaned)
      SELECT ?,?,mode,branch,isRemote,startFromOrigin,path,device,inode,cleaned FROM checkout WHERE threadId=?`)
      .run(id, randomUUID(), threadId)
  }
  const replyCheck = boundary
    ? db.prepare(`SELECT 1 FROM visibleMessage m JOIN turn t ON t.id=m.turnId
        WHERE m.viewId=? AND m.id=? AND m.role='assistant' AND m.status!='continuation'
          AND t.status IN ('completed','failed','cancelled','background')`)
    : null
  const citationCheck = boundary
    ? db.prepare("SELECT 1 FROM visibleMessage WHERE viewId=? AND id=? AND role='assistant'")
    : null
  const draft = rebindDraft(source.draftText, id, {
    hasReply: assistantId => !!replyCheck?.get(id, assistantId),
    hasCitation: assistantId => !!citationCheck?.get(id, assistantId),
  }, DESKTOP.work.maxDraftChars)
  db.prepare('UPDATE thread SET draft=? WHERE id=?').run(draft, id)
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
