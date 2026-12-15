import { draftSummary } from './algorithms/composer.js'
import { randomUUID } from 'node:crypto'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { locked, now, reject, WorkError } from './database.js'
import { handoffText } from './algorithms/handoff.js'
import { stepContent } from './algorithms/step.js'
import { followUps } from './follow-ups.js'
import { backgroundGroup, backgroundQueue } from './background.js'
import { recordAgents } from './agent-threads.js'

const limits = DESKTOP.work
const terminal = new Set(['completed', 'cancelled', 'failed', 'unknown'])
export const titleOf = draft => Array.from(draftSummary(draft).split(/\r?\n/, 1)[0]).slice(0, limits.maxTitleChars).join('')

function processGone(pid) {
  if (!pid) return true
  try { process.kill(pid, 0) } catch (error) { return error.code === 'ESRCH' }
  return false
}

export function assertModel(info, model, effort) {
  const entry = info.models?.find(item => item.id === model)
  if ((!info.available && !info.checking) || !entry) {
    reject('此执行器当前没有所选模型，请刷新列表或重新选择。')
  }
  if (effort && !entry.efforts?.includes(effort)) reject('当前模型不支持所选思考强度，请重新选择。')
}

// Only the current, live driver can attach a callback to a persisted pending item.
// Replies and cancellation are dispatched after COMMIT, never while rolling back.
export function timeline({ db, transaction, available, runner, inspect = runner.inspect, push, notice, workspaces }) {
  const live = new Map()
  const follow = followUps({ db, transaction, live, push })
  const message = db.prepare('INSERT INTO message(id,threadId,turnId,role,title,text,status) VALUES(?,?,?,?,?,?,?)')
  const saveStep = db.prepare(`INSERT INTO stepInfo(messageId,kind,summary,startedAt,exitCode,durationMs,viewedImagePath)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(messageId) DO UPDATE SET kind=excluded.kind,summary=excluded.summary,
    exitCode=excluded.exitCode,durationMs=excluded.durationMs,viewedImagePath=excluded.viewedImagePath`)
  const setStatus = db.prepare('UPDATE turn SET status=?,error=?,updatedAt=? WHERE id=?')
  const background = backgroundQueue({ db, transaction, live, runner, start, push, notice, setStatus })
  const pending = db.prepare('SELECT 1 FROM pending WHERE turnId=? LIMIT 1')
  const running = turnId => pending.get(turnId) ? 'waiting' : 'running'
  // The system marker separates pre-v4, view-only history from local CLI work.
  const missed = db.prepare(`SELECT t.provider,m.role,m.text FROM message m JOIN turn t ON t.id=m.turnId
    WHERE m.threadId=? AND m.seq>max(?,coalesce((SELECT max(seq) FROM message WHERE threadId=? AND role='system'),0))
      AND coalesce(t.instanceId,t.provider)<>? AND t.status='completed' AND m.role IN ('user','assistant') AND m.text<>''
    ORDER BY m.seq DESC`)

  function start({ threadId, inputId, draft, expectedProvider, expectedProjectId, expectedModel, expectedEffort, expectedWorkspaceId }, fromQueue = false, wake) {
    // The draft may change between the native snapshot and acceptance.
    const thread = db.prepare('SELECT * FROM thread WHERE id=?').get(threadId)
    if (!thread || (expectedProvider !== undefined && (thread.instanceId || thread.provider) !== expectedProvider) ||
        (expectedProjectId !== undefined && thread.projectId !== expectedProjectId)) {
      reject('项目或执行器已变化，请核对后重新发送。')
    }
    const prior = db.prepare(`SELECT turn.id,turn.threadId,message.text FROM turn JOIN message
      ON message.turnId=turn.id AND message.role='user' WHERE inputId=? ORDER BY message.seq LIMIT 1`).get(inputId)
    if (prior) {
      if (prior.threadId !== threadId || prior.text !== draft) reject('此发送标识已用于其他输入。')
      return { threadId, turnId: prior.id }
    }
    if (db.prepare('SELECT 1 FROM followUp WHERE id=? UNION ALL SELECT 1 FROM message WHERE id=?').get(inputId, inputId)) {
      reject('此发送标识已用于其他输入。')
    }
    if (!draft.trim() || (!fromQueue && (thread.draft !== draft || follow.editing(threadId)))) reject('草稿已变化，请核对后重新发送。')
    const { provider, model, effort } = thread
    if (expectedModel !== undefined && model !== expectedModel) reject('模型已变化，请核对后重新发送。')
    if (expectedEffort !== undefined && effort !== expectedEffort) reject('思考强度已变化，请核对后重新发送。')
    const instanceId = thread.instanceId || provider
    const info = inspect(instanceId, thread.projectId)
    if (!info.available) reject(info.reason)
    const plan = workspaces.plan(thread, expectedWorkspaceId)
    const held = background.thread(threadId)
    if (held.some(t => t.background.stopping || t.background.lost)) reject('正在停止后台任务。')
    if (!held.length && background.count() >= limits.maxActive) reject('工作台已达并行上限，请等其他线程结束。')
    const { sessionId: storedId, accountKey = null, seenSeq = 0 } = db.prepare(
      'SELECT sessionId,accountKey,seenSeq FROM providerSession WHERE threadId=? AND provider=?'
    ).get(threadId, instanceId) ?? {}
    const sessionId = storedId || null
    if (wake && (!sessionId || sessionId !== wake.sessionId)) reject('原会话已失效。')
    // A fresh context has seen neither provider's completed turns. Keep this
    // true through failed first sends until a successful turn advances seenSeq.
    const handoff = handoffText(missed.iterate(threadId, seenSeq, threadId, seenSeq ? instanceId : ''), limits.maxHandoffBytes)
    if (draft.trim() === '/compact' && (!sessionId || handoff)) reject('请先在当前提供方继续一次对话再压缩。')
    const turnId = randomUUID(), time = now()
    db.prepare("INSERT INTO turn(id,threadId,inputId,provider,instanceId,status,updatedAt,startedAt) VALUES(?,?,?,?,?,'starting',?,?)")
      .run(turnId, threadId, inputId, provider, thread.instanceId, time, time)
    db.prepare("UPDATE thread SET draft=?,turnId=?,updatedAt=?,settledAt=NULL,title=CASE WHEN title='' THEN ? ELSE title END WHERE id=?")
      .run(fromQueue ? thread.draft : '', turnId, time, titleOf(draft), threadId)
    if (!wake) message.run(randomUUID(), threadId, turnId, 'user', '', draft, '')
    return { turnId, threadId, afterCommit() {
      const task = { threadId, turnId, provider, instanceId, model, effort, sessionId, accountKey, plan, project: plan.target, handoff, text: draft,
        nameThread: !thread.turnId && !thread.title && !draft.trimStart().startsWith('/'), projectId: thread.projectId,
        controller: new AbortController(), questions: new Map() }
      if (runner.background?.()) task.background = backgroundGroup(background.schedule)
      task.wake = !!wake
      live.set(turnId, task)
      task.done = new Promise(resolve => setImmediate(resolve)).then(() => execute(task))
    } }
  }

  function clearPending(turnId) {
    db.prepare("UPDATE message SET status='failed' WHERE id IN (SELECT id FROM pending WHERE turnId=?)").run(turnId)
    db.prepare('DELETE FROM pending WHERE turnId=?').run(turnId)
  }

  function control(request) {
    const { type, turnId, threadId, approvalId, optionId } = request
    const row = db.prepare('SELECT status,pid FROM turn WHERE id=? AND threadId=?').get(turnId, threadId)
    if (type === 'stopBackground') return background.stop(request)
    if (type === 'resolveUnknown') {
      if (row?.status !== 'unknown' || live.has(turnId) || !processGone(row.pid)) reject('尚未确认执行器已退出。')
      setStatus.run('failed', '已由你结束核实，未重新执行。', now(), turnId)
      return { threadId, turnId }
    }
    const task = live.get(turnId)
    if (!row || !task || task.threadId !== threadId || task.controller.signal.aborted) reject('本轮请求已失效。')
    if (type === 'cancel') {
      clearPending(turnId)
      setStatus.run('cancelling', '', now(), turnId)
      return { threadId, turnId, afterCommit: () => task.controller.abort() }
    }
    const item = task.questions.get(approvalId)
    const option = item?.options.get(optionId)
    if (row.status !== 'waiting' || !option ||
        !db.prepare('DELETE FROM pending WHERE id=? AND turnId=?').run(approvalId, turnId).changes) reject('审批已失效，请刷新核对。')
    db.prepare("UPDATE message SET status='completed',text=? WHERE id=?").run(option.label, approvalId)
    setStatus.run(running(turnId), '', now(), turnId)
    return { threadId, turnId, afterCommit() {
      task.questions.delete(approvalId)
      item.resolve(option.id)
    } }
  }

  function assertIdle(ids) {
    for (const id of ids) if (db.prepare(`SELECT 1 FROM turn WHERE threadId=? AND status IN ${locked}`).get(id)) {
      reject('请先结束或核实项目中的工作。')
    }
  }

  async function execute(task) {
    const { threadId, turnId, provider, model, effort, sessionId, accountKey, text, questions, controller } = task
    const { signal } = controller
    let assistant, events = 0, chars = 0, fault = false, usageRevision = 0
    const contextCount = () => db.prepare('SELECT used FROM contextUsage WHERE threadId=?').get(threadId)?.used
    const steps = new Map(), diffs = new Map(), replies = new Map()
    const recordAgent = recordAgents(db, message, threadId, turnId)
    function check() {
      signal.throwIfAborted()
      if (live.get(turnId) !== task && !background.has(turnId)) throw new Error()
    }
    function update(action) {
      check()
      try { transaction(action) } catch (error) {
        fault = true
        controller.abort()
        throw error
      }
      push()
    }
    function onEvent(event) {
      if (signal.aborted) return
      if (task.background?.detached && !task.background.accepts(event)) return
      if (task.background?.stopping && event.status && event.status !== 'running') {
        event = { ...event, status: 'cancelled' }
      }
      update(() => {
        const { type, text = '', status = '' } = event
        if (++events > limits.maxTurnEvents) throw new Error()
        // Replacing a live tool or cumulative turn patch only costs its growth.
        function account(length, previous = 0) {
          chars += length - previous
          if (chars > limits.maxTurnChars) throw new Error()
        }
        if (type === 'session') {
          if (!event.sessionId || sessionId && sessionId !== event.sessionId) throw new Error()
          if (accountKey && event.accountKey !== accountKey) throw new Error()
          db.prepare(`INSERT INTO providerSession(threadId,provider,sessionId,accountKey) VALUES(?,?,?,?)
            ON CONFLICT(threadId,provider) DO UPDATE SET sessionId=excluded.sessionId,accountKey=excluded.accountKey`)
            .run(threadId, task.instanceId, event.sessionId, event.accountKey || null)
          db.prepare('UPDATE thread SET model=? WHERE id=?').run(event.model || model, threadId)
          setStatus.run(running(turnId), '', now(), turnId)
        } else if (type === 'steered' || type === 'steerFailed') {
          const item = follow.receipt(task, event)
          if (item) {
            assistant = null
            message.run(item.id, threadId, turnId, 'user', '', item.text, '')
            db.prepare('UPDATE message SET steeredAt=? WHERE id=?').run(now(), item.id)
          }
        } else if (type === 'visual') {
          // One immutable page, kept outside the text replay sent across providers.
          if (!text || Buffer.byteLength(text) > limits.visualMaxBytes) throw new Error()
          account(text.length)
          assistant = null
          message.run(randomUUID(), threadId, turnId, 'visual', '', text, '')
        } else if (type === 'delta') {
          // Keep native message ids local to this turn. Commentary and the
          // answer can be adjacent, and a late snapshot can correct either.
          const keyed = event.id != null
          const reply = (keyed ? replies.get(event.id) : assistant) ?? { ids: [], size: 0, tail: 0 }
          if (keyed) replies.set(event.id, reply)
          else assistant = reply
          account(text.length, event.replace ? reply.size : 0)
          if (event.replace) {
            for (const id of reply.ids.splice(1)) db.prepare('DELETE FROM message WHERE id=?').run(id)
            if (reply.ids.length) db.prepare("UPDATE message SET text='' WHERE id=?").run(reply.ids[0])
            reply.size = reply.tail = 0
          }
          for (const segment of segments(text)) {
            if (!reply.ids.length || reply.tail + segment.length > limits.maxMessageChars) {
              const id = randomUUID()
              message.run(id, threadId, turnId, 'assistant', '', '', reply.ids.length ? 'continuation' : 'start')
              reply.ids.push(id)
              reply.tail = 0
            }
            db.prepare('UPDATE message SET text=text||? WHERE id=?').run(segment, reply.ids.at(-1))
            reply.tail += segment.length
            reply.size += segment.length
          }
          if (event.phase && reply.ids.length) {
            db.prepare('UPDATE message SET phase=? WHERE id=?').run(event.phase, reply.ids[0])
          }
        } else if (type === 'agent') {
          const child = recordAgent(event, account)
          if (child?.created) assistant = null
          if (child) task.background?.observe(event, child.id)
        } else if (type === 'step') {
          const prior = steps.get(event.id)
          let compaction
          if (event.kind === 'compaction') {
            compaction = prior?.compaction ?? { before: contextCount(), revision: usageRevision }
            if (status === 'completed') {
              // Codex recomputes usage just before item/completed. Otherwise
              // discard the pre-compaction sample until a new one arrives.
              if (usageRevision === compaction.revision) db.prepare('DELETE FROM contextUsage WHERE threadId=?').run(threadId)
              else if (compaction.before != null) {
                const after = contextCount()
                if (after != null) event = { ...event, summary: compaction.before.toLocaleString() + ' → ' + after.toLocaleString() + ' tokens' }
              }
            }
          }
          const { title, summary, detail, exitCode, durationMs, viewedImagePath } = stepContent(event, limits)
          const id = prior?.id ?? randomUUID()
          const size = title.length + summary.length + detail.length + (viewedImagePath?.length ?? 0)
          account(size, prior?.size)
          if (prior) {
            db.prepare('UPDATE message SET title=?,text=?,status=? WHERE id=?')
              .run(title, detail, status, id)
          } else {
            assistant = null
            message.run(id, threadId, turnId, 'step', title, detail, status)
          }
          saveStep.run(id, event.kind || 'tool', summary, Date.now(), exitCode, durationMs, viewedImagePath ?? null)
          steps.set(event.id, { id, size, compaction })
          task.background?.observe(event, id, { title, summary, detail, exitCode })
        } else if (type === 'diff') {
          const prior = event.id && diffs.get(event.id)
          account(text.length, prior?.size)
          const ids = prior?.ids ?? []
          let index = 0
          for (const segment of segments(text)) {
            if (ids[index]) db.prepare('UPDATE message SET text=? WHERE id=?').run(segment, ids[index])
            else {
              assistant = null
              ids.push(randomUUID())
              message.run(ids[index], threadId, turnId, 'diff', event.applied ? '已写入项目' : '执行器报告的差异', segment, '')
            }
            index++
          }
          for (const id of ids.splice(index)) db.prepare('DELETE FROM message WHERE id=?').run(id)
          if (event.id) diffs.set(event.id, { ids, size: text.length })
        } else throw new Error()
      })
    }
    async function approve({ title, detail = '', options }) {
      check()
      if (questions.size >= limits.maxPending || detail.length > limits.maxApprovalChars ||
          !Array.isArray(options) || !options.length || options.length > limits.maxApprovalOptions ||
          options.some(option => !option?.id || typeof option.label !== 'string' || !option.label.trim()) ||
          new Set(options.map(option => option.id)).size !== options.length) throw new Error()
      const id = randomUUID()
      const mapping = new Map(options.map(option => [randomUUID(), option]))
      const body = JSON.stringify({ id, title, detail, options: [...mapping].map(([id, option]) => ({ id, label: option.label })) })
      const bytes = db.prepare('SELECT coalesce(sum(length(CAST(body AS BLOB))),0) n FROM pending').get().n
      if (bytes + Buffer.byteLength(body) > limits.maxApprovalBytes) throw new Error()
      const first = !questions.size
      const promise = Promise.withResolvers()
      update(() => {
        assistant = null
        db.prepare('INSERT INTO pending VALUES(?,?,?)').run(id, turnId, body)
        message.run(id, threadId, turnId, 'step', title, '等待确认', 'running')
        setStatus.run('waiting', '', now(), turnId)
      })
      questions.set(id, { options: mapping, resolve: promise.resolve })
      if (first) notice('needs_attention')
      return promise.promise
    }
    const abandon = () => {
      for (const item of questions.values()) item.resolve(undefined)
      questions.clear()
    }
    signal.addEventListener('abort', abandon, { once: true })
    let result, launched = false
    try {
      if (task.plan.row) {
        await workspaces.prepare(task)
        if (task.plan.row.mode === 'worktree' && !task.plan.row.path) await workspaces.details?.created(task)
      }
      const { project } = task
      if (signal.aborted) result = { status: 'cancelled' }
      else if (!available(project)) result = { status: 'failed', error: '项目目录已变化，未启动执行器。' }
      else {
        launched = true
        if (task.nameThread) {
          workspaces.generators?.title(threadId, titleOf(text), draftSummary(text), {
            provider: task.instanceId, projectId: task.projectId, signal,
          }).catch(() => {})
        }
        result = await runner.run({
          background: task.background, wake: task.wake, onBackgroundChange: push,
          provider, instanceId: task.instanceId, project, threadId, turnId, model, effort, sessionId, accountKey, handoff: task.handoff, text, signal, onEvent, approve,
          onUsage(value) {
            if (signal.aborted || live.get(turnId) !== task) return
            workspaces.details?.record(threadId, value)
            if (!Number.isSafeInteger(value.used) || value.used < 0) return
            usageRevision++
            const size = Number.isSafeInteger(value.size) && value.size > 0 ? value.size : null
            update(() => db.prepare(`INSERT OR REPLACE INTO contextUsage(threadId,provider,model,used,size)
              SELECT id,coalesce(instanceId,provider),model,?,? FROM thread WHERE id=?`).run(value.used, size, threadId))
          },
          onSteerReady: steer => follow.ready(task, steer),
          onProcess(pid) { update(() => db.prepare('UPDATE turn SET pid=? WHERE id=?').run(pid, turnId)) },
        })
      }
    } catch (error) {
      if (launched) fault = true
      else result = signal.aborted ? { status: 'cancelled' } :
        { status: 'failed', error: error instanceof WorkError ? error.message : '无法准备工作区，未启动执行器。' }
    }
    if (fault || questions.size || !terminal.has(result?.status)) result = { status: 'unknown', error: '本轮结果未确认，请核实。' }
    if (result.status !== 'completed' || signal.aborted) {
      task.background?.close()
      background.discard(threadId)
      runner.release?.(threadId)
    }
    live.delete(turnId)
    abandon()
    const advance = result.status === 'completed' && !signal.aborted
    const retained = advance && background.retain(task, result)
    let continued = false
    try {
      transaction(() => {
        clearPending(turnId)
        follow.settle(turnId, advance)
        db.prepare(`UPDATE message SET status=? WHERE turnId=? AND status='running'
          AND id IN (SELECT messageId FROM stepInfo WHERE kind='compaction')`)
          .run(result.status === 'cancelled' ? 'cancelled' : result.status === 'completed' ? 'completed' : 'failed', turnId)
        if (!retained) db.prepare("UPDATE message SET status=? WHERE turnId=? AND role='agent' AND status='running'")
          .run(result.status === 'completed' ? 'unknown' : result.status, turnId)
        if (retained) {
          const ids = JSON.stringify(task.background.snapshot().map(row => row.id))
          db.prepare("UPDATE message SET status='failed' WHERE turnId=? AND status='running' AND id NOT IN (SELECT value FROM json_each(?))").run(turnId, ids)
        } else db.prepare("UPDATE message SET status='failed' WHERE turnId=? AND status='running'").run(turnId)
        setStatus.run(retained ? 'background' : result.status, result.error || '', now(), turnId)
        // A failed handshake or prompt must not consume the pending context.
        if (result.status === 'completed') {
          db.prepare(`UPDATE providerSession SET seenSeq=coalesce((SELECT max(seq) FROM message WHERE turnId=?),seenSeq)
            WHERE threadId=? AND provider=?`).run(turnId, threadId, task.instanceId)
        }
        db.prepare('UPDATE thread SET updatedAt=? WHERE id=?').run(now(), threadId)
      })
      if (advance) continued = follow.advance(turnId, start)
    } catch {
      runner.release?.(threadId)
      // Never publish a terminal state we could not persist. Recovery retains the lock.
      push(true)
      return
    }
    push()
    background.schedule()
    if (!continued && !background.snapshot(threadId).backgroundWaiting && (result.status === 'completed' || result.status === 'failed')) notice(result.status)
  }

  async function shutdown() {
    background.shutdown()
    for (const task of live.values()) task.controller.abort()
    await Promise.allSettled([...live.values()].map(task => task.done))
  }
  return { start, control, background: background.snapshot, followUp: follow.request, canSteer: id => live.get(id)?.steer !== null, assertIdle, shutdown }
}

function* segments(value) {
  for (let i = 0; i < value.length;) {
    let next = i + limits.maxMessageChars
    if (next < value.length && /[\ud800-\udbff]/.test(value[next - 1])) next--
    yield value.slice(i, next)
    i = next
  }
}
