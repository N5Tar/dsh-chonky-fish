import { randomUUID } from 'node:crypto'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { createTaskAdapterRegistry } from '../../../shared/task-adapters/registry.js'
import { normalizeGitHubRepositoryUrl } from '../../../shared/task-adapters/github.js'
import { classifyTaskComment, shouldAutoDispatch,
  transitionTaskStatus } from '../../../../core/modules/work-tasks/index.js'
import { formatTaskComment, parseTaskComment } from '../../../../core/modules/work-tasks/algorithms/comment-signature.js'
import { now, reject } from '../database.js'
import { redactSecrets } from '../memories/algorithms/redact.js'

const MAX_COMMENTS = 50
const MAX_TEXT = 20000
const GITHUB_LOGIN = /^[A-Za-z0-9-]{1,39}$/
function failure(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}
function connectionFailure(error) {
  const code = error?.code
  if (code === 'AUTH_REQUIRED') return failure(code, 'GitHub 授权缺失或已失效，请先登录 GitHub CLI 或配置访问令牌。')
  if (code === 'NOT_FOUND') return failure(code, '仓库不存在，或当前账号没有访问权限。')
  if (code === 'TIMEOUT') return failure(code, '连接超时，请检查网络后重试。')
  if (code === 'INVALID_ASSIGNEE') return failure(code, 'GitHub 用户名格式无效，请填写 GitHub login（不能填写邮箱）。')
  if (code === 'INVALID_HOST' || code === 'INVALID_REMOTE_REF' || code === 'INVALID_REPOSITORY_URL')
    return failure('INVALID_REPOSITORY_URL', '仓库地址无效，请填写 HTTPS 仓库地址，例如 https://github.com/owner/repo。')
  return failure('REMOTE_ERROR', '无法连接 GitHub，请检查授权、仓库权限和网络后重试。')
}
function requireString(value, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) reject('任务请求格式无效。')
  return value.trim()
}

