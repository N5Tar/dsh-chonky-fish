import { randomUUID } from 'node:crypto'
import { now, reject } from './database.js'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { stepContent } from './algorithms/step.js'
import { holdsCompletion, continuation } from './algorithms/background.js'

const limits = DESKTOP.work.background
const preview = text => text?.replace(/\s+/gu, ' ').trim().slice(0, limits.previewChars).toWellFormed()
const keyOf = event => event.type === 'agent' ? 'agent:' + event.agentId : 'step:' + event.id

// A roster belongs to the original turn even when a new prompt uses the
// same transport. Native ids, process ids and stop callbacks stay off the wire.
export function backgroundGroup(changed) {
  const items = new Map(), results = []
  let detached = false, closed = false
  const group = {
    items, results,
    get active() { return !closed && (items.size > 0 || results.length > 0) },
    get detached() { return detached },
    get waiting() { return [...items.values()].some(holdsCompletion) || results.length > 0 },
    accepts(event) { return !closed && items.has(keyOf(event)) },
    snapshot() {
      return [...items.values()].map(({ id, kind, label, startedAt, progress, updatedAt, awaited }) =>
        ({ id, kind, label, startedAt, progress, updatedAt, awaited }))
    },
    observe(event, id, fields) {
      if (closed) return
      const key = keyOf(event)
      let item = items.get(key)
      if (!item) {
        if (detached || event.status !== 'running') return
        const kind = event.type === 'agent' ? 'subagent' : event.backgroundKind
        if (!kind) return
        // Saturating the background roster must not abort a foreground turn.
        if (items.size >= limits.maxTasks) return
        item = { id, kind, startedAt: Date.now(), awaited: !!event.awaited, processId: event.processId,
          native: !event.helper, nativeId: event.agentId ?? event.id,
          ...(event.type === 'agent' && { agentId:event.agentId, provider:event.instanceId, model:event.model }) }
        items.set(key, item)
      }
      item.updatedAt = Date.now()
      if (event.processId) item.processId = event.processId
      if (item.kind === 'subagent') {
        item.agentId = event.agentId || item.agentId
        item.provider = event.instanceId || item.provider
        item.model = event.model || item.model
        const message = event.message
        if (event.truncated || message?.truncated) item.truncated = true
        item.label = preview(stepContent({ title: event.name || item.label || '子智能体' }, DESKTOP.work).title)
        if (message && message.role !== 'user') {
          const data = stepContent({ detail: message.text, summary: message.summary || message.title }, DESKTOP.work)
          item.progress = preview(message.role === 'step' ? data.summary : data.detail)
          if (message.role === 'assistant' && typeof event.output !== 'string') item.output = data.detail
        }
        if (typeof event.output === 'string') item.output = stepContent({ detail: event.output }, DESKTOP.work).detail
      } else {
        item.label = preview(fields.summary || fields.title)
        item.exitCode = fields.exitCode
        item.output = fields.detail
        if (typeof event.progress === 'string') item.progress = preview(event.progress)
      }
      if (event.status === 'running') return
      items.delete(key)
      // Foreground tool results already reached the model. The CLI wrapper,
      // however, only returned an acknowledgement, even for a fast command.
      if ((detached || !item.native) && !group.stopping && !item.released && !event.discard && event.status !== 'cancelled') {
        results.push({ ...item, status: event.status,
          ...(item.output?.length > limits.tailChars && { truncated:true }) })
        if (!detached) group.onResult?.()
      }
      if (detached) queueMicrotask(changed)
    },
    detach() { detached = true },
    stop() {
      if (closed || group.stopping) return
      group.stopping = true
      results.length = 0
      group.interrupt?.()
      for (const item of items.values()) item.stop?.()
      if (!items.size) queueMicrotask(changed)
    },
    close(lost = false) {
      if (closed) return
      closed = true
      group.dispose?.()
      for (const item of items.values()) item.stop?.()
      if (lost && detached) {
        group.lost = !group.stopping
        changed()
      }
    },
  }
  return group
}

