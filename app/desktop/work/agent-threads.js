// The parent holds a link, never a copy of a child's response. Provider ids
// stay on this side of the bridge, including when a child is reused.
import { randomUUID } from 'node:crypto'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { stepContent } from './algorithms/step.js'

const limits = DESKTOP.work
const title = value => stepContent({ title: value || '子智能体' }, limits).title
const publicItem = ({ role, text, kind, title, summary, status, exitCode, durationMs, viewedImagePath, appId, truncated }) =>
  role === 'step' ? { role, text, kind, title, summary, status, exitCode, durationMs, viewedImagePath, appId } :
    { role, text, ...(truncated && { truncated:true }) }

export function recordAgents(db, insert, threadId, turnId) {
  const children = new Map()
  const save = db.prepare(`INSERT INTO agentItem(messageId,itemKey,body) VALUES(?,?,?)
    ON CONFLICT(messageId,itemKey) DO UPDATE SET body=excluded.body`)
  const findNameBySession = db.prepare(`SELECT m.title FROM message m JOIN agentThread a ON a.messageId=m.id
    WHERE m.threadId=? AND a.nativeSessionId=? AND m.title<>'' AND m.title<>'子智能体'
    ORDER BY m.seq DESC LIMIT 1`)
  return (event, account) => {
    const { agentId, invocationId, nativeTurnId, status, message } = event
    if (!agentId) return false
    const key = invocationId ? agentId + ':' + invocationId : agentId
    const prior = children.get(key)
    const child = prior ?? { id: randomUUID(), sizes: new Map() }
    let rawName = event.name || child.name
    if ((!rawName || rawName === '子智能体') && event.nativeSessionId) {
      rawName = findNameBySession.get(threadId, event.nativeSessionId)?.title || rawName
    }
    const name = title(rawName)
    if (!prior) {
      insert.run(child.id, threadId, turnId, 'agent', name, '', status)
      db.prepare('INSERT INTO agentThread(messageId,nativeTurnId,childId,revision,nativeSessionId,instanceId,model,roleId) VALUES(?,?,?,1,?,?,?,?)')
        .run(child.id, nativeTurnId || null, agentId, event.nativeSessionId || null, event.instanceId || '', event.model || '', event.roleId || null)
      children.set(key, child)
    } else {
      db.prepare('UPDATE message SET title=?,status=? WHERE id=?').run(name, status, child.id)
      if ('nativeSessionId' in event) {
        db.prepare(`UPDATE agentThread SET revision=revision+1,nativeSessionId=coalesce(nullif(?,''),nativeSessionId),
          instanceId=CASE WHEN ?<>'' THEN ? ELSE instanceId END,
          model=CASE WHEN ?<>'' THEN ? ELSE model END WHERE messageId=?`)
          .run(event.nativeSessionId || '', event.instanceId || '', event.instanceId || '', event.model || '', event.model || '', child.id)
      } else {
        db.prepare(`UPDATE agentThread SET revision=revision+1,
          instanceId=CASE WHEN ?<>'' THEN ? ELSE instanceId END,
          model=CASE WHEN ?<>'' THEN ? ELSE model END WHERE messageId=?`)
          .run(event.instanceId || '', event.instanceId || '', event.model || '', event.model || '', child.id)
      }
    }
    child.name = name
    if (message?.id && ['user','assistant','step'].includes(message.role)) {
      const body = JSON.stringify(publicItem(message))
      account(body.length, child.sizes.get(message.id))
      save.run(child.id, message.id, body)
      child.sizes.set(message.id, body.length)
    }
    return { id: child.id, name, created: !prior }
  }
}

// Old workbench versions attached the same result to contact, wait and
// completion steps. None of those results is a child transcript.
export const legacyAgent = `m.role='step' AND (s.kind='agent' OR
  (t.provider='codex' AND s.kind IS NULL AND m.text='' AND m.title IN ('执行步骤','等待子智能体') AND EXISTS (
    SELECT 1 FROM message w WHERE w.turnId=m.turnId AND w.role='step' AND w.title='等待子智能体'
  )))`