export function createTaskStore({ db, transaction, adapters, enabled = () => false, push = () => {},
  projectPath, workspaces, dispatchTask = async () => { throw new Error('dispatch unavailable') }, cancelTask = () => {},
  reportDelivery = async () => ({ commits: [], changed: false }), startGitHubLogin = async () => { throw failure('TERMINAL_UNAVAILABLE', '无法打开交互式终端。') }, nowMs = Date.now }) {
  const registry = adapters?.get ? adapters : createTaskAdapterRegistry(adapters || [])
  const queues = new Map(), active = new Map(), prLocks = new Map(), syncFlights = new Map(), commentRetries = new Map(), turnReports = new Map(), cancelledTurns = new Set()
  const configRow = db.prepare('SELECT * FROM projectTaskConfig WHERE projectId=?')
  const getTask = db.prepare('SELECT * FROM workTask WHERE id=? AND projectId=?')
  const taskByExternal = db.prepare('SELECT * FROM workTask WHERE projectId=? AND adapter=? AND externalId=?')
  const insertTask = db.prepare(`INSERT INTO workTask(id,projectId,adapter,remoteHost,remoteRef,externalId,number,url,title,body,remoteState,status,remoteUpdatedAt,updatedAt)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(projectId,adapter,externalId) DO UPDATE SET number=excluded.number,url=excluded.url,
    title=excluded.title,body=excluded.body,remoteState=excluded.remoteState,status=excluded.status,
    remoteUpdatedAt=max(workTask.remoteUpdatedAt,excluded.remoteUpdatedAt),updatedAt=excluded.updatedAt`)
  let recovered = false
  function recover() {
    if (recovered || !enabled()) return
    db.prepare(`UPDATE workTask SET status='failed',activeTurnId='',lastError='进程重启中断，可点击重试',updatedAt=?
      WHERE (status='running' OR (status='needs_human' AND activeTurnId<>'')) AND NOT EXISTS(
        SELECT 1 FROM turn t WHERE t.id=coalesce(nullif(workTask.activeTurnId,''),
          (SELECT h.turnId FROM thread h WHERE h.id=workTask.threadId)) AND t.threadId=workTask.threadId
          AND t.status IN ('starting','running','waiting','cancelling','background'))`)
      .run(nowMs())
    // A process can stop after inserting a local comment and before contacting the
    // adapter. Keep its CID and make the row explicitly retryable after restart.
    db.prepare("UPDATE workTaskComment SET syncState='failed' WHERE syncState='pending' AND externalCommentId IS NULL")
      .run()
    recovered = true
  }
  const poller = setInterval(() => {
    if (!enabled()) return
    for (const { projectId } of db.prepare("SELECT projectId FROM projectTaskConfig WHERE adapter<>''").all()) sync(projectId).catch(() => {})
  }, DESKTOP.work.tasks.pollIntervalMs)
  poller.unref?.()

  function config(projectId, create = false) {
    let row = configRow.get(projectId)
    if (!row && create) {
      const time = nowMs()
      db.prepare(`INSERT INTO projectTaskConfig(projectId,updatedAt) SELECT id,? FROM project WHERE id=?`).run(time, projectId)
      row = configRow.get(projectId)
    }
    if (!row) reject('项目任务连接尚未配置。')
    return row
  }
  function adapterFor(row) {
    const adapter = registry.get(row.adapter)
    if (!adapter) reject('当前项目的任务适配器不可用。')
    return adapter
  }
  function assertTaskBinding(row,item) {
    if (!item || item.adapter !== row.adapter || item.remoteHost !== row.remoteHost || item.remoteRef !== row.remoteRef) reject('该任务属于旧的远端连接，禁止执行远端写入。')
  }
  function wire(row) {
    return { ...row, autoDispatch: !!row.autoDispatch, initialized: !!row.initialized,
      syncCursor: Number(row.syncCursor) || 0, syncHighWater: Number(row.syncHighWater) || 0, syncPage: Number(row.syncPage) || 1,
      lastSyncAt: row.lastSyncAt == null ? null : Number(row.lastSyncAt) }
  }
  function task(row) {
    return { ...row, remoteUpdatedAt: Number(row.remoteUpdatedAt) || 0, updatedAt: Number(row.updatedAt) || 0 }
  }
  function hasPendingHumanComment(item, row) {
    if (!item || !row || item.projectId !== row.projectId || item.adapter !== row.adapter || item.remoteHost !== row.remoteHost
      || item.remoteRef !== row.remoteRef || item.remoteState !== 'open' || !['needs_human','in_review'].includes(item.status)
      || item.activeTurnId || !row.authenticatedUser || row.assignee !== row.authenticatedUser) return false
    return Boolean(db.prepare(`SELECT 1 FROM workTaskComment c WHERE c.taskId=? AND c.externalCommentId IS NOT NULL
      AND c.syncState='synced' AND c.role='human' AND c.author=?
      AND c.rowid>coalesce((SELECT cursor.rowid FROM workTaskComment cursor WHERE cursor.taskId=? AND cursor.id=?),0)
      LIMIT 1`).get(item.id,row.authenticatedUser,item.id,item.lastHandledCommentId))
  }
  function taskCwd(projectId,item) {
    if (item.threadId) {
      const checkout = db.prepare('SELECT id,path FROM checkout WHERE threadId=?').get(item.threadId)
      if (checkout?.path) {
        try { return workspaces.detailsContext({projectId,threadId:item.threadId,workspaceId:checkout.id}).cwd }
        catch { return null }
      }
      if (item.branch) return null
    }
    return projectPath(projectId)
  }
  function comments(taskId, before, limit = MAX_COMMENTS, row, item) {
    const cap = Math.max(1, Math.min(MAX_COMMENTS, Number.isInteger(limit) ? limit : MAX_COMMENTS))
    const rows = before ? db.prepare(`SELECT rowid AS localRowid,* FROM workTaskComment WHERE taskId=? AND rowid<? ORDER BY rowid DESC LIMIT ?`).all(taskId,Number(before),cap+1)
      : db.prepare('SELECT rowid AS localRowid,* FROM workTaskComment WHERE taskId=? ORDER BY rowid DESC LIMIT ?').all(taskId,cap+1)
    const hasMore = rows.length > cap
    const page = rows.slice(0,cap).reverse()
      return { comments: page.map(({ localRowid,...comment }) => {
        const parsed = parseTaskComment(comment.body)
        const local = !!parsed && parsed.taskId === item?.id && parsed.commentId === comment.id && parsed.role === comment.role
        const canRetry = local && comment.syncState === 'failed' && comment.externalCommentId == null && ['human','agent'].includes(comment.role) &&
          !!row?.authenticatedUser && comment.author === row.authenticatedUser && item?.adapter === row.adapter &&
          item?.remoteHost === row.remoteHost && item?.remoteRef === row.remoteRef
        return { ...comment, body: parsed?.body ?? comment.body, local, canRetry }
      }),
      nextBefore: hasMore ? page[0]?.localRowid ?? null : null }
  }
  function list(input = {}) {
    const projectSql = `SELECT p.id projectId,p.name,p.path,c.adapter,c.remoteHost,c.remoteRef,c.assignee,c.authenticatedUser,c.autoDispatch,c.initialized,
      c.defaultProvider,c.defaultBranch,c.syncCursor,c.lastSyncAt,c.lastSyncError FROM project p LEFT JOIN projectTaskConfig c ON c.projectId=p.id`
    const projects = input.projectId ? db.prepare(projectSql+' WHERE p.id=?').all(input.projectId)
      : db.prepare(projectSql+' ORDER BY p.pinned DESC,p.rowid DESC').all()
    const columns = 'id,projectId,adapter,externalId,number,url,title,remoteState,status,threadId,activeTurnId,branch,prNumber,prUrl,lastError,remoteUpdatedAt,updatedAt'
    const rows = input.projectId ? db.prepare(`SELECT ${columns} FROM workTask WHERE projectId=? ORDER BY updatedAt DESC,id LIMIT 200`).all(input.projectId)
      : db.prepare(`SELECT ${columns} FROM workTask ORDER BY updatedAt DESC,id LIMIT 200`).all()
    return { projects: projects.map(item => ({ ...item, config: item.adapter === null ? null : wire(item) })), tasks: rows.map(task) }
  }
  function saveConfig(projectId, value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) reject('任务连接配置无效。')
    const adapter = requireString(value.adapter, 64)
    if (!registry.get(adapter)) reject('任务适配器不可用。')
    const remoteRef = requireString(value.remoteRef, 300), assignee = requireString(value.assignee, 200)
    const remoteHost = typeof value.remoteHost === 'string' && value.remoteHost.trim() ? value.remoteHost.trim().toLowerCase() : 'github.com'
    if (value.autoDispatch !== undefined && typeof value.autoDispatch !== 'boolean') reject('自动接单设置无效。')
    const old = config(projectId, true), time = nowMs()
    const bindingChanged = old.adapter !== adapter || old.remoteHost !== remoteHost || old.remoteRef !== remoteRef
    const syncWindowChanged = bindingChanged || old.assignee !== assignee
    db.prepare(`UPDATE projectTaskConfig SET adapter=?,remoteHost=?,remoteRef=?,assignee=?,authenticatedUser=?,autoDispatch=?,defaultProvider=?,defaultBranch=?,initialized=CASE WHEN ? THEN 0 ELSE initialized END,
      syncCursor=CASE WHEN ? THEN 0 ELSE syncCursor END,syncHighWater=CASE WHEN ? THEN 0 ELSE syncHighWater END,
      syncPage=CASE WHEN ? THEN 1 ELSE syncPage END,
      updatedAt=?,lastSyncError=''
      WHERE projectId=?`).run(adapter,remoteHost,remoteRef,assignee,old.adapter === adapter && old.remoteHost === remoteHost && old.remoteRef === remoteRef ? old.authenticatedUser : '',
      Number(value.autoDispatch ?? !!old.autoDispatch), typeof value.defaultProvider === 'string' ? value.defaultProvider.slice(0,100) : old.defaultProvider,
      typeof value.defaultBranch === 'string' ? value.defaultBranch.slice(0,200) : old.defaultBranch,
      Number(syncWindowChanged),Number(syncWindowChanged),Number(syncWindowChanged),Number(syncWindowChanged),time,projectId)
    if (syncWindowChanged) db.prepare('DELETE FROM projectTaskCommentSync WHERE projectId=?').run(projectId)
    return wire(config(projectId))
  }
  function validateConfig(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) reject('任务连接配置无效。')
    const adapter = requireString(value.adapter,64)
    if (!registry.get(adapter)) reject('任务适配器不可用。')
    let remoteHost, remoteRef
    if (adapter === 'github' && value.repositoryUrl !== undefined) {
      try { ({ remoteHost, remoteRef } = normalizeGitHubRepositoryUrl(value.repositoryUrl)) }
      catch (error) { throw connectionFailure(error) }
    } else {
      remoteRef = requireString(value.remoteRef,300)
      remoteHost = typeof value.remoteHost === 'string' && value.remoteHost.trim() ? value.remoteHost.trim().toLowerCase() : 'github.com'
    }
    const assignee = typeof value.assignee === 'string' ? value.assignee.trim() : ''
    if (adapter === 'github' && assignee && !GITHUB_LOGIN.test(assignee)) throw failure('INVALID_ASSIGNEE', 'GitHub 用户名格式无效，请填写 GitHub login（不能填写邮箱）。')
    return { adapter,remoteHost,remoteRef,assignee }
  }
  async function verify(row, adapter) {
    const result = await adapter.testConnection({ remoteHost:row.remoteHost,remoteRef: row.remoteRef,assignee:row.assignee })
    if (!result?.authenticatedUser || typeof result.authenticatedUser !== 'string') reject('适配器未返回经过验证的账号。')
    const current = config(row.projectId)
    if (current.adapter !== row.adapter || current.remoteHost !== row.remoteHost || current.remoteRef !== row.remoteRef || current.assignee !== row.assignee) reject('任务连接配置已变化，请刷新后重试。')
    db.prepare('UPDATE projectTaskConfig SET authenticatedUser=?,lastSyncError=?,updatedAt=? WHERE projectId=?')
      .run(result.authenticatedUser,'',nowMs(),row.projectId)
    return result.authenticatedUser
  }
  function clearAuthOnFailure(projectId,error) {
    if (error?.code === 'AUTH_REQUIRED') {
      db.prepare("UPDATE projectTaskConfig SET authenticatedUser='',lastSyncError='认证已失效',updatedAt=? WHERE projectId=?").run(nowMs(),projectId)
      push()
    }
  }
  function putRemote(row, change) {
    const data = change.task
    if (!data || typeof data.externalId !== 'string' || typeof data.title !== 'string') return null
    const prior = taskByExternal.get(row.projectId,row.adapter,data.externalId)
    const sameBinding = !prior || prior.remoteHost === row.remoteHost && prior.remoteRef === row.remoteRef
    if (!sameBinding) return null
    const preserve = prior && (prior.status !== 'inbox' || prior.prUrl)
    const closedDone = data.remoteState === 'closed' && (!prior || prior.status === 'inbox')
    const preservedStatus = prior?.prUrl ? 'done' : prior?.status
    const id = prior?.id || randomUUID(), stamp = nowMs()
    insertTask.run(id,row.projectId,row.adapter,row.remoteHost,row.remoteRef,data.externalId,String(data.number ?? ''),data.url || '',data.title.slice(0,500),
      (data.body || '').slice(0,MAX_TEXT),data.remoteState === 'closed' ? 'closed' : 'open',preserve ? preservedStatus : closedDone ? 'done' : 'inbox',
      Number(data.remoteUpdatedAt) || 0,stamp)
    const saved = getTask.get(id,row.projectId)
    for (const remote of change.comments || []) {
      if (remote.externalCommentId == null) continue
      const parsed = parseTaskComment(remote.body || '')
      const existing = db.prepare('SELECT id FROM workTaskComment WHERE taskId=? AND externalCommentId=?').get(id,String(remote.externalCommentId))
      if (existing) continue
      const classified = classifyTaskComment({ body:remote.body || '',author:remote.author,externalCommentId:String(remote.externalCommentId),authenticatedUser:row.authenticatedUser })
      const role = classified.role
      const safeCid = parsed?.taskId === id && parsed.role === role && remote.author === row.authenticatedUser &&
        db.prepare('SELECT 1 FROM workTaskComment WHERE id=? AND taskId=? AND role=? AND author=?').get(parsed.commentId,id,role,row.authenticatedUser)
      db.prepare(`INSERT OR IGNORE INTO workTaskComment(id,taskId,externalCommentId,author,role,body,syncState,createdAt)
        VALUES(?,?,?,?,?,?, 'synced',?)`).run(safeCid ? parsed.commentId : randomUUID(),id,String(remote.externalCommentId),String(remote.author || '').slice(0,200),role,
        classified.body.slice(0,MAX_TEXT),Number(remote.createdAt) || stamp)
      if (safeCid) db.prepare("UPDATE workTaskComment SET syncState='synced',externalCommentId=? WHERE id=? AND taskId=?").run(String(remote.externalCommentId),parsed.commentId,id)
    }
    return { inserted: !prior, task: task(getTask.get(id,row.projectId)) }
  }
  async function syncNow(projectId) {
    if (!enabled()) reject('任务中心未启用或未授权。')
    recover()
    let row = config(projectId), adapter = adapterFor(row)
    try {
      const authenticatedUser = await verify(row,adapter)
      row = config(projectId)
      const commentPages = db.prepare('SELECT issueNumber,nextPage FROM projectTaskCommentSync WHERE projectId=? AND adapter=? ORDER BY issueNumber')
        .all(projectId,row.adapter).map(item => ({ issueNumber:item.issueNumber,nextPage:Number(item.nextPage) }))
      const result = await adapter.listChanges({ remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee,
        since:Number(row.syncCursor)||0,syncHighWater:Number(row.syncHighWater)||0,syncPage:Number(row.syncPage)||1,commentPages })
      if (result.authenticatedUser && result.authenticatedUser !== authenticatedUser) reject('任务认证账号发生变化，请重新验证连接。')
      const latest = config(projectId)
      if (latest.adapter !== row.adapter || latest.remoteHost !== row.remoteHost || latest.remoteRef !== row.remoteRef || latest.assignee !== row.assignee) reject('任务连接配置已变化，请刷新后重试。')
      let added = 0, updated = 0
      const autoDispatch = !!row.initialized && !!row.autoDispatch
      const dispatchIds = [], resumeIds = []
      transaction(() => {
        for (const issueNumber of result.commentDone || []) {
          db.prepare('DELETE FROM projectTaskCommentSync WHERE projectId=? AND adapter=? AND issueNumber=?').run(projectId,row.adapter,String(issueNumber))
        }
        for (const progress of result.commentProgress || []) {
          db.prepare(`INSERT INTO projectTaskCommentSync(projectId,adapter,issueNumber,nextPage,updatedAt) VALUES(?,?,?,?,?)
            ON CONFLICT(projectId,adapter,issueNumber) DO UPDATE SET nextPage=excluded.nextPage,updatedAt=excluded.updatedAt`)
            .run(projectId,row.adapter,String(progress.issueNumber),Number(progress.nextPage),nowMs())
        }
        for (const change of result.changes || []) {
          const outcome = putRemote(row,change)
          if (outcome) {
            outcome.inserted ? added++ : updated++
            if (outcome.inserted && shouldAutoDispatch({ initialized:!!row.initialized,autoDispatch,existing:false,
              remoteState:change.task?.remoteState,status:'inbox' })) dispatchIds.push(outcome.task.id)
          }
        }
        const settled = db.prepare(`SELECT * FROM workTask WHERE projectId=? AND adapter=? AND remoteHost=? AND remoteRef=?
          AND remoteState='open' AND status IN ('needs_human','in_review') AND activeTurnId=''`)
          .all(projectId,row.adapter,row.remoteHost,row.remoteRef)
        for (const item of settled) if (hasPendingHumanComment(item,row)) resumeIds.push(item.id)
        const complete = result.complete !== false
        const cursor = complete ? Math.max(Number(row.syncCursor)||0,Number(row.syncHighWater)||0,Number(result.cursor)||0) : Number(row.syncCursor)||0
        const highWater = complete ? 0 : Math.max(Number(row.syncHighWater)||0,Number(result.cursor)||0)
        db.prepare('UPDATE projectTaskConfig SET initialized=?,syncCursor=?,syncHighWater=?,syncPage=?,lastSyncAt=?,lastSyncError=\'\',authenticatedUser=?,updatedAt=? WHERE projectId=?')
          .run(Number(!!row.initialized || complete),cursor,highWater,complete ? 1 : Number(result.nextPage) || Number(row.syncPage) || 1,
            nowMs(),authenticatedUser,nowMs(),projectId)
      })
      for (const id of dispatchIds) enqueue(projectId,id,'auto')
      for (const id of resumeIds) enqueue(projectId,id,'comment')
      push()
      return { added,updated }
    } catch (error) {
      clearAuthOnFailure(projectId,error)
      if (error?.code !== 'AUTH_REQUIRED') {
        db.prepare("UPDATE projectTaskConfig SET lastSyncError='同步失败',updatedAt=? WHERE projectId=?").run(nowMs(),projectId)
        push()
      }
      throw error
    }
  }
  function sync(projectId) {
    const existing = syncFlights.get(projectId)
    if (existing) return existing
    const flight = syncNow(projectId).finally(() => syncFlights.delete(projectId))
    syncFlights.set(projectId,flight)
    return flight
  }
  async function postComment(projectId, taskId, body, role = 'human') {
    const row = config(projectId), item = getTask.get(taskId,projectId)
    if (!item) reject('任务不存在。')
    assertTaskBinding(row,item)
    if (typeof body !== 'string' || !body.trim() || body.length > MAX_TEXT || body.includes('\0')) reject('评论内容无效。')
    body = redactSecrets(body).slice(0,MAX_TEXT).trim()
    if (!body) reject('评论内容无效。')
    const authenticatedUser = row.authenticatedUser
    if (!authenticatedUser) reject('请先验证本机评论账号。')
    const id = randomUUID(), stamp = nowMs(), signed = formatTaskComment({ body:body.trim(),role,taskId,commentId:id })
    db.prepare(`INSERT INTO workTaskComment(id,taskId,author,role,body,syncState,createdAt) VALUES(?,?,?,?,?,'pending',?)`)
      .run(id,taskId,authenticatedUser,role,signed,stamp)
    push()
    try {
      const adapter = adapterFor(row), verified = await verify(row,adapter)
      if (verified !== authenticatedUser) reject('本机评论账号已变化，请重新验证连接。')
      const current = config(projectId), currentTask = getTask.get(taskId,projectId)
      if (current.adapter !== row.adapter || current.remoteHost !== row.remoteHost || current.remoteRef !== row.remoteRef ||
          !currentTask || currentTask.adapter !== row.adapter || currentTask.remoteHost !== row.remoteHost || currentTask.remoteRef !== row.remoteRef) {
        reject('任务连接配置已变化，请刷新后重试。')
      }
      await sendComment(row,item,{id,taskId,body:signed},adapter)
      const updated = getTask.get(taskId,projectId)
      if (role === 'human' && hasPendingHumanComment(updated,{...row,authenticatedUser})) enqueue(projectId,taskId,'comment')
    } catch (error) {
      clearAuthOnFailure(projectId,error)
      const changed = db.prepare("UPDATE workTaskComment SET syncState='failed' WHERE id=? AND taskId=? AND externalCommentId IS NULL AND syncState='pending'").run(id,taskId)
      if (changed.changes) push()
      throw error
    }
    push(); return { id,taskId,role,body:body.trim(),syncState:'synced',createdAt:stamp }
  }
  async function sendComment(row,item,comment,adapter) {
    try {
      const result = await adapter.postComment({remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee},item.number,comment.body)
      if (typeof result?.externalCommentId !== 'string' || !result.externalCommentId || result.externalCommentId === 'undefined') reject('远端未返回有效评论 ID。')
      const saved = db.prepare("UPDATE workTaskComment SET externalCommentId=?,syncState='synced' WHERE id=? AND taskId=? AND externalCommentId IS NULL")
        .run(result.externalCommentId,comment.id || comment.commentId,comment.taskId)
      if (saved.changes) return result
      const confirmed = db.prepare('SELECT externalCommentId,syncState FROM workTaskComment WHERE id=? AND taskId=?')
        .get(comment.id || comment.commentId,comment.taskId)
      if (confirmed?.syncState === 'synced' && confirmed.externalCommentId != null) return { ...result,externalCommentId:confirmed.externalCommentId }
      reject('评论本地状态已变化，请刷新后重试。')
    } catch (error) {
      const confirmed = db.prepare('SELECT externalCommentId,syncState FROM workTaskComment WHERE id=? AND taskId=?')
        .get(comment.id || comment.commentId,comment.taskId)
      if (confirmed?.syncState === 'synced' && confirmed.externalCommentId != null) return {externalCommentId:confirmed.externalCommentId}
      db.prepare("UPDATE workTaskComment SET syncState='failed' WHERE id=? AND taskId=? AND externalCommentId IS NULL")
        .run(comment.id || comment.commentId,comment.taskId)
      push()
      throw error
    }
  }
  async function retryComment(projectId, taskId, commentId) {
    const key = `${projectId}:${taskId}:${commentId}`
    if (commentRetries.has(key)) return commentRetries.get(key)
    const job = (async () => {
      const row = config(projectId), item = getTask.get(taskId,projectId)
      if (!item) reject('任务不存在。')
      assertTaskBinding(row,item)
      const comment = db.prepare('SELECT * FROM workTaskComment WHERE id=? AND taskId=?').get(commentId,taskId)
      const parsed = parseTaskComment(comment?.body)
      if (!comment || comment.syncState !== 'failed' || comment.externalCommentId != null || !['human','agent'].includes(comment.role) ||
          !row.authenticatedUser || comment.author !== row.authenticatedUser ||
          parsed?.taskId !== taskId || parsed?.commentId !== comment.id || parsed?.role !== comment.role) reject('该评论不可重试。')
      const adapter = adapterFor(row)
      if (typeof adapter.findCommentByCid !== 'function') reject('此任务适配器不支持安全评论重试。')
      const auth = await verify(row,adapter)
      if (auth !== comment.author) reject('本机评论账号已变化，请重新验证连接。')
      const latest = config(projectId), current = getTask.get(taskId,projectId)
      assertTaskBinding(latest,current)
      const still = db.prepare('SELECT * FROM workTaskComment WHERE id=? AND taskId=?').get(commentId,taskId)
      if (!still || still.syncState !== 'failed' || still.externalCommentId != null) reject('评论同步状态已变化，请刷新后重试。')
      const adapterConfig = { remoteHost:latest.remoteHost,remoteRef:latest.remoteRef,assignee:latest.assignee }
      const existing = await adapter.findCommentByCid(adapterConfig,current.number,taskId,commentId,parsed.role)
      if (existing && existing.author !== auth) reject('远端存在同 CID 但作者不匹配，已停止重发。')
      const latestRow = config(projectId), latestTask = getTask.get(taskId,projectId)
      if (latestRow.adapter !== row.adapter || latestRow.remoteHost !== row.remoteHost || latestRow.remoteRef !== row.remoteRef ||
          latestRow.authenticatedUser !== auth || !latestTask || latestTask.adapter !== row.adapter ||
          latestTask.remoteHost !== row.remoteHost || latestTask.remoteRef !== row.remoteRef) {
        reject('任务连接配置已变化，请刷新后重试。')
      }
      const reconciled = db.prepare('SELECT * FROM workTaskComment WHERE id=? AND taskId=?').get(commentId,taskId)
      if (reconciled?.syncState === 'synced' && reconciled.externalCommentId != null) {
        return {id:reconciled.id,taskId:reconciled.taskId,externalCommentId:reconciled.externalCommentId,author:reconciled.author,
          role:reconciled.role,body:parsed.body,syncState:'synced',createdAt:Number(reconciled.createdAt)||0,local:true,canRetry:false}
      }
      if (!reconciled || reconciled.syncState !== 'failed' || reconciled.externalCommentId != null) reject('评论同步状态已变化，请刷新后重试。')
      if (existing) {
        if (typeof existing.externalCommentId !== 'string' || !existing.externalCommentId) reject('远端未返回有效评论 ID。')
        db.prepare("UPDATE workTaskComment SET externalCommentId=?,syncState='synced' WHERE id=? AND taskId=? AND externalCommentId IS NULL")
          .run(String(existing.externalCommentId),commentId,taskId)
      } else {
        const claimed = db.prepare("UPDATE workTaskComment SET syncState='pending' WHERE id=? AND taskId=? AND syncState='failed' AND externalCommentId IS NULL")
          .run(commentId,taskId)
        if (claimed.changes) {
          push()
          await sendComment(latestRow,latestTask,{id:commentId,taskId,body:still.body},adapter)
        } else {
          const confirmed = db.prepare('SELECT * FROM workTaskComment WHERE id=? AND taskId=?').get(commentId,taskId)
          if (confirmed?.syncState !== 'synced' || confirmed.externalCommentId == null ||
              !String(confirmed.externalCommentId).trim() || String(confirmed.externalCommentId) === 'undefined') {
            reject('评论同步状态已变化，请刷新后重试。')
          }
        }
      }
      const saved = db.prepare('SELECT * FROM workTaskComment WHERE id=? AND taskId=?').get(commentId,taskId)
      push()
      if (saved?.role === 'human' && hasPendingHumanComment(getTask.get(taskId,projectId),{...latestRow,authenticatedUser:auth})) enqueue(projectId,taskId,'comment')
      return { id:saved.id,taskId:saved.taskId,externalCommentId:saved.externalCommentId,author:saved.author,role:saved.role,
        body:parsed.body,syncState:saved.syncState,createdAt:Number(saved.createdAt)||0,local:true,canRetry:false }
    })().catch(error => { clearAuthOnFailure(projectId,error); throw error }).finally(() => commentRetries.delete(key))
    commentRetries.set(key,job)
    return job
  }
  function enqueue(projectId, taskId, reason) {
    const key = `${projectId}:${taskId}`
    if (active.has(key)) return active.get(key).promise
    if ([...(queues.get(projectId) || [])].some(item => item.key === key)) return [...queues.get(projectId)].find(item => item.key === key).promise
    const row = config(projectId), item = getTask.get(taskId,projectId)
    const resumableComment = reason === 'comment' && ['needs_human','in_review'].includes(item?.status)
    if (!item || item.remoteState === 'closed' || row.assignee !== row.authenticatedUser || !row.authenticatedUser ||
      (!resumableComment && item.status !== 'inbox' && item.status !== 'failed')) return null
    let resolve
    const promise = new Promise(done => { resolve = done })
    const queue = queues.get(projectId) || []
    const entry = { key,taskId,reason,promise,resolve }
    if (reason === 'comment') queue.unshift(entry)
    else queue.push(entry)
    queues.set(projectId,queue)
    pump(projectId); return promise
  }
  function pump(projectId) {
    const queue = queues.get(projectId) || []
    if ([...active.values()].some(item => item.projectId === projectId) || !queue.length) return
    const entry = queue.shift()
    if (!queue.length) queues.delete(projectId)
    entry.projectId = projectId
    active.set(entry.key,entry)
    let holdSlot = false
    Promise.resolve().then(async () => {
      let row = config(projectId)
      const adapter = adapterFor(row), authenticatedUser = await verify(row,adapter)
      if (row.assignee !== authenticatedUser) reject('当前监听账号与已验证账号不一致，禁止派发。')
      if (entry.cancelled) return null
      row = config(projectId)
      const item = getTask.get(entry.taskId,projectId)
      const resumableComment = entry.reason === 'comment' && ['needs_human','in_review'].includes(item?.status) && !item?.activeTurnId
      const eligible = item && item.adapter === row.adapter && item.remoteHost === row.remoteHost && item.remoteRef === row.remoteRef
        && item.remoteState === 'open' && (resumableComment || item.status === 'inbox' || item.status === 'failed')
      if (!eligible || row.assignee !== row.authenticatedUser || !row.authenticatedUser) return { rejectedBeforeStart:true }
      return dispatchTask({ projectId,task:task(item),reason:entry.reason })
    })
      .then(result => {
        if (result?.rejectedBeforeStart) {
          entry.resolve(null)
          push()
          return
        }
        if (entry.cancelled) {
          if (result?.threadId && result?.turnId) {
            entry.threadId = result.threadId
            entry.turnId = result.turnId
            holdSlot = true
            cancelledTurns.add(result.turnId)
            try { Promise.resolve(cancelTask(result.threadId,result.turnId)).catch(() => {}) } catch { /* settlement still owns the task */ }
          } else {
            db.prepare("UPDATE workTask SET status='inbox',activeTurnId='',updatedAt=? WHERE id=?").run(nowMs(),entry.taskId)
          }
          entry.resolve(null)
          push()
          return
        }
        if (result?.threadId) {
          entry.threadId = result.threadId
          entry.turnId = result.turnId || getTask.get(entry.taskId,projectId)?.activeTurnId || ''
        }
        if (result?.waitForSettlement && result?.threadId) { entry.threadId = result.threadId; holdSlot = true }
        entry.resolve(result)
        if (result?.threadId) push()
      }, () => {
        db.prepare("UPDATE workTask SET status='failed',lastError='执行中断',updatedAt=? WHERE id=?").run(nowMs(),entry.taskId)
        entry.resolve(null); push()
      }).finally(() => { if (!holdSlot) { active.delete(entry.key); pump(projectId) } })
  }
  function releaseTurn(threadId, turnId, startNext = true) {
    const projects = new Set()
    for (const [key,entry] of active) if (entry.threadId === threadId && entry.turnId === turnId) {
      active.delete(key)
      projects.add(entry.projectId)
    }
    if (startNext) for (const projectId of projects) pump(projectId)
  }
  async function approve(projectId, taskId, delivery) {
    const key = `${projectId}:${taskId}`, previous = prLocks.get(key)
    if (previous) return previous
    const job = (async () => {
      const row = config(projectId), item = getTask.get(taskId,projectId)
      if (!item || item.status !== 'in_review') reject('仅可验收待确认任务。')
      assertTaskBinding(row,item)
      const adapter = adapterFor(row), auth = await verify(row,adapter)
      if (row.assignee !== auth) reject('当前监听账号与已验证账号不一致，禁止验收写入。')
      if (item.prUrl) return { task:task(item),pr:{number:item.prNumber,url:item.prUrl} }
      if (!adapter.capabilities?.pullRequest || !item.branch) {
        if (!adapter.closeTask) reject('此适配器不支持关闭任务。')
        await adapter.closeTask({ remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee },item.number)
        db.prepare("UPDATE workTask SET status='done',remoteState='closed',updatedAt=? WHERE id=?").run(nowMs(),taskId)
        push(); return { task:task(getTask.get(taskId,projectId)),pr:null }
      }
      const branch = item.branch
      const base = requireString(delivery?.base,200), title = requireString(delivery?.title,500)
      let pr = await adapter.findPullRequest({ remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee },{ head:branch,base })
      if (pr?.url && pr?.number) {
        db.prepare("UPDATE workTask SET status='done',prNumber=?,prUrl=?,updatedAt=? WHERE id=?").run(String(pr.number),pr.url,nowMs(),taskId)
        push(); return { task:task(getTask.get(taskId,projectId)),pr }
      }
      const path = taskCwd(projectId,item)
      if (!path) reject('项目目录不可用。')
      await reportDelivery({ projectId,path,task:{...item,defaultBranch:row.defaultBranch},baseline:item.deliveryBaseline,mode:'push',branch })
      try { pr = await adapter.createPullRequest({ remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee },{ head:branch,base,title,body:`Closes #${String(item.number).replace(/^#/,'')}` }) }
      catch (error) { pr = await adapter.findPullRequest({ remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee },{head:branch,base}); if (!pr) throw error }
      if (!pr?.url || !pr?.number) reject('远端未返回有效的 PR。')
      db.prepare("UPDATE workTask SET status='done',prNumber=?,prUrl=?,updatedAt=? WHERE id=?").run(String(pr.number),pr.url,nowMs(),taskId)
      push(); return { task:task(getTask.get(taskId,projectId)),pr }
    })().catch(error => { clearAuthOnFailure(projectId,error); throw error }).finally(() => prLocks.delete(key))
    prLocks.set(key,job); return job
  }
  async function handle(input) {
    if (!enabled()) reject('任务中心未启用或未授权。')
    recover()
    if (!input || typeof input !== 'object' || Array.isArray(input)) reject('任务请求格式无效。')
    const { action,projectId,taskId } = input
    if (action !== 'list') requireString(projectId,200)
    switch (action) {
      case 'list': return list(input)
      case 'detect': {
        const path = projectPath(projectId); if (!path) reject('项目目录不可用。')
        const found = await Promise.all(registry.list().map(async adapter => ({ adapter:adapter.id, ...(await adapter.detectFromProject?.(path) || {}) })))
        return { detections:found }
      }
      case 'testConnection': {
        const candidate = validateConfig(input.config), adapter = adapterFor(candidate)
        let result
        try { result = await adapter.testConnection(candidate) } catch (error) { throw connectionFailure(error) }
        if (!result?.authenticatedUser) reject('适配器未返回经过验证的账号。')
        return { authenticatedUser:result.authenticatedUser,defaultBranch:result.defaultBranch || '' }
      }
      case 'login': {
        if (input.adapter !== 'github') throw failure('INVALID_ADAPTER', '请选择 GitHub 任务平台后再登录。')
        const adapter = registry.get('github')
        if (!adapter) throw failure('INVALID_ADAPTER', 'GitHub 任务适配器不可用。')
        const path = projectPath(projectId)
        if (!path) reject('项目目录不可用。')
        let remoteHost
        try { ({ remoteHost } = normalizeGitHubRepositoryUrl(requireString(input.repositoryUrl, 2048))) }
        catch (error) { throw connectionFailure(error) }
        return startGitHubLogin({ host: remoteHost })
      }
      case 'configure': {
        const candidate = validateConfig(input.config), adapter = adapterFor(candidate)
        let verified
        try { verified = await adapter.testConnection(candidate) } catch (error) { throw connectionFailure(error) }
        if (!verified?.authenticatedUser) reject('适配器未返回经过验证的账号。')
        const saved = saveConfig(projectId,{...input.config,...candidate,assignee:candidate.assignee || verified.authenticatedUser,
          defaultBranch:input.config.defaultBranch || verified.defaultBranch || ''})
        db.prepare('UPDATE projectTaskConfig SET authenticatedUser=? WHERE projectId=?').run(verified.authenticatedUser,projectId)
        push(); return { config:wire(config(projectId)) }
      }
      case 'sync': return sync(projectId)
      case 'read': {
        const item = getTask.get(taskId,projectId); if (!item) reject('任务不存在。')
        const row = config(projectId)
        const path = taskCwd(projectId,item)
        const git = workspaces.refs ? (await workspaces.refs(projectId)).git : { isRepo:false }
        const raw = item.adapter === row.adapter && item.remoteHost === row.remoteHost && item.remoteRef === row.remoteRef && path && (!git.isRepo || !!item.branch)
          ? await reportDelivery({projectId,path,task:{...task(item),defaultBranch:row.defaultBranch},baseline:item.deliveryBaseline,mode:'read'}) : { available:false,commits:[] }
        const delivery = { ...raw,defaultBase:row.defaultBranch || raw.base || '',commitCount:raw.commits?.length || 0,testSummary:raw.summary || '' }
        return { task:{...task(item),worktreePath:path}, ...comments(taskId,input.before,input.limit,row,item), delivery }
      }
      case 'comment': return { comment:await postComment(projectId,taskId,input.body,'human') }
      case 'retryComment': return { comment:await retryComment(projectId,taskId,requireString(input.commentId,256)) }
      case 'create': {
        const row = config(projectId), adapter = adapterFor(row), auth = await verify(row,adapter)
        if (row.assignee !== auth) reject('当前监听账号与已验证账号不一致，禁止建单。')
        const title = requireString(input.title,500), body = typeof input.body === 'string' ? input.body.slice(0,MAX_TEXT) : ''
        let remote
        try { remote = await adapter.createTask({remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee},{title,body}) }
        catch (error) { clearAuthOnFailure(projectId,error); throw error }
        const id = randomUUID(), stamp = Number(remote.createdAt)||nowMs()
        db.prepare(`INSERT INTO workTask(id,projectId,adapter,remoteHost,remoteRef,externalId,number,url,title,body,status,remoteUpdatedAt,updatedAt)
          VALUES(?,?,?,?,?,?,?,?,?,?,'inbox',?,?)`).run(id,projectId,row.adapter,row.remoteHost,row.remoteRef,String(remote.externalId),String(remote.number||''),remote.url||'',title,body,stamp,nowMs())
        if (input.dispatch === true) enqueue(projectId,id,'user')
        push(); return { task:task(getTask.get(id,projectId)) }
      }
      case 'dispatch': case 'retry': {
        const item = getTask.get(taskId,projectId); if (!item) reject('任务不存在。')
        assertTaskBinding(config(projectId),item)
        if (action === 'retry' && item.status !== 'failed') reject('仅可重试失败任务。')
        if (action === 'dispatch' && item.status !== 'inbox') reject('仅可派发待处理任务。')
        db.prepare("UPDATE workTask SET status='inbox',lastError='',updatedAt=? WHERE id=?").run(nowMs(),taskId)
        const job = enqueue(projectId,taskId,'user')
        if (!job) reject('账号未通过安全校验，或任务当前不可派发。')
        push(); return { task:task(getTask.get(taskId,projectId)) }
      }
      case 'cancel': {
        const item = getTask.get(taskId,projectId); if (!item) reject('任务不存在。')
        const queue = queues.get(projectId) || []
        const index = queue.findIndex(entry => entry.taskId === taskId)
        const activeEntry = active.get(`${projectId}:${taskId}`)
        if ((!['running','needs_human'].includes(item.status) || !item.activeTurnId) && index < 0 && !activeEntry) reject('仅可停止正在运行或排队中的任务。')
        if (index >= 0) { queue.splice(index,1)[0].resolve(null); if (!queue.length) queues.delete(projectId) }
        if (activeEntry && !item.activeTurnId) activeEntry.cancelled = true
        if (item.activeTurnId && item.threadId) {
          cancelledTurns.add(item.activeTurnId)
          try { await cancelTask(item.threadId,item.activeTurnId) }
          catch (error) { cancelledTurns.delete(item.activeTurnId); throw error }
        } else if (!activeEntry) {
          db.prepare("UPDATE workTask SET status='inbox',activeTurnId='',lastError='',updatedAt=? WHERE id=?").run(nowMs(),taskId)
        }
        push(); return { task:task(getTask.get(taskId,projectId)) }
      }
      case 'approve': return approve(projectId,taskId,input.delivery)
      default: reject('未知的任务操作。')
    }
  }
  async function handleAgent(input, context) {
    if (!enabled()) reject('任务中心未启用或未授权。')
    recover()
    if (!context || typeof context.threadId !== 'string' || typeof context.turnId !== 'string' || typeof context.projectId !== 'string') reject('任务会话身份无效。')
    const verifiedContext = turnContext(context)
    if (Boolean(context.dispatchLocked) !== verifiedContext.dispatchLocked || context.taskId !== verifiedContext.taskId) reject('任务会话身份已变化。')
    const owned = db.prepare('SELECT * FROM workTask WHERE threadId=? AND projectId=?').get(context.threadId,context.projectId)
    if (!input || typeof input !== 'object' || Array.isArray(input) || !['list','read','create','comment','report'].includes(input.command)) reject('FishTask 命令无效。')
    const payload = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}
    if (input.command === 'list') return list({ projectId:context.projectId })
    if (input.command === 'read') {
      const ref = String(payload.id ?? payload.number ?? '').replace(/^#/,'')
      const taskId = db.prepare('SELECT id FROM workTask WHERE projectId=? AND (id=? OR number=? OR number=?) ORDER BY updatedAt DESC LIMIT 1').get(context.projectId,ref,ref,'#'+ref)?.id
      if (!taskId) reject('任务不存在。')
      return handle({ action:'read',projectId:context.projectId,taskId,before:payload.before,limit:payload.limit })
    }
    if (input.command === 'create') {
      return handle({ action:'create',projectId:context.projectId,title:payload.title,body:payload.body,
        dispatch:owned ? false : payload.dispatch === true })
    }
    if (input.command === 'comment') {
      const ref = String(payload.id ?? payload.number ?? '').replace(/^#/,'')
      const item = db.prepare('SELECT id FROM workTask WHERE projectId=? AND (id=? OR number=? OR number=?) ORDER BY updatedAt DESC LIMIT 1').get(context.projectId,ref,ref,'#'+ref)
      if (!item) reject('任务不存在。')
      return { comment:await postComment(context.projectId,item.id,payload.body,'agent') }
    }
    const activeTaskTurn = db.prepare("SELECT 1 FROM thread h WHERE h.id=? AND h.projectId=? AND h.turnId=?").get(context.threadId,context.projectId,context.turnId)
    if (!owned || owned.status !== 'running' || owned.activeTurnId !== context.turnId || !activeTaskTurn || !['in_review','needs_human'].includes(payload.status) || typeof payload.summary !== 'string' || !payload.summary.trim() || payload.summary.length > MAX_TEXT) reject('仅当前任务执行轮次可上报本轮结果。')
    const key = context.turnId
    if (turnReports.has(key)) return turnReports.get(key)
    const report = { taskId:owned.id,status:payload.status,summary:payload.summary.trim() }
    turnReports.set(key,report)
    return report
  }
  function turnContext({threadId,turnId,projectId,wake=false}) {
    if (!enabled()) reject('任务中心未启用或未授权。')
    recover()
    const activeTurn = db.prepare(`SELECT 1 FROM turn t JOIN thread h ON h.id=t.threadId WHERE t.id=? AND t.threadId=? AND h.projectId=? AND t.status IN ('starting','running','waiting','cancelling')`)
      .get(turnId,threadId,projectId)
    if (!activeTurn || !enabled()) reject('当前会话轮次不可用。')
    const owned = db.prepare('SELECT * FROM workTask WHERE threadId=? AND projectId=?').get(threadId,projectId)
    if (owned?.status === 'running' && wake === true) {
      db.prepare('UPDATE workTask SET activeTurnId=? WHERE id=?').run(turnId,owned.id)
      const entry = active.get(`${projectId}:${owned.id}`)
      if (entry) entry.turnId = turnId
    }
    return owned ? { taskId:owned.id,dispatchLocked:true } : { taskId:null,dispatchLocked:false }
  }
  return { handle, handleAgent, turnContext, sync, enqueue, getTask, list,
    onTurnWaiting: ({threadId,turnId}) => {
      db.prepare("UPDATE workTask SET status='needs_human',updatedAt=? WHERE threadId=? AND activeTurnId=? AND status='running'")
        .run(nowMs(),threadId,turnId)
      push()
    },
    onTurnResumed: ({threadId,turnId}) => {
      db.prepare("UPDATE workTask SET status='running',updatedAt=? WHERE threadId=? AND activeTurnId=? AND status='needs_human'")
        .run(nowMs(),threadId,turnId)
      push()
    },
    onTurnSettled: async ({threadId,turnId,status}) => {
    try {
      const item = db.prepare('SELECT * FROM workTask WHERE threadId=?').get(threadId)
      if (!item || !['running','needs_human'].includes(item.status) || item.activeTurnId !== turnId) return
      if (status === 'cancelled' || cancelledTurns.has(turnId)) db.prepare("UPDATE workTask SET status='inbox',activeTurnId='',lastError='',updatedAt=? WHERE id=?").run(nowMs(),item.id)
      else if (status !== 'completed') db.prepare("UPDATE workTask SET status='failed',activeTurnId='',lastError='执行中断',updatedAt=? WHERE id=?").run(nowMs(),item.id)
      else {
        const path = taskCwd(item.projectId,item)
        if (!path) {
          db.prepare("UPDATE workTask SET status='failed',activeTurnId='',lastError='任务工作区不可用',updatedAt=? WHERE id=?").run(nowMs(),item.id)
          return
        }
        const row = config(item.projectId)
        const result = await reportDelivery({projectId:item.projectId,path,task:{...task(item),defaultBranch:row.defaultBranch},threadId,baseline:item.deliveryBaseline,mode:'settle'})
        if (cancelledTurns.has(turnId)) {
          db.prepare("UPDATE workTask SET status='inbox',activeTurnId='',lastError='',updatedAt=? WHERE id=? AND activeTurnId=?").run(nowMs(),item.id,turnId)
          return
        }
        const explicit = turnReports.get(turnId)
        const desired = explicit?.taskId === item.id ? explicit.status : result.waiting || !result.changed ? 'needs_human' : 'in_review'
        const updated = getTask.get(item.id,item.projectId)
        const previous = updated.status === 'needs_human' ? 'running' : updated.status
        if (updated.status === 'needs_human') db.prepare("UPDATE workTask SET status='running' WHERE id=?").run(item.id)
        const finalStatus = transitionTaskStatus(previous,desired)
        db.prepare('UPDATE workTask SET status=?,activeTurnId=?,updatedAt=? WHERE id=?').run(finalStatus,'',nowMs(),item.id)
        const finalAnswer = db.prepare("SELECT text FROM message WHERE turnId=? AND role='assistant' AND status='completed' ORDER BY seq DESC LIMIT 1").get(turnId)?.text || ''
        const summary = explicit?.summary || finalAnswer.slice(0,MAX_TEXT) || result.summary
        if (summary) { try { await postComment(item.projectId,item.id,summary,'agent') } catch { /* Keep the local result for later reconciliation. */ } }
        turnReports.delete(turnId)
        push()
        return finalStatus !== previous && ['needs_human','in_review'].includes(finalStatus) ? 'needs_attention' : ''
      }
      push()
    } catch {
      db.prepare("UPDATE workTask SET status='failed',activeTurnId='',lastError='执行结果保存失败，请重试',updatedAt=? WHERE threadId=? AND activeTurnId=? AND status IN ('running','needs_human')")
        .run(nowMs(),threadId,turnId)
      turnReports.delete(turnId)
      push()
    } finally {
      cancelledTurns.delete(turnId)
      turnReports.delete(turnId)
      releaseTurn(threadId,turnId)
      const item = db.prepare('SELECT * FROM workTask WHERE threadId=?').get(threadId)
      if (item) {
        try {
          const row = config(item.projectId)
          if (hasPendingHumanComment(item,row)) enqueue(item.projectId,item.id,'comment')
        } catch { /* A later sync or explicit retry can resume the task. */ }
      }
    }
  }, shutdown: () => { clearInterval(poller); for (const [projectId,queue] of queues) { for (const entry of queue) entry.resolve(null); queues.delete(projectId) }; turnReports.clear() } }
}
