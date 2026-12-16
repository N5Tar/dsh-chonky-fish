import { DESKTOP } from '../../../core/contracts/spec.js'
import { reject } from './database.js'

// Resolve the reference in the sending conversation. Never read an arbitrary
// thread, CLI transcript, tool result or private reasoning for a reply.
export function responseSource(db, threadId, id) {
  const opening = db.prepare(`SELECT m.seq,m.turnId,m.status,m.text FROM visibleMessage m
    WHERE m.viewId=? AND m.id=? AND m.role='assistant' AND m.status!='continuation'`).get(threadId, id)
  if (!opening) reject('找不到引用的回答。')
  let text = opening.text
  for (const row of db.prepare(`SELECT role,status,text FROM message WHERE turnId=? AND seq>? ORDER BY seq`)
    .iterate(opening.turnId, opening.seq)) {
    // Match activityRows, including the fragments in pre-status transcripts.
    if (row.role !== 'assistant' || !(row.status === 'continuation' || row.status === '' && opening.status === '')) break
    text += row.text
  }
  const agents = db.prepare(`SELECT m.title,a.childId FROM message m JOIN agentThread a ON a.messageId=m.id
    WHERE m.turnId=? AND m.seq<? AND m.seq>coalesce((
      SELECT max(seq) FROM message WHERE turnId=m.turnId AND role='user' AND seq<?),0)
    ORDER BY m.seq LIMIT ?`).all(opening.turnId, opening.seq, opening.seq, DESKTOP.work.composer.replyAgents)
  return { text, agents }
}