function visibleAgent(agent, budget) {
  const messages = []
  for (let i = agent.messages.length - 1; i >= 0; i--) {
    const item = { ...publicItem(agent.messages[i]), id: String(i) }
    budget -= Buffer.byteLength(JSON.stringify(item)) + 1
    if (budget < 0) break
    messages.push(item)
  }
  return { name: title(agent.name), status: agent.status, messages: messages.reverse(),
    truncated: messages.length < agent.messages.length }
}

export function agentReader(db, runner, active) {
  const find = db.prepare(`SELECT m.threadId,m.title,m.status,m.turnId,m.seq,t.provider,t.status turnStatus,
    a.nativeTurnId,a.childId,a.nativeSessionId,a.instanceId agentInstanceId,a.model agentModel,t.instanceId FROM visibleMessage m JOIN turn t ON t.id=m.turnId
    LEFT JOIN stepInfo s ON s.messageId=m.id LEFT JOIN agentThread a ON a.messageId=m.id
    WHERE m.viewId=? AND m.id=? AND (m.role='agent' OR (${legacyAgent}))`)
  const agyBinding = db.prepare(`SELECT t.instanceId,coalesce(c.path,j.path) cwd
    FROM turn t JOIN thread h ON h.id=t.threadId JOIN project j ON j.id=h.projectId
    LEFT JOIN checkout c ON c.threadId=t.threadId
    WHERE t.id=? AND t.provider='agy'`)
  const binding = db.prepare(`SELECT p.sessionId,t.updatedAt,t.instanceId,coalesce(c.path,j.path) cwd
    FROM turn t JOIN thread h ON h.id=t.threadId JOIN project j ON j.id=h.projectId
    LEFT JOIN checkout c ON c.threadId=t.threadId
    JOIN providerSession p ON p.threadId=t.threadId AND p.provider=coalesce(t.instanceId,t.provider)
    WHERE t.id=? AND NOT EXISTS(SELECT 1 FROM threadFork f JOIN turn b ON b.id=f.turnId
        WHERE f.threadId=t.threadId AND b.rowid>=t.rowid) AND t.provider='codex' AND t.status='completed' AND p.sessionId<>''`)
  // A follow-up can reuse the same native conversation. Keep its prior
  // messages in the pane, stopping at the parent entry that was opened.
  const items = db.prepare(`SELECT i.body,i.messageId FROM agentItem i JOIN agentThread a ON i.messageId=a.messageId
    JOIN visibleMessage m ON m.id=a.messageId JOIN turn t ON t.id=m.turnId
    WHERE m.viewId=? AND coalesce(t.instanceId,t.provider)=? AND a.childId=? AND (m.id=? OR
      (a.nativeTurnId IS NOT NULL AND m.seq<(SELECT seq FROM message WHERE id=?)))
    ORDER BY i.seq DESC LIMIT ?`)
  const crossItems = db.prepare(`SELECT i.body,i.messageId FROM agentItem i JOIN agentThread a ON i.messageId=a.messageId
    JOIN visibleMessage m ON m.id=a.messageId WHERE m.viewId=? AND a.childId=? AND a.instanceId<>'' AND m.seq<=?
    ORDER BY m.seq DESC,i.seq DESC LIMIT ?`)
  const legacy = db.prepare(`SELECT 1 FROM visibleMessage m JOIN turn t ON t.id=m.turnId
    LEFT JOIN stepInfo s ON s.messageId=m.id
    WHERE m.viewId=? AND t.provider='codex' AND t.status='completed'
    AND m.seq<(SELECT seq FROM message WHERE id=?) AND (${legacyAgent})
    AND (s.summary=? OR s.kind IS NULL) LIMIT 1`)
  return async ({ threadId, messageId, requestId }) => {
    const unavailable = { requestId, ok: false }
    const reply = agents => ({ requestId, ok: true, threadId, agents: agents.map(a => visibleAgent(a, limits.historyBytes / agents.length)) })
    const row = find.get(threadId, messageId)
    if (!row) return unavailable
    let local
    if (row.childId) {
      const cross = !!row.agentInstanceId
      const messages = cross ? crossItems.all(threadId,row.childId,row.seq,limits.historyRows + 1) :
        items.all(threadId, row.instanceId || row.provider, row.childId, messageId, messageId, limits.historyRows + 1)
      local = reply([{ name: row.title, status: row.status,
        messages: messages.slice(0, limits.historyRows).reverse().map(item => JSON.parse(item.body)) }])
      if (messages.length > limits.historyRows) local.agents[0].truncated = true
      if (cross) return local
      if (row.provider === 'agy' && row.nativeSessionId && runner.agentThreads) {
        const info = agyBinding.get(row.turnId)
        if (info?.cwd) {
          const agents = await runner.agentThreads({
            provider: 'agy', instanceId: info.instanceId || 'agy', turnId: row.turnId,
            childSessionId: row.nativeSessionId, childId: row.childId, cwd: info.cwd,
            name: row.title, status: row.status, turnStatus: row.turnStatus,
          }).catch(() => null)
          if (!active() || find.get(threadId, messageId)?.nativeSessionId !== row.nativeSessionId) return unavailable
          const remote = agents?.[0]
          if (remote) {
            const merged = [...remote.messages]
            const prompt = local.agents[0].messages[0]
            if (prompt?.role === 'user' && merged[0]?.role !== 'user') merged.unshift(prompt)
            if ((merged.length >= local.agents[0].messages.length && merged.length > 0) || remote.status !== local.agents[0].status) {
              const out = reply([{ ...remote, name: row.title, messages: merged }])
              if (remote.truncated) out.agents[0].truncated = true
              return out
            }
          }
        }
        return local
      }
      if (!row.nativeTurnId || row.turnStatus !== 'completed' ||
          (messages[0]?.messageId === messageId && !legacy.get(threadId, messageId, row.title))) return local
    }
    const original = binding.get(row.turnId)
    if (!original || !runner.agentThreads) return local ?? reply([])
    const steps = db.prepare(`SELECT m.id,m.title,s.startedAt,s.summary FROM message m JOIN turn t ON t.id=m.turnId
      LEFT JOIN stepInfo s ON s.messageId=m.id WHERE m.turnId=? AND (${legacyAgent}) ORDER BY m.seq`).all(row.turnId)
    const earlierTurns = db.prepare(`SELECT t.updatedAt,max(a.nativeTurnId) nativeTurnId
      FROM turn t JOIN message m ON m.turnId=t.id LEFT JOIN agentThread a ON a.messageId=m.id
      WHERE t.threadId=? AND t.status='completed' AND t.provider='codex'
        AND t.instanceId IS ? AND t.rowid<(SELECT rowid FROM turn WHERE id=?)
      GROUP BY t.id ORDER BY t.rowid DESC LIMIT ?`).all(row.threadId, row.instanceId, row.turnId, limits.historyRows)
      .map(turn => ({ completedAt: Date.parse(turn.updatedAt), nativeTurnId: turn.nativeTurnId }))
    const agents = await runner.agentThreads({ ...original, turnId: row.turnId, nativeTurnId: row.nativeTurnId, earlierTurns,
      completedAt: Date.parse(original.updatedAt), steps }).catch(() => null)
    const current = active() && binding.get(row.turnId)
    if (!current || current.sessionId !== original.sessionId || current.cwd !== original.cwd) return unavailable
    if (!local) return agents ? reply(agents) : unavailable
    const linked = agents?.find(a => a.id === row.childId)
    return linked && linked.messages.length > local.agents[0].messages.length ? reply([linked]) : local
  }
}
