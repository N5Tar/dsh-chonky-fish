import { now, reject } from './database.js'
import { requiresNewTurn } from './algorithms/follow-up.js'

// The database owns unsent input. Only the live turn can deliver it, and only
// a receipt from that turn can move it into the conversation.
export function followUps({ db, transaction, live, push, prepareFollowIssue, referencedIssue }) {
  const get = db.prepare('SELECT * FROM followUp WHERE id=?')
  const remove = db.prepare('DELETE FROM followUp WHERE id=?')
  const state = db.prepare('UPDATE followUp SET state=? WHERE id=?')
  const editing = db.prepare('SELECT id FROM followUp WHERE threadId=? AND savedDraft IS NOT NULL')
  const saveDraft = db.prepare('UPDATE thread SET draft=?,updatedAt=? WHERE id=?')
  const waiting = db.prepare("SELECT * FROM followUp WHERE turnId=? AND state='steering' ORDER BY seq")
  const stale = () => reject('本轮或待发消息已变化，请核对后再操作。')

  function canSteer(thread) {
    const task = live.get(thread.turnId)
    return !!task && task.steer !== null && task.instanceId === thread.provider &&
      task.model === thread.model && task.effort === thread.effort
  }

  function deliver(task, item) {
    if (task.steer === undefined || task.controller.signal.aborted || live.get(task.turnId) !== task) return
    let issueId
    try { issueId = referencedIssue(item.text) } catch {
      transaction(() => state.run('held', item.id))
      return push()
    }
    try {
      if (task.steer) {
        if (issueId) task.issueIds.set(item.id, issueId)
        return task.steer(item.id, item.text)
      }
      // A known unsupported driver can safely queue before any write.
      transaction(() => state.run('queued', item.id))
    } catch {
      task.issueIds.delete(item.id)
      transaction(() => state.run('unconfirmed', item.id))
    }
    push()
  }

  function ready(task, steer) {
    if (live.get(task.turnId) !== task || task.steer !== undefined) return
    task.steer = steer
    for (const item of waiting.all(task.turnId)) deliver(task, item)
  }

  function request({ type, mode, threadId, turnId, inputId, draft, action }) {
    const thread = db.prepare('SELECT draft,turnId,coalesce(instanceId,provider) provider,model,effort FROM thread WHERE id=?').get(threadId)
    if (!thread || thread.turnId !== turnId) stale()
    const prior = get.get(inputId)
    const task = live.get(turnId)
    const active = task?.threadId === threadId && !task.controller.signal.aborted
    if (type === 'manageFollowUp') {
      if (!prior || prior.threadId !== threadId || prior.state === 'steering') stale()
      if (prior.savedDraft !== null) {
        if (!['update', 'discard'].includes(action)) stale()
        const text = action === 'update' ? thread.draft : prior.text
        if (!text.trim()) reject('待发消息不能为空。')
        if (action === 'update') prepareFollowIssue(threadId, thread, text)
        db.prepare('UPDATE followUp SET text=?,savedDraft=NULL WHERE id=?').run(text, inputId)
        saveDraft.run(prior.savedDraft, now(), threadId)
        return { threadId, turnId }
      }
      if (action === 'promote') {
        if (!active || prior.turnId !== turnId || prior.state !== 'queued' || requiresNewTurn(prior.text) || !canSteer(thread)) stale()
        prepareFollowIssue(threadId, thread, prior.text)
        state.run('steering', inputId)
        return { threadId, turnId, afterCommit: () => deliver(task, prior) }
      }
      if (action === 'edit') {
        if (editing.get(threadId)) stale()
        if (prior.state === 'queued') {
          // Swap the queue item into the ordinary persistent editor. Its
          // original contents remain available to cancel across a restart.
          db.prepare('UPDATE followUp SET savedDraft=? WHERE id=?').run(thread.draft, inputId)
          saveDraft.run(prior.text, now(), threadId)
          return { threadId, turnId }
        }
        if (thread.draft) reject('输入框里还有草稿，请先处理草稿。')
        saveDraft.run(prior.text, now(), threadId)
      } else if (action !== 'remove') stale()
      remove.run(inputId)
      return { threadId, turnId }
    }

    const sent = db.prepare('SELECT turnId,threadId,text,role FROM message WHERE id=?').get(inputId)
    if (sent && sent.role !== 'user') stale()
    const duplicate = prior || sent
    if (duplicate) {
      if (duplicate.turnId !== turnId || duplicate.threadId !== threadId || duplicate.text !== draft) stale()
      return { threadId, turnId }
    }
    if (!active || editing.get(threadId) || !draft.trim() || draft !== thread.draft || db.prepare('SELECT 1 FROM turn WHERE inputId=?').get(inputId)) stale()
    const steer = mode === 'steer' && canSteer(thread) && !requiresNewTurn(draft)
    prepareFollowIssue(threadId, thread, draft)
    db.prepare('INSERT INTO followUp(id,threadId,turnId,text,state) VALUES(?,?,?,?,?)')
      .run(inputId, threadId, turnId, draft, steer ? 'steering' : 'queued')
    db.prepare("UPDATE thread SET draft='',updatedAt=? WHERE id=?").run(now(), threadId)
    return { threadId, turnId, afterCommit: steer ? () => deliver(task, { id: inputId, text: draft }) : undefined }
  }

  function receipt(task, event) {
    const item = get.get(event.id)
    if (!item || item.turnId !== task.turnId || item.state !== 'steering') return
    if (event.type === 'steerFailed') {
      task.issueIds.delete(item.id)
      state.run('held', item.id)
    } else {
      remove.run(item.id)
      return item
    }
  }

  function settle(turnId, completed) {
    db.prepare("UPDATE followUp SET state='unconfirmed' WHERE turnId=? AND state='steering'").run(turnId)
    if (!completed) db.prepare("UPDATE followUp SET state='held' WHERE turnId=? AND state='queued'").run(turnId)
  }

  function advance(turnId, start) {
    const next = db.prepare("SELECT * FROM followUp WHERE turnId=? AND state='queued' ORDER BY seq LIMIT 1").get(turnId)
    if (!next) return false
    if (next.savedDraft !== null) {
      transaction(() => settle(turnId, false))
      return false
    }
    let result
    try {
      result = transaction(() => {
        remove.run(next.id)
        const turn = start({ threadId: next.threadId, inputId: next.id, draft: next.text }, true)
        db.prepare("UPDATE followUp SET turnId=? WHERE turnId=? AND state='queued'").run(turn.turnId, turnId)
        return turn
      })
    } catch {
      // A changed checkout, model or unavailable provider must never lose input.
      transaction(() => settle(turnId, false))
      return false
    }
    result.afterCommit()
    return true
  }
  return { request, ready, receipt, settle, advance, canSteer, editing: id => !!editing.get(id) }
}