// Delivery is serialized with user prompts. A completion arriving while a
// different turn is active stays here until that turn has settled.
export function backgroundQueue({ db, transaction, live, runner, start, push, notice, setStatus, onFinish, onWakeTurn }) {
  const waiting = new Map()
  const finishedTurns = new Set()
  function rememberFinished(turnId) {
    if (finishedTurns.has(turnId)) return false
    finishedTurns.add(turnId)
    if (finishedTurns.size > DESKTOP.work.tasks.maxSettledTurns) finishedTurns.delete(finishedTurns.values().next().value)
    return true
  }
  let closed = false, scheduled
  const forThread = id => [...waiting.values()].filter(t => t.threadId === id)
  const busy = id => [...live.values()].some(t => t.threadId === id)
  const current = db.prepare('SELECT turnId FROM thread WHERE id=?')
  const mark = db.prepare("UPDATE message SET status=? WHERE turnId=? AND status='running'")

  function finish(task, status, error = '', notify = true) {
    const { turnId, background } = task
    clearTimeout(task.stopTimer)
    waiting.delete(turnId)
    background.close()
    transaction(() => {
      mark.run(status === 'completed' ? 'unknown' : status, turnId)
      setStatus.run(status, error, now(), turnId)
      if (status === 'completed') db.prepare('UPDATE thread SET unread=1 WHERE id=? AND turnId=?').run(task.threadId, turnId)
    })
    if (notify && rememberFinished(turnId)) {
      Promise.resolve(onFinish?.(task,status)).then(level => { if (level) notice(level) },() => {})
    }
  }

  function flush() {
    scheduled = null
    if (closed) return
    try {
      for (const id of new Set([...waiting.values()].map(task => task.threadId))) {
        const tasks = forThread(id)
        const disconnected = tasks.some(t => t.background.lost)
        const stopped = tasks.some(t => t.background.stopping)
        if (stopped || disconnected) {
          if (!disconnected && tasks.some(t => t.background.active)) continue
          for (const task of tasks) finish(task, stopped ? 'cancelled' : 'failed',
            stopped ? '' : '执行器已断开，后台任务未能继续。')
          if (!stopped) notice('failed')
          push()
          continue
        }
        if (busy(id)) continue
        const results = tasks.flatMap(t => t.background.results)
        const source = tasks[0]
        for (const task of tasks) task.background.results.length = 0
        if (results.length) {
          // The retained turn owns its original immutable ID. Close it before
          // the wake turn takes over the task slot.
          const completedSources = tasks.filter(task => !task.background.items.size)
          for (const task of completedSources) finish(task,'completed','',false)
          try {
            if (!runner.background?.()) throw new Error()
            const next = transaction(() => {
              const wake = start({
                threadId: id, expectedProjectId: source.projectId, expectedWorkspaceId: source.plan.row?.id,
                inputId: randomUUID(), draft: continuation(results, limits),
              }, true, source.identity)
              if (!wake?.turnId || typeof wake.afterCommit !== 'function') throw new Error()
              onWakeTurn?.({ threadId:id,fromTurnIds:tasks.map(task=>task.turnId),toTurnId:wake.turnId })
              return wake
            })
            for (const task of tasks) task.settlementTurnId = next.turnId
            next.afterCommit()
          } catch {
            // Never fall back to a fresh provider or replay the original user prompt.
            transaction(() => db.prepare('UPDATE turn SET error=? WHERE id=?')
              .run('后台任务已结束，无法在原会话自动续跑。请检查执行器和工作区。', current.get(id)?.turnId))
            for (const task of completedSources) if (rememberFinished(task.turnId))
              Promise.resolve(onFinish?.(task,'completed')).then(level => { if (level) notice(level) },() => {})
            for (const task of tasks) if (task.background.items.size === 0 && !completedSources.includes(task)) finish(task,'completed')
            notice('needs_attention')
          }
        } else {
          for (const task of tasks) if (!task.background.items.size) finish(task,'completed')
        }
        push()
      }
    } catch { push(true) }
  }
  function schedule() {
    if (!closed && waiting.size && !scheduled) scheduled = setImmediate(flush)
  }
  function retain(task, result) {
    const group = task.background
    if (!group?.active) { group?.close(); return false }
    group.detach()
    task.identity = { sessionId: result.sessionId, provider: task.provider, instanceId: task.instanceId,
      model: task.model, effort: task.effort, agyPermission: task.agyPermission }
    task.settlementTurnId = task.turnId
    waiting.set(task.turnId, task)
    group.verify?.()
    return true
  }
  function recordSettlement(threadId, turnId, finalAnswer) {
    for (const task of forThread(threadId)) {
      task.settlementTurnId = turnId
      task.finalAnswer = finalAnswer
    }
  }
  function stop({ threadId, turnId }) {
    const tasks = forThread(threadId)
    if (!tasks.length || busy(threadId) || current.get(threadId)?.turnId !== turnId ||
        tasks.some(t => t.background.stopping)) reject('后台任务已变化，请刷新核对。')
    return { threadId, turnId, afterCommit() {
      for (const task of tasks) {
        task.background.stop()
        // Older executors lack per-task interruption. Only retire this
        // conversation's parked process, and never kill a caller-supplied pid.
        task.stopTimer = setTimeout(() => {
          if (!waiting.has(task.turnId)) return
          runner.release?.(threadId)
          task.background.close(true)
        }, DESKTOP.work.cliStopTimeoutMs).unref()
      }
      schedule()
      push()
    } }
  }
  function snapshot(id) {
    const groups = forThread(id).map(t => t.background)
    const held = [...live.values()].find(t => t.threadId === id && t.background?.holding)
    if (held) groups.push(held.background)
    if (!groups.length) return {}
    return { background: groups.flatMap(group => group.snapshot()), backgroundWaiting: groups.some(g => g.waiting),
      ...(held && { backgroundHolding: true }),
      backgroundStopping: groups.some(g => g.stopping) }
  }
  function discard(id) {
    for (const task of forThread(id)) finish(task, 'cancelled')
  }
  function shutdown() {
    closed = true
    clearImmediate(scheduled)
    for (const task of waiting.values()) {
      task.background.stop()
      finish(task, 'cancelled')
    }
  }
  return { retain, recordSettlement, schedule, stop, discard, snapshot, shutdown, has: id => waiting.has(id),
    thread: forThread }
}
