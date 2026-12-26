import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { createTaskAdapterRegistry } from '../../../shared/task-adapters/registry.js'
import { normalizeGitHubRepositoryUrl } from '../../../shared/task-adapters/github.js'
import { classifyTaskComment, shouldAutoDispatch,
  transitionTaskStatus, canReportTaskStatus } from '../../../../core/modules/work-tasks/index.js'
import { formatTaskComment, parseTaskComment } from '../../../../core/modules/work-tasks/algorithms/comment-signature.js'
import { locked, now, reject } from '../database.js'
import { redactSecrets } from '../memories/algorithms/redact.js'
import { driverOf, providerId } from '../algorithms/provider-settings.js'
import { isEffort, isModelId } from '../models.js'
import { finalAnswer as fallbackFinalAnswer } from './algorithms/final-answer.js'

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
  if (code === 'GH_NOT_INSTALLED') return failure(code, '未检测到 GitHub CLI (gh)，请先安装或重新检查。')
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
function executionOverride(input) {
  const override = {}
  for (const key of ['provider','model','effort']) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'string') reject(`任务${key}覆盖格式无效。`)
    override[key] = input[key]
  }
  if (override.provider && !providerId(override.provider)) reject('任务执行器覆盖格式无效。')
  if (override.model !== undefined && override.model !== '' && !isModelId(override.model)) reject('任务模型覆盖格式无效。')
  if (override.effort !== undefined && override.effort !== '' && !isEffort(override.effort)) reject('任务思考强度覆盖格式无效。')
  return Object.keys(override).length ? override : undefined
}

export function createTaskStore({ db, transaction, adapters, enabled = () => false, push = () => {},
  projectPath, workspaces, taskEnvironment, dispatchTask = async () => { throw new Error('dispatch unavailable') }, cancelTask = () => {}, notice = () => {},
  reportDelivery = async () => ({ commits: [], changed: false }), startGitHubLogin = async () => { throw failure('TERMINAL_UNAVAILABLE', '无法打开交互式终端。') }, nowMs = Date.now }) {
  const registry = adapters?.get ? adapters : createTaskAdapterRegistry(adapters || [])
  const queues = new Map(), active = new Map(), prLocks = new Map(), syncFlights = new Map(), projectLockTails = new Map(), commentRetries = new Map(), turnReports = new Map(), cancelledTurns = new Set(), settledTurns = new Set(), turnCommandTails = new Map(), uncertainDispatchlessCreates = new Map()
  function withProjectLock(projectId, action) {
    const previous = projectLockTails.get(projectId) || Promise.resolve()
    const flight = previous.catch(() => {}).then(action)
    const tail = flight.then(() => {},() => {})
    projectLockTails.set(projectId,tail)
    tail.finally(() => { if (projectLockTails.get(projectId) === tail) projectLockTails.delete(projectId) })
    return flight
  }
  function rememberSettled(turnId) {
    if (settledTurns.has(turnId)) return false
    settledTurns.add(turnId)
    if (settledTurns.size > DESKTOP.work.tasks.maxSettledTurns) settledTurns.delete(settledTurns.values().next().value)
    return true
  }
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
  async function assertWriteIdentity(projectId) {
    const row = config(projectId), auth = await verify(row,adapterFor(row))
    if (!row.assignee || auth !== row.assignee) reject('当前监听账号与已验证账号不一致，禁止远端写入。','AUTH_REQUIRED')
    return { row:config(projectId), auth }
  }
  function resolveTask(projectId, ref) {
    const value = String(ref ?? '').replace(/^#/,'')
    if (!value) return null
    return db.prepare('SELECT * FROM workTask WHERE projectId=? AND (id=? OR number=? OR number=?) ORDER BY updatedAt DESC LIMIT 1')
      .get(projectId,value,value,'#'+value) || null
  }
  function checkExpected(item, expectedUpdatedAt) {
    if (expectedUpdatedAt !== undefined && Number(expectedUpdatedAt) !== Number(item.updatedAt)) reject('任务状态已变化，请重新读取后重试。')
  }
  async function assertExclusiveBranch(projectId,item,branch) {
    if (!branch || db.prepare('SELECT 1 FROM workTask WHERE projectId=? AND branch=? AND id<>?').get(projectId,branch,item.id) ||
        db.prepare("SELECT 1 FROM checkout WHERE branch=? AND threadId<>? AND cleaned=0").get(branch,item.threadId || '')) {
      reject('任务分支已被其他任务或工作区占用。')
    }
    const path = taskCwd(projectId,item), refs = await workspaces.refs(projectId)
    if (!refs.git.isRepo || !path) reject('当前项目或任务工作区不是有效 Git 仓库。')
    const owners = refs.git.worktrees?.filter(tree => tree.branch === branch) || []
    if (owners.length !== 1 || owners[0].path !== path) reject('任务分支必须由当前会话工作区独占。')
    return path
  }
  function current(threadId, projectId) {
    const item = db.prepare('SELECT * FROM workTask WHERE threadId=? AND projectId=?').get(threadId,projectId)
    if (!item) return { bound:false, task:null }
    const row = config(projectId), path = taskCwd(projectId,item)
    const delivery = path ? reportDelivery({projectId,path,task:{...task(item),defaultBranch:row.defaultBranch},baseline:item.deliveryBaseline,mode:'read'}) : Promise.resolve({available:false,commits:[]})
    return Promise.resolve(delivery).then(value => ({ bound:true,task:task(item),delivery:{...value,isGit:!!value.git},commentsCount:db.prepare('SELECT count(*) count FROM workTaskComment WHERE taskId=?').get(item.id).count }))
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
    if (item && prLocks.has(`${item.projectId}:${item.id}`)) return false
    if (!item || !row || item.projectId !== row.projectId || item.adapter !== row.adapter || item.remoteHost !== row.remoteHost
      || item.remoteRef !== row.remoteRef || item.remoteState !== 'open' || !['needs_human','in_review'].includes(item.status)
      || item.activeTurnId || !row.authenticatedUser || row.assignee !== row.authenticatedUser) return false
    return Boolean(db.prepare(`SELECT 1 FROM workTaskComment c WHERE c.taskId=? AND c.externalCommentId IS NOT NULL
      AND c.syncState='synced' AND c.role='human' AND c.author=?
      AND c.rowid>coalesce((SELECT cursor.rowid FROM workTaskComment cursor WHERE cursor.taskId=? AND cursor.id=?),0)
      LIMIT 1`).get(item.id,row.authenticatedUser,item.id,item.lastHandledCommentId))
  }
  function assertLiveContext(context) {
    const latest = turnContext({threadId:context.threadId,turnId:context.turnId,projectId:context.projectId})
    if (latest.taskId !== context.taskId || latest.dispatchLocked !== context.dispatchLocked) reject('任务会话身份已变化。','TASK_CONFLICT')
    return latest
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
          !!row?.authenticatedUser && row.authenticatedUser === row.assignee && comment.author === row.authenticatedUser && item?.adapter === row.adapter &&
          item?.remoteHost === row.remoteHost && item?.remoteRef === row.remoteRef
        return { ...comment, body: parsed?.body ?? comment.body, local, canRetry }
      }),
      nextBefore: hasMore ? page[0]?.localRowid ?? null : null }
  }
  function list(input = {}) {
    const projectSql = `SELECT p.id projectId,p.name,p.path,c.adapter,c.remoteHost,c.remoteRef,c.assignee,c.authenticatedUser,c.autoDispatch,c.initialized,
      c.defaultProvider,c.defaultModel,c.defaultEffort,c.defaultBranch,c.syncCursor,c.lastSyncAt,c.lastSyncError FROM project p LEFT JOIN projectTaskConfig c ON c.projectId=p.id`
    const projects = input.projectId ? db.prepare(projectSql+' WHERE p.id=?').all(input.projectId)
      : db.prepare(projectSql+' ORDER BY p.pinned DESC,p.rowid DESC').all()
    const columns = 'id,projectId,adapter,externalId,number,url,title,remoteState,status,threadId,activeTurnId,branch,prNumber,prUrl,lastError,remoteUpdatedAt,updatedAt'
    const filters = []
    const values = []
    if (input.projectId) { filters.push('projectId=?'); values.push(input.projectId) }
    if (input.status && DESKTOP.work.tasks.statuses.includes(input.status)) { filters.push('status=?'); values.push(input.status) }
    if (input.scope === 'open') filters.push("remoteState='open'")
    else if (input.scope === 'done') filters.push("status='done'")
    const where = filters.length ? ` WHERE ${filters.join(' AND ')}` : ''
    const rows = db.prepare(`SELECT ${columns} FROM workTask${where} ORDER BY updatedAt DESC,id LIMIT 200`).all(...values)
    return { projects: projects.map(item => ({ ...item, config: item.adapter === null ? null : wire(item) })), tasks: rows.map(item => ({ ...task(item), queued: isQueued(item.id) })) }
  }
  function isQueued(taskId) {
    return [...active.values()].some(entry => entry.taskId === taskId && !entry.turnId) ||
      [...queues.values()].some(queue => queue.some(entry => entry.taskId === taskId))
  }
  function consumeDispatchlessCreate(projectId, row, remoteTask) {
    const entries = uncertainDispatchlessCreates.get(projectId) || []
    const index = entries.findIndex(entry => entry.remoteHost === row.remoteHost && entry.remoteRef === row.remoteRef &&
      entry.title === remoteTask?.title && entry.body === (remoteTask?.body || '') &&
      Number(remoteTask?.remoteUpdatedAt) >= entry.startedAt - 5000)
    if (index < 0) return false
    entries.splice(index,1)
    if (entries.length) uncertainDispatchlessCreates.set(projectId,entries)
    else uncertainDispatchlessCreates.delete(projectId)
    return true
  }
  function saveConfig(projectId, value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) reject('任务连接配置无效。')
    const adapter = requireString(value.adapter, 64)
    if (!registry.get(adapter)) reject('任务适配器不可用。')
    const remoteRef = requireString(value.remoteRef, 300), assignee = requireString(value.assignee, 200)
    const remoteHost = typeof value.remoteHost === 'string' && value.remoteHost.trim() ? value.remoteHost.trim().toLowerCase() : 'github.com'
    if (value.autoDispatch !== undefined && typeof value.autoDispatch !== 'boolean') reject('自动接单设置无效。')
    const old = config(projectId, true), time = nowMs()
    const defaultProvider = typeof value.defaultProvider === 'string' ? value.defaultProvider.slice(0,100) : old.defaultProvider
    if (defaultProvider && !providerId(defaultProvider)) reject('默认执行器格式无效。')
    const defaultModel = typeof value.defaultModel === 'string' ? value.defaultModel : old.defaultModel || ''
    const defaultEffort = typeof value.defaultEffort === 'string' ? value.defaultEffort : old.defaultEffort || ''
    if (defaultModel !== '' && !isModelId(defaultModel)) reject('默认模型格式无效。')
    if (defaultEffort !== '' && !isEffort(defaultEffort)) reject('默认思考强度格式无效。')
    const savedModel = defaultProvider ? defaultModel : ''
    const savedEffort = defaultProvider && driverOf(defaultProvider) === 'codex' && savedModel ? defaultEffort : ''
    const bindingChanged = old.adapter !== adapter || old.remoteHost !== remoteHost || old.remoteRef !== remoteRef
    const syncWindowChanged = bindingChanged || old.assignee !== assignee
    db.prepare(`UPDATE projectTaskConfig SET adapter=?,remoteHost=?,remoteRef=?,assignee=?,authenticatedUser=?,autoDispatch=?,defaultProvider=?,defaultModel=?,defaultEffort=?,defaultBranch=?,initialized=CASE WHEN ? THEN 0 ELSE initialized END,
      syncCursor=CASE WHEN ? THEN 0 ELSE syncCursor END,syncHighWater=CASE WHEN ? THEN 0 ELSE syncHighWater END,
      syncPage=CASE WHEN ? THEN 1 ELSE syncPage END,
      updatedAt=?,lastSyncError=''
      WHERE projectId=?`).run(adapter,remoteHost,remoteRef,assignee,old.adapter === adapter && old.remoteHost === remoteHost && old.remoteRef === remoteRef ? old.authenticatedUser : '',
      Number(value.autoDispatch ?? !!old.autoDispatch), defaultProvider,savedModel,savedEffort,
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
    let result
    try { result = await adapter.testConnection({ remoteHost:row.remoteHost,remoteRef: row.remoteRef,assignee:row.assignee }) }
    catch (error) { clearAuthOnFailure(row.projectId,error); throw error }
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
  function clearMatchingAuthOnFailure(projectId,candidate,error) {
    if (error?.code !== 'AUTH_REQUIRED') return
    try {
      const saved = config(projectId)
      if (saved.adapter === candidate.adapter && saved.remoteHost === candidate.remoteHost && saved.remoteRef === candidate.remoteRef)
        clearAuthOnFailure(projectId,error)
    } catch { /* No saved connection to clear. */ }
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
      if (result.authenticatedUser && result.authenticatedUser !== authenticatedUser) reject('任务认证账号发生变化，请重新验证连接。','AUTH_REQUIRED')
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
            const explicitlyDispatchless = outcome.inserted && consumeDispatchlessCreate(projectId,row,change.task)
            if (outcome.inserted && !explicitlyDispatchless && shouldAutoDispatch({ initialized:!!row.initialized,autoDispatch,existing:false,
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
    const flight = withProjectLock(projectId,() => syncNow(projectId)).finally(() => syncFlights.delete(projectId))
    syncFlights.set(projectId,flight)
    return flight
  }
  async function postComment(projectId, taskId, body, role = 'human', assertLive = () => {}) {
    const row = config(projectId), item = getTask.get(taskId,projectId)
    if (!item) reject('任务不存在。')
    assertTaskBinding(row,item)
    if (typeof body !== 'string' || !body.trim() || body.length > MAX_TEXT || body.includes('\0')) reject('评论内容无效。')
    body = redactSecrets(body).slice(0,MAX_TEXT).trim()
    if (!body) reject('评论内容无效。')
    const authenticatedUser = row.authenticatedUser
    if (!authenticatedUser) reject('请先验证本机评论账号。')
    if (authenticatedUser !== row.assignee) reject('当前监听账号与已验证账号不一致，禁止远端评论。','AUTH_REQUIRED')
    const id = randomUUID(), stamp = nowMs(), signed = formatTaskComment({ body:body.trim(),role,taskId,commentId:id })
    db.prepare(`INSERT INTO workTaskComment(id,taskId,author,role,body,syncState,createdAt) VALUES(?,?,?,?,?,'pending',?)`)
      .run(id,taskId,authenticatedUser,role,signed,stamp)
    push()
    try {
      const adapter = adapterFor(row), verified = await verify(row,adapter)
      assertLive()
      if (verified !== authenticatedUser) reject('本机评论账号已变化，请重新验证连接。')
      if (verified !== row.assignee) reject('当前监听账号与已验证账号不一致，禁止远端评论。')
      const current = config(projectId), currentTask = getTask.get(taskId,projectId)
      if (current.adapter !== row.adapter || current.remoteHost !== row.remoteHost || current.remoteRef !== row.remoteRef ||
          !currentTask || currentTask.adapter !== row.adapter || currentTask.remoteHost !== row.remoteHost || currentTask.remoteRef !== row.remoteRef) {
        reject('任务连接配置已变化，请刷新后重试。')
      }
      await sendComment(row,item,{id,taskId,body:signed,author:authenticatedUser},adapter)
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
      const latestRow = config(item.projectId), latestTask = getTask.get(item.id,item.projectId)
      assertTaskBinding(latestRow,latestTask)
      if (latestRow.adapter !== item.adapter || latestRow.remoteHost !== item.remoteHost || latestRow.remoteRef !== item.remoteRef ||
          !latestRow.authenticatedUser || latestRow.authenticatedUser !== latestRow.assignee || comment.author !== latestRow.authenticatedUser) {
        reject('任务连接或评论账号已变化，评论未发送。','AUTH_REQUIRED')
      }
      const result = await adapter.postComment({remoteHost:latestRow.remoteHost,remoteRef:latestRow.remoteRef,assignee:latestRow.assignee},latestTask.number,comment.body)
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
          !row.authenticatedUser || row.authenticatedUser !== row.assignee || comment.author !== row.authenticatedUser ||
          parsed?.taskId !== taskId || parsed?.commentId !== comment.id || parsed?.role !== comment.role) reject('该评论不可重试。')
      const adapter = adapterFor(row)
      if (typeof adapter.findCommentByCid !== 'function') reject('此任务适配器不支持安全评论重试。')
      const auth = await verify(row,adapter)
      if (auth !== comment.author || auth !== row.assignee) reject('本机评论账号已变化或与 assignee 不一致，请重新验证连接。')
      const latest = config(projectId), current = getTask.get(taskId,projectId)
      assertTaskBinding(latest,current)
      if (latest.assignee !== auth || latest.authenticatedUser !== auth || comment.author !== auth) reject('评论作者或 assignee 已变化，不能重试。','AUTH_REQUIRED')
      const still = db.prepare('SELECT * FROM workTaskComment WHERE id=? AND taskId=?').get(commentId,taskId)
      if (!still || still.syncState !== 'failed' || still.externalCommentId != null || still.author !== auth || auth !== latest.assignee) reject('评论同步状态已变化，请刷新后重试。')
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
      if (latestRow.assignee !== auth || latestRow.authenticatedUser !== auth || reconciled?.author !== auth) reject('评论作者或 assignee 已变化，不能重试。','AUTH_REQUIRED')
      const safeBody = redactSecrets(parsed.body).slice(0,MAX_TEXT).trim()
      const safeSigned = formatTaskComment({body:safeBody,role:parsed.role,taskId,commentId})
      if (safeSigned !== still.body) db.prepare("UPDATE workTaskComment SET body=? WHERE id=? AND taskId=? AND syncState='failed' AND externalCommentId IS NULL")
        .run(safeSigned,commentId,taskId)
      if (reconciled?.syncState === 'synced' && reconciled.externalCommentId != null) {
        db.prepare("UPDATE workTask SET lastError='' WHERE id=? AND lastError='评论回写失败，可重试'").run(taskId)
        return {id:reconciled.id,taskId:reconciled.taskId,externalCommentId:reconciled.externalCommentId,author:reconciled.author,
          role:reconciled.role,body:safeBody,syncState:'synced',createdAt:Number(reconciled.createdAt)||0,local:true,canRetry:false}
      }
      if (!reconciled || reconciled.syncState !== 'failed' || reconciled.externalCommentId != null) reject('评论同步状态已变化，请刷新后重试。')
      if (existing) {
        if (typeof existing.externalCommentId !== 'string' || !existing.externalCommentId) reject('远端未返回有效评论 ID。')
        db.prepare("UPDATE workTaskComment SET externalCommentId=?,syncState='synced' WHERE id=? AND taskId=? AND externalCommentId IS NULL")
          .run(String(existing.externalCommentId),commentId,taskId)
      } else {
        const claimed = db.prepare("UPDATE workTaskComment SET body=?,syncState='pending' WHERE id=? AND taskId=? AND syncState='failed' AND externalCommentId IS NULL")
          .run(safeSigned,commentId,taskId)
        if (claimed.changes) {
          push()
          await sendComment(latestRow,latestTask,{id:commentId,taskId,body:safeSigned,author:auth},adapter)
        } else {
          const confirmed = db.prepare('SELECT * FROM workTaskComment WHERE id=? AND taskId=?').get(commentId,taskId)
          if (confirmed?.syncState !== 'synced' || confirmed.externalCommentId == null ||
              !String(confirmed.externalCommentId).trim() || String(confirmed.externalCommentId) === 'undefined') {
            reject('评论同步状态已变化，请刷新后重试。')
          }
        }
      }
      const saved = db.prepare('SELECT * FROM workTaskComment WHERE id=? AND taskId=?').get(commentId,taskId)
      if (saved?.syncState === 'synced') db.prepare("UPDATE workTask SET lastError='' WHERE id=? AND lastError='评论回写失败，可重试'").run(taskId)
      push()
      if (saved?.role === 'human' && hasPendingHumanComment(getTask.get(taskId,projectId),{...latestRow,authenticatedUser:auth})) enqueue(projectId,taskId,'comment')
      return { id:saved.id,taskId:saved.taskId,externalCommentId:saved.externalCommentId,author:saved.author,role:saved.role,
        body:safeBody,syncState:saved.syncState,createdAt:Number(saved.createdAt)||0,local:true,canRetry:false }
    })().catch(error => { clearAuthOnFailure(projectId,error); throw error }).finally(() => commentRetries.delete(key))
    commentRetries.set(key,job)
    return job
  }
  function enqueue(projectId, taskId, reason, override) {
    const key = `${projectId}:${taskId}`
    if (prLocks.has(key)) return null
    if (active.has(key)) return active.get(key).promise
    if ([...(queues.get(projectId) || [])].some(item => item.key === key)) return [...queues.get(projectId)].find(item => item.key === key).promise
    const row = config(projectId), item = getTask.get(taskId,projectId)
    const resumableComment = reason === 'comment' && ['needs_human','in_review'].includes(item?.status)
    if (!item || item.remoteState === 'closed' || row.assignee !== row.authenticatedUser || !row.authenticatedUser ||
      (!resumableComment && item.status !== 'inbox' && item.status !== 'failed')) return null
    let resolve
    const promise = new Promise(done => { resolve = done })
    const queue = queues.get(projectId) || []
    const entry = { key,taskId,reason,promise,resolve,override,dispatchedAuthor:row.authenticatedUser }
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
    if (prLocks.has(entry.key)) {
      active.delete(entry.key); entry.resolve(null); pump(projectId); return
    }
    let holdSlot = false
    Promise.resolve().then(async () => {
      let row = config(projectId)
      const adapter = adapterFor(row), authenticatedUser = await verify(row,adapter)
      entry.dispatchedAuthor = authenticatedUser
      if (row.assignee !== authenticatedUser) reject('当前监听账号与已验证账号不一致，禁止派发。')
      if (entry.cancelled) return null
      row = config(projectId)
      const item = getTask.get(entry.taskId,projectId)
      if (prLocks.has(entry.key)) return { rejectedBeforeStart:true }
      const resumableComment = entry.reason === 'comment' && ['needs_human','in_review'].includes(item?.status) && !item?.activeTurnId
      const eligible = item && item.adapter === row.adapter && item.remoteHost === row.remoteHost && item.remoteRef === row.remoteRef
        && item.remoteState === 'open' && (resumableComment || item.status === 'inbox' || item.status === 'failed')
      if (!eligible || row.assignee !== row.authenticatedUser || !row.authenticatedUser) return { rejectedBeforeStart:true }
      const override = entry.override
      entry.override = undefined
      return dispatchTask({ projectId,task:task(item),reason:entry.reason,...(override && { override }) })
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
      }, error => {
        clearAuthOnFailure(projectId,error)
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
      if (active.has(key) || (queues.get(projectId) || []).some(entry=>entry.taskId===taskId)) reject('任务正在派发或排队，不能同时验收。','TASK_CONFLICT')
      assertTaskBinding(row,item)
      const adapter = adapterFor(row), auth = await verify(row,adapter)
      if (row.assignee !== auth) reject('当前监听账号与已验证账号不一致，禁止验收写入。')
      if (item.prUrl) return { task:task(item),pr:{number:item.prNumber,url:item.prUrl} }
      const assertApprovalCurrent = () => {
        const latest = getTask.get(taskId,projectId), latestRow = config(projectId)
        if (!latest || latest.status !== 'in_review' || latest.adapter !== item.adapter || latest.remoteHost !== item.remoteHost ||
            latest.remoteRef !== item.remoteRef || latestRow.adapter !== row.adapter || latestRow.remoteHost !== row.remoteHost ||
            latestRow.remoteRef !== row.remoteRef || latestRow.assignee !== row.assignee || latestRow.authenticatedUser !== auth ||
            latestRow.assignee !== auth || latest.threadId !== item.threadId || latest.branch !== item.branch) {
          reject('验收期间任务或连接已变化。','TASK_CONFLICT')
        }
        return latest
      }
      const git = workspaces.refs ? (await workspaces.refs(projectId)).git : { isRepo:false }
      const isGit = Boolean(item.branch || git.isRepo)
      if (isGit && adapter.capabilities?.pullRequest && !item.branch) reject('Git 任务缺少绑定分支，禁止绕过 PR 直接关闭。')
      if (!adapter.capabilities?.pullRequest || !isGit) {
        if (!adapter.closeTask) reject('此适配器不支持关闭任务。')
        const latest = assertApprovalCurrent()
        await adapter.closeTask({ remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee },latest.number)
        const changed = db.prepare("UPDATE workTask SET status='done',remoteState='closed',updatedAt=? WHERE id=? AND status='in_review'").run(nowMs(),taskId)
        if (!changed.changes) reject('任务状态已变化，请重新读取后重试。','TASK_CONFLICT')
        push(); return { task:task(getTask.get(taskId,projectId)),pr:null }
      }
      const branch = item.branch
      const path = await assertExclusiveBranch(projectId,item,branch)
      const base = requireString(delivery?.base,200), title = requireString(delivery?.title,500)
      let pr = await adapter.findPullRequest({ remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee },{ head:branch,base })
      if (pr?.url && pr?.number) {
        const changed = db.prepare("UPDATE workTask SET status='done',prNumber=?,prUrl=?,updatedAt=? WHERE id=? AND status='in_review'").run(String(pr.number),pr.url,nowMs(),taskId)
        if (!changed.changes) reject('任务状态已变化，请重新读取后重试。','TASK_CONFLICT')
        push(); return { task:task(getTask.get(taskId,projectId)),pr }
      }
      // Push performs a fresh origin/branch check after the ownership check above.
      await assertExclusiveBranch(projectId,item,branch)
      assertApprovalCurrent()
      await reportDelivery({ projectId,path,task:{...item,defaultBranch:row.defaultBranch},baseline:item.deliveryBaseline,mode:'push',branch })
      assertApprovalCurrent()
      try { pr = await adapter.createPullRequest({ remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee },{ head:branch,base,title,body:`Closes #${String(item.number).replace(/^#/,'')}` }) }
      catch (error) {
        if (error?.code === 'AUTH_REQUIRED') { clearAuthOnFailure(projectId,error); throw error }
        pr = await adapter.findPullRequest({ remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee },{head:branch,base}); if (!pr) throw error
      }
      if (!pr?.url || !pr?.number) reject('远端未返回有效的 PR。')
      const changed = db.prepare("UPDATE workTask SET status='done',prNumber=?,prUrl=?,updatedAt=? WHERE id=? AND status='in_review'").run(String(pr.number),pr.url,nowMs(),taskId)
      if (!changed.changes) reject('任务状态已变化，请重新读取后重试。','TASK_CONFLICT')
      push(); return { task:task(getTask.get(taskId,projectId)),pr }
    })().catch(error => { clearAuthOnFailure(projectId,error); throw error }).finally(() => prLocks.delete(key))
    prLocks.set(key,job); return job
  }
  async function handle(input, internal = {}) {
    if (!enabled()) reject('任务中心未启用或未授权。')
    recover()
    if (!input || typeof input !== 'object' || Array.isArray(input)) reject('任务请求格式无效。')
    const { action,projectId,taskId } = input
    if (action !== 'list') requireString(projectId,200)
    switch (action) {
      case 'list': return list(input)
      case 'environment':
      case 'installGh':
      case 'openGhDownload':
        if (!taskEnvironment || !projectPath(projectId) || Object.keys(input).length !== 2) reject('当前项目无法管理工具。')
        return taskEnvironment(action)
      case 'detect': {
        const path = projectPath(projectId); if (!path) reject('项目目录不可用。')
        const found = await Promise.all(registry.list().map(async adapter => ({ adapter:adapter.id, ...(await adapter.detectFromProject?.(path) || {}) })))
        return { detections:found, ...(taskEnvironment && registry.get('github') && { environment: await taskEnvironment('environment') }) }
      }
      case 'testConnection': {
        const candidate = validateConfig(input.config), adapter = adapterFor(candidate)
        let result
        try { result = await adapter.testConnection(candidate) } catch (error) {
          clearMatchingAuthOnFailure(projectId,candidate,error)
          throw connectionFailure(error)
        }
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
        try { verified = await adapter.testConnection(candidate) } catch (error) {
          clearMatchingAuthOnFailure(projectId,candidate,error)
          throw connectionFailure(error)
        }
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
        let git = {isRepo:Boolean(item.branch)}
        let raw = { available:false,commits:[] }
        try {
          git = workspaces.refs ? (await workspaces.refs(projectId)).git : git
          if (item.adapter === row.adapter && item.remoteHost === row.remoteHost && item.remoteRef === row.remoteRef && path && (!git.isRepo || !!item.branch))
            raw = await reportDelivery({projectId,path,task:{...task(item),defaultBranch:row.defaultBranch},baseline:item.deliveryBaseline,mode:'read'})
        } catch { raw = { available:false,isGit:Boolean(item.branch),commits:[] } }
        if (raw?.available === false) {
          raw = {available:false,isGit:Boolean(item.branch || git.isRepo),commits:[]}
        }
        const delivery = { ...raw,isGit:Boolean(item.branch || git.isRepo),defaultBase:row.defaultBranch || raw.base || '',commitCount:raw.commits?.length || 0,testSummary:raw.summary || '' }
        return { task:{...task(item),worktreePath:path,queued:isQueued(item.id)}, ...comments(taskId,input.before,input.limit,row,item), delivery }
      }
      case 'comment': return { comment:await postComment(projectId,taskId,input.body,'human',internal.assertLive) }
      case 'retryComment': return { comment:await retryComment(projectId,taskId,requireString(input.commentId,256)) }
      case 'create': return withProjectLock(projectId,async () => {
        internal.assertLive?.()
        const override = input.dispatch === true ? executionOverride(input) : undefined
        const row = config(projectId), adapter = adapterFor(row)
        let authenticated
        try {
          authenticated = typeof adapter.authenticate === 'function'
            ? await adapter.authenticate({remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee})
            : { authenticatedUser:await verify(row,adapter) }
        } catch (error) { clearAuthOnFailure(projectId,error); throw error }
        const auth = authenticated?.authenticatedUser
        if (typeof auth !== 'string' || !auth) reject('适配器未返回经过验证的账号。')
        internal.assertLive?.()
        const currentBeforeCreate = config(projectId)
        if (currentBeforeCreate.adapter !== row.adapter || currentBeforeCreate.remoteHost !== row.remoteHost ||
            currentBeforeCreate.remoteRef !== row.remoteRef || currentBeforeCreate.assignee !== row.assignee) reject('任务连接配置已变化，请刷新后重试。')
        if (typeof adapter.authenticate === 'function') db.prepare('UPDATE projectTaskConfig SET authenticatedUser=?,lastSyncError=?,updatedAt=? WHERE projectId=?')
          .run(auth,'',nowMs(),projectId)
        if (row.assignee !== auth) reject('当前监听账号与已验证账号不一致，禁止建单。')
        const title = requireString(input.title,500), body = typeof input.body === 'string' ? input.body.slice(0,MAX_TEXT) : ''
        const startedAt = nowMs()
        internal.assertLive?.()
        let remote
        try { remote = await adapter.createTask({remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee},{title,body},
          authenticated.auth ? {auth:authenticated.auth} : undefined) }
        catch (error) {
          if (input.dispatch !== true && ['TIMEOUT','ETIMEDOUT','REMOTE_ERROR','NETWORK_ERROR'].includes(error?.code)) {
            const entries = uncertainDispatchlessCreates.get(projectId) || []
            entries.push({remoteHost:row.remoteHost,remoteRef:row.remoteRef,title,body,startedAt})
            uncertainDispatchlessCreates.set(projectId,entries)
          }
          clearAuthOnFailure(projectId,error); throw error
        }
        internal.assertLive?.()
      if (typeof remote?.author !== 'string' || !remote.author || remote.author !== auth || remote.author !== row.assignee) {
        db.prepare("UPDATE projectTaskConfig SET authenticatedUser='',lastSyncError='建单账号校验失败',updatedAt=? WHERE projectId=?").run(nowMs(),projectId)
        push()
        reject('建单返回账号与本机已验证账号不一致，已清除认证缓存。')
      }
      const currentConfig = config(projectId)
      if (currentConfig.adapter !== row.adapter || currentConfig.remoteHost !== row.remoteHost || currentConfig.remoteRef !== row.remoteRef ||
          currentConfig.assignee !== row.assignee || currentConfig.authenticatedUser !== auth) reject('任务连接配置或认证账号已变化，请刷新后重试。')
        const existing = taskByExternal.get(projectId,row.adapter,String(remote.externalId))
        const id = existing?.id || randomUUID(), stamp = Number(remote.createdAt)||nowMs()
        insertTask.run(id,projectId,row.adapter,row.remoteHost,row.remoteRef,String(remote.externalId),String(remote.number||''),remote.url||'',title,body,'open',existing?.status || 'inbox',stamp,nowMs())
        if (input.dispatch === true) enqueue(projectId,id,'user',override)
        push(); return { task:task(getTask.get(id,projectId)) }
      })
      case 'dispatch': case 'retry': {
        const override = action === 'dispatch' ? executionOverride(input) : undefined
        const item = getTask.get(taskId,projectId); if (!item) reject('任务不存在。')
        checkExpected(item,input.expectedUpdatedAt)
        assertTaskBinding(config(projectId),item)
        const initialRow = config(projectId)
        if (!initialRow.authenticatedUser || initialRow.assignee !== initialRow.authenticatedUser || item.remoteState !== 'open' ||
            prLocks.has(`${projectId}:${item.id}`)) reject('任务账号或状态不允许派发。','AUTH_REQUIRED')
        const auth = await verify(initialRow,adapterFor(initialRow))
        internal.assertLive?.()
        const latestRow = config(projectId), verifiedItem = getTask.get(taskId,projectId)
        assertTaskBinding(latestRow,verifiedItem)
        if (auth !== latestRow.assignee || latestRow.authenticatedUser !== auth || verifiedItem.remoteState !== 'open' ||
            prLocks.has(`${projectId}:${taskId}`)) reject('任务账号或状态不允许派发。','AUTH_REQUIRED')
        transaction(() => {
          const latest = getTask.get(taskId,projectId)
          if (!latest || latest.updatedAt !== item.updatedAt || latest.threadId !== item.threadId || latest.remoteState !== 'open' ||
              active.has(`${projectId}:${taskId}`) || (queues.get(projectId) || []).some(entry=>entry.taskId===taskId)) reject('任务状态或队列已变化，请重新读取后重试。','TASK_CONFLICT')
          if (action === 'retry' && latest.status !== 'failed') reject('仅可重试失败任务。')
          if (action === 'dispatch' && latest.status !== 'inbox') reject('仅可派发待处理任务。')
          const changed = db.prepare("UPDATE workTask SET status='inbox',lastError='',updatedAt=? WHERE id=? AND updatedAt=? AND status=? AND activeTurnId=''")
            .run(nowMs(),taskId,latest.updatedAt,latest.status)
          if (!changed.changes) reject('任务状态已变化，请重新读取后重试。','TASK_CONFLICT')
        })
        const job = enqueue(projectId,taskId,'user',override)
        if (!job) reject('账号未通过安全校验，或任务当前不可派发。')
        push(); return { task:task(getTask.get(taskId,projectId)) }
      }
      case 'cancel': {
        let item = getTask.get(taskId,projectId); if (!item) reject('任务不存在。')
        checkExpected(item,input.expectedUpdatedAt)
        assertTaskBinding(config(projectId),item)
        await assertWriteIdentity(projectId)
        internal.assertLive?.()
        item = getTask.get(taskId,projectId)
        if (!item) reject('任务不存在。')
        checkExpected(item,input.expectedUpdatedAt)
        assertTaskBinding(config(projectId),item)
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
  async function runAgentCommand(input, context) {
    if (!enabled()) reject('任务中心未启用或未授权。')
    recover()
    if (!context || typeof context.threadId !== 'string' || typeof context.turnId !== 'string' || typeof context.projectId !== 'string') reject('任务会话身份无效。')
    if (!input || typeof input !== 'object' || Array.isArray(input) || !['current','list','sync','read','create','dispatch','retry','cancel','bind','unbind','comment','report'].includes(input.command)) reject('FishTask 命令无效。','INVALID_ARGS')
    const payload = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}
    const command = input.command
    const readOnly = ['current','list','read','sync'].includes(command)
    config(context.projectId)
    if (context.unboundInTurn) {
      if (!['current','list','read','sync'].includes(command)) reject('本轮解绑后仅允许只读任务命令。',command==='report'?'REPORT_NOT_ALLOWED':'DISPATCH_LOCKED')
      if (command === 'current') return { bound:false,task:null }
      if (command === 'list') return list({projectId:context.projectId,status:payload.status,scope:payload.scope})
      if (command === 'sync') return sync(context.projectId)
      const item = resolveTask(context.projectId,payload.id ?? payload.number)
      if (!item) reject('任务不存在。','TASK_NOT_FOUND')
      return handle({action:'read',projectId:context.projectId,taskId:item.id,before:payload.before,limit:payload.limit})
    }
    const verifiedContext = turnContext(context)
    if (Boolean(context.dispatchLocked) !== verifiedContext.dispatchLocked || context.taskId !== verifiedContext.taskId) reject('任务会话身份已变化。','TASK_CONFLICT')
    let owned = db.prepare('SELECT * FROM workTask WHERE threadId=? AND projectId=?').get(context.threadId,context.projectId)
    if (context.dispatchLocked && (!owned || owned.id !== context.taskId)) reject('任务会话身份已变化。','TASK_CONFLICT')
    if (!readOnly && command !== 'create') {
      await assertWriteIdentity(context.projectId)
      assertLiveContext(context)
    }
    if (command === 'current') return current(context.threadId,context.projectId)
    if (command === 'list') return list({projectId:context.projectId,status:payload.status,scope:payload.scope})
    if (command === 'sync') return sync(context.projectId)
    if (command === 'read') {
      const item = resolveTask(context.projectId,payload.id ?? payload.number ?? (context.dispatchLocked ? owned.id : ''))
      if (!item) reject('任务不存在。','TASK_NOT_FOUND')
      return handle({action:'read',projectId:context.projectId,taskId:item.id,before:payload.before,limit:payload.limit})
    }
    const assertLive = () => assertLiveContext(context)
    if (command === 'create') return handle({action:'create',projectId:context.projectId,title:payload.title,body:payload.body,dispatch:context.dispatchLocked ? false : payload.dispatch === true,provider:payload.provider,model:payload.model,effort:payload.effort},{assertLive})
    if (command === 'comment') {
      const item = resolveTask(context.projectId,payload.id ?? payload.number ?? (context.dispatchLocked ? owned.id : ''))
      if (!item) reject('任务不存在。','TASK_NOT_FOUND')
      assertTaskBinding(config(context.projectId),item)
      return {comment:await postComment(context.projectId,item.id,payload.body,'agent',assertLive)}
    }
    if (command === 'bind') {
      if (context.dispatchLocked || owned) reject('当前会话已挂钩任务，不能再次绑定。','DISPATCH_LOCKED')
      const item = resolveTask(context.projectId,payload.id ?? payload.number)
      if (!item) reject('任务不存在。','TASK_NOT_FOUND')
      const row = config(context.projectId)
      assertLiveContext(context)
      const bindingSnapshot = {adapter:row.adapter,remoteHost:row.remoteHost,remoteRef:row.remoteRef,assignee:row.assignee,authenticatedUser:row.authenticatedUser}
      assertTaskBinding(row,item)
      checkExpected(item,payload.expectedUpdatedAt)
      if (item.remoteState !== 'open' || item.status !== 'inbox' || item.threadId || item.activeTurnId ||
          [...active.values()].some(entry => entry.taskId === item.id) || (queues.get(context.projectId) || []).some(entry => entry.taskId === item.id)) reject('仅可绑定未占用的 open/inbox 任务。','TASK_CONFLICT')
      const thread = db.prepare('SELECT projectId FROM thread WHERE id=?').get(context.threadId)
      if (!thread || thread.projectId !== context.projectId) reject('任务会话项目不匹配。')
      const path = taskCwd(context.projectId,{threadId:context.threadId,branch:''})
      if (!path) reject('当前会话工作区不可用。')
      const refs = workspaces.refs ? await workspaces.refs(context.projectId) : {git:{isRepo:false,worktrees:[]}}
      let deliveryBaseline
      let branch = ''
      if (refs.git.isRepo) {
        const checkout = db.prepare('SELECT * FROM checkout WHERE threadId=? AND cleaned=0').get(context.threadId)
        const state = await reportDelivery({projectId:context.projectId,path,task:{...task(item),branch:checkout?.branch || '',defaultBranch:row.defaultBranch},mode:'read'})
        branch = state.branch || ''
        const mainPath = projectPath(context.projectId)
        const isMainPath = !mainPath || realpathSync(path) === realpathSync(mainPath)
        const defaultBranch = refs.git.defaultBranch || ''
        if (!checkout?.path || isMainPath || !branch || !defaultBranch || !row.defaultBranch ||
            defaultBranch !== row.defaultBranch || state.defaultBranch !== defaultBranch || branch === defaultBranch ||
            !state.isGit || !state.matchesRemote || !state.branchOk || !state.basedOnDefault) reject('绑定 Git 任务需要 origin 匹配、基于当前默认分支的独立功能 worktree。','BIND_REQUIRES_WORKTREE')
        if (refs.git.worktrees?.filter(tree => tree.branch === branch).length !== 1) reject('任务分支必须由当前会话工作区独占。','TASK_CONFLICT')
        deliveryBaseline = JSON.stringify({kind:'git',branch,base:state.baseSha,head:state.head})
        await assertExclusiveBranch(context.projectId,{...item,threadId:context.threadId},branch)
      } else {
        const captured = await reportDelivery({projectId:context.projectId,path,task:item,mode:'capture'})
        deliveryBaseline = captured.baseline
      }
      assertLiveContext(context)
      transaction(() => {
        const liveThread = db.prepare('SELECT turnId,projectId FROM thread WHERE id=?').get(context.threadId)
        const liveTurn = db.prepare("SELECT 1 FROM turn WHERE id=? AND threadId=? AND status IN ('starting','running','waiting')").get(context.turnId,context.threadId)
        const latest = getTask.get(item.id,context.projectId)
        const latestRow = config(context.projectId)
        if (['adapter','remoteHost','remoteRef','assignee','authenticatedUser'].some(key => latestRow[key] !== bindingSnapshot[key]))
          reject('任务连接或认证已变化，绑定已拒绝。','TASK_CONFLICT')
        if (!liveThread || liveThread.projectId !== context.projectId || liveThread.turnId !== context.turnId || !liveTurn ||
            !latest || latest.threadId || latest.activeTurnId || latest.remoteState !== 'open' || latest.status !== 'inbox' ||
            [...active.values()].some(entry => entry.taskId === item.id) || (queues.get(context.projectId) || []).some(entry => entry.taskId === item.id)) {
          reject('当前轮次或任务队列已变化，绑定已拒绝。','TASK_CONFLICT')
        }
        const latestCommentId = db.prepare('SELECT id FROM workTaskComment WHERE taskId=? ORDER BY rowid DESC LIMIT 1').get(item.id)?.id || ''
        const changed = db.prepare("UPDATE workTask SET threadId=?,branch=?,deliveryBaseline=?,lastHandledCommentId=?,updatedAt=? WHERE id=? AND projectId=? AND threadId IS NULL AND status='inbox' AND remoteState='open' AND activeTurnId='' AND updatedAt=?")
          .run(context.threadId,branch,deliveryBaseline,latestCommentId,nowMs(),item.id,context.projectId,item.updatedAt)
        if (!changed.changes) reject('任务状态已变化，请重新读取后重试。','TASK_CONFLICT')
        db.prepare("UPDATE thread SET memoryMode='disabled' WHERE id=?").run(context.threadId)
        db.prepare('UPDATE turn SET memoryEligible=0 WHERE id=? AND threadId=?').run(context.turnId,context.threadId)
      })
      Object.assign(context,{taskId:item.id,dispatchLocked:true})
      push(); return {bound:true,task:task(getTask.get(item.id,context.projectId))}
    }
    if (command === 'unbind') {
      if (!context.dispatchLocked || !owned || owned.threadId !== context.threadId) reject('当前会话没有可解绑任务。','TASK_NOT_FOUND')
      if (owned.status === 'running' || owned.activeTurnId) reject('任务运行期间不能解绑。','TASK_CONFLICT')
      assertLiveContext(context)
      if (owned.branch && owned.status !== 'done' && owned.remoteState === 'open') reject('该 Git 任务尚有未验收的任务分支，无法解绑会话。','TASK_CONFLICT')
      transaction(() => {
        const latest = getTask.get(owned.id,context.projectId)
        if (!latest || latest.threadId !== context.threadId || latest.activeTurnId || latest.status === 'running' ||
            latest.branch && latest.status !== 'done' && latest.remoteState === 'open') reject('该 Git 任务尚有未验收的任务分支，无法解绑会话。','TASK_CONFLICT')
        const changed = db.prepare("UPDATE workTask SET threadId=NULL,updatedAt=? WHERE id=? AND threadId=? AND status<>'running' AND activeTurnId='' ").run(nowMs(),owned.id,context.threadId)
        if (!changed.changes) reject('任务状态已变化，无法解绑。')
      })
      Object.assign(context,{taskId:null,dispatchLocked:true,unboundInTurn:true})
      push(); return {bound:false,task:null}
    }
    if (['dispatch','retry','cancel'].includes(command)) {
      if (context.dispatchLocked) reject('当前任务会话不能递归派发、重试或取消任务。','DISPATCH_LOCKED')
      const item = resolveTask(context.projectId,payload.id ?? payload.number)
      if (!item) reject('任务不存在。','TASK_NOT_FOUND')
      checkExpected(item,payload.expectedUpdatedAt)
      if (command === 'dispatch') return handle({action:'dispatch',projectId:context.projectId,taskId:item.id,
        ...(payload.expectedUpdatedAt !== undefined && {expectedUpdatedAt:payload.expectedUpdatedAt}),
        ...(payload.provider !== undefined && {provider:payload.provider}),
        ...(payload.model !== undefined && {model:payload.model}),
        ...(payload.effort !== undefined && {effort:payload.effort})},{assertLive})
      if (command === 'retry') return handle({action:'retry',projectId:context.projectId,taskId:item.id,
        ...(payload.expectedUpdatedAt !== undefined && {expectedUpdatedAt:payload.expectedUpdatedAt})},{assertLive})
      return handle({action:'cancel',projectId:context.projectId,taskId:item.id,
        ...(payload.expectedUpdatedAt !== undefined && {expectedUpdatedAt:payload.expectedUpdatedAt})},{assertLive})
    }
    if (command === 'report') {
      if (!owned || owned.id !== context.taskId || !context.dispatchLocked) reject('仅挂钩任务的会话可上报结果。','REPORT_NOT_ALLOWED')
      if (!['in_review','needs_human'].includes(payload.status) || typeof payload.summary !== 'string' || !payload.summary.trim() || payload.summary.length > MAX_TEXT) reject('任务上报参数无效。','INVALID_ARGS')
      if (prLocks.has(`${context.projectId}:${owned.id}`)) reject('任务正在验收，请稍后重试。','TASK_CONFLICT')
      const row = config(context.projectId)
      assertTaskBinding(row,owned)
      if (owned.remoteState !== 'open') reject('远端任务已关闭，不能上报结果。','REPORT_NOT_ALLOWED')
      const key = context.turnId
      if (turnReports.has(key)) return turnReports.get(key)
      const threadNow = db.prepare('SELECT turnId FROM thread WHERE id=? AND projectId=?').get(context.threadId,context.projectId)
      const activeOtherTurn = db.prepare(`SELECT 1 FROM turn WHERE threadId=? AND id<>? AND status IN ${locked} LIMIT 1`).get(context.threadId,context.turnId)
      if (!threadNow || threadNow.turnId !== context.turnId || activeOtherTurn) reject('当前会话存在并发轮次，未上报结果。')
      if (owned.activeTurnId === context.turnId) {
        let report
        transaction(() => {
          const latest = getTask.get(owned.id,context.projectId)
          const thread = db.prepare('SELECT turnId FROM thread WHERE id=? AND projectId=?').get(context.threadId,context.projectId)
          const turn = db.prepare("SELECT 1 FROM turn WHERE id=? AND threadId=? AND status IN ('starting','running','waiting')").get(context.turnId,context.threadId)
          const other = db.prepare(`SELECT 1 FROM turn WHERE threadId=? AND id<>? AND status IN ${locked} LIMIT 1`).get(context.threadId,context.turnId)
          if (!latest || latest.threadId !== context.threadId || latest.activeTurnId !== context.turnId || thread?.turnId !== context.turnId || !turn || other ||
              prLocks.has(`${context.projectId}:${latest.id}`) || !canReportTaskStatus(latest.status,payload.status)) reject('当前任务状态不允许上报该结果。','REPORT_NOT_ALLOWED')
          report = {taskId:latest.id,status:payload.status,summary:redactSecrets(payload.summary).slice(0,MAX_TEXT).trim()}
        })
        turnReports.set(key,report); return report
      }
      if (owned.activeTurnId) reject('任务已有并发执行轮次。','TASK_CONFLICT')
      let inserted
      transaction(() => {
        const turnKey = JSON.stringify({turnId:context.turnId})
        const prior = db.prepare('SELECT id,body,syncState FROM workTaskComment WHERE taskId=? AND meta=?').get(owned.id,turnKey)
        if (prior) { inserted = {id:prior.id,taskId:owned.id,body:payload.summary.trim(),role:'agent',syncState:prior.syncState,createdAt:nowMs()}; return }
        const thread = db.prepare('SELECT turnId FROM thread WHERE id=? AND projectId=?').get(context.threadId,context.projectId)
        const active = db.prepare("SELECT 1 FROM turn WHERE threadId=? AND id<>? AND status IN ('starting','running','waiting','cancelling','background') LIMIT 1").get(context.threadId,context.turnId)
        const turn = db.prepare("SELECT 1 FROM turn WHERE id=? AND threadId=? AND status IN ('starting','running','waiting')").get(context.turnId,context.threadId)
        const latest = getTask.get(owned.id,context.projectId)
        if (!thread || thread.turnId !== context.turnId || active || !turn || latest.threadId !== context.threadId || latest.activeTurnId || latest.remoteState !== 'open' || !canReportTaskStatus(latest.status,payload.status) || prLocks.has(`${context.projectId}:${latest.id}`)) reject('当前任务或会话存在并发变化，未上报结果。')
        const commentId = randomUUID(), stamp = nowMs(), summary = redactSecrets(payload.summary).slice(0,MAX_TEXT).trim()
        const signed = formatTaskComment({body:redactSecrets(summary).slice(0,MAX_TEXT).trim(),role:'agent',taskId:owned.id,commentId})
        const changed = db.prepare('UPDATE workTask SET status=?,updatedAt=? WHERE id=? AND updatedAt=? AND activeTurnId=\'\'')
          .run(payload.status,stamp,owned.id,latest.updatedAt)
        if (!changed.changes) reject('任务状态已变化，请重新读取后重试。')
        db.prepare("INSERT INTO workTaskComment(id,taskId,author,role,meta,body,syncState,createdAt) VALUES(?,?,?,'agent',?,?,'pending',?)")
          .run(commentId,owned.id,row.authenticatedUser,turnKey,signed,stamp)
        inserted = {id:commentId,taskId:owned.id,body:summary,role:'agent',syncState:'pending',createdAt:stamp}
      })
      const report = {taskId:owned.id,status:payload.status,summary:redactSecrets(payload.summary).slice(0,MAX_TEXT).trim(),comment:inserted}
      turnReports.set(key,report); push()
      notice('needs_attention')
      try { await sendComment(row,owned,{id:inserted.id,taskId:owned.id,body:formatTaskComment({body:inserted.body,role:'agent',taskId:owned.id,commentId:inserted.id}),author:row.authenticatedUser},adapterFor(row)) }
      catch (error) {
        clearAuthOnFailure(context.projectId,error)
        db.prepare("UPDATE workTask SET lastError='评论回写失败，可重试',updatedAt=? WHERE id=?").run(nowMs(),owned.id)
        push()
      }
      return report
    }
    reject('FishTask 命令无效。')
  }
  async function environmentCommand(input, context, approve) {
    if (!taskEnvironment || !context || !input.args || Object.keys(input.args).length) reject('工具参数无效。','INVALID_ARGS')
    assertLiveContext(context)
    const status = await handle({ action:'environment', projectId:context.projectId })
    if (input.command === 'env.check' || status.gh || status.running) {
      const { expectedPath, ...summary } = status
      return summary
    }
    if (!approve || !status.command || context.unboundInTurn || context.dispatchLocked) reject('安装不可用。','INSTALL_UNAVAILABLE')
    const started = nowMs()
    const choice = await approve({ title:'安装 GitHub CLI', detail:status.command,
      options:[{id:'cancel',label:'取消'}, {id:'install',label:'确认安装'}] })
    if (choice !== 'install' || nowMs() - started >= DESKTOP.work.setupTimeoutMs) return { started:false }
    assertLiveContext(context)
    return handle({ action:'installGh', projectId:context.projectId })
  }
  function handleAgent(input, context, approve) {
    if (['env.check','env.install'].includes(input?.command)) return environmentCommand(input, context, approve)
    if (!['bind','unbind','dispatch','retry','cancel','report','create','comment'].includes(input?.command) || typeof context?.turnId !== 'string') return runAgentCommand(input,context)
    const key = context.turnId, previous = turnCommandTails.get(key) || Promise.resolve()
    const job = previous.then(() => runAgentCommand(input,context), () => runAgentCommand(input,context))
    const tail = job.then(() => {},() => {})
    turnCommandTails.set(key,tail)
    tail.finally(() => { if (turnCommandTails.get(key) === tail) turnCommandTails.delete(key) })
    return job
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
    return owned ? { projectId,taskId:owned.id,dispatchLocked:true,taskNumber:owned.number || owned.externalId,
      taskTitle:owned.title,taskStatus:owned.status,taskBranch:owned.branch || '' } : { projectId,taskId:null,dispatchLocked:false }
  }
  function instructions(context = {}) {
    const isBound = Boolean(context.taskId)
    const title = String(context.taskTitle || '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char])).replace(/[\r\n]/g,' ').slice(0,180)
    const bound = isBound ? `Bound task: #${String(context.taskNumber || '').replace(/^#/,'')} (${title}) | id=${context.taskId} | status=${context.taskStatus || 'unknown'} | branch=${context.taskBranch || '(none)'} | dispatchLocked=true` : 'Bound task: none'
    return `projectId=${context.projectId || ''} | bound=${isBound}\n${bound}\nFishTask: current, list, sync, read, create, dispatch, retry, cancel, bind, unbind, comment, report. Use one JSON object; omit it for {}.`
  }
  return { handle, handleAgent, turnContext, instructions, sync, enqueue, getTask, list,
    isApprovalLocked: (projectId,taskId) => prLocks.has(`${projectId}:${taskId}`),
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
    onWakeTurn: ({threadId,fromTurnIds=[],toTurnId}) => {
      if (!toTurnId) return
      const item = db.prepare("SELECT * FROM workTask WHERE threadId=? AND status IN ('running','needs_human')").get(threadId)
      if (!item) return
      const previousTurnId = item.activeTurnId
      db.prepare('UPDATE workTask SET activeTurnId=?,status=\'running\',updatedAt=? WHERE id=? AND activeTurnId=?')
        .run(toTurnId,nowMs(),item.id,previousTurnId)
      const entry = active.get(`${item.projectId}:${item.id}`)
      if (entry?.threadId === threadId) entry.turnId = toTurnId
      for (const fromTurnId of new Set([...fromTurnIds,previousTurnId].filter(Boolean))) {
        if (turnReports.has(fromTurnId)) { turnReports.set(toTurnId,turnReports.get(fromTurnId)); turnReports.delete(fromTurnId) }
      }
    },
    onTurnSettled: async ({threadId,turnId,status,finalAnswer:reportedFinalAnswer}) => {
    if (!rememberSettled(turnId)) return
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
        const finalStatus = transitionTaskStatus(previous,desired)
        const replyRows = db.prepare("SELECT status,phase,text FROM message WHERE turnId=? AND role='assistant' ORDER BY seq").all(turnId)
        const replies = []
        let reply
        for (const row of replyRows) {
          if (row.status !== 'continuation') {
            reply = { phase:row.phase || '', text:row.text || '' }
            replies.push(reply)
          } else if (reply) reply.text += row.text || ''
        }
        const finalAnswer = typeof reportedFinalAnswer === 'string' ? reportedFinalAnswer : fallbackFinalAnswer(replies.map(item=>({phase:item.phase,body:item.text})))
        const summary = redactSecrets(explicit?.summary || finalAnswer || result.summary || '').slice(0,MAX_TEXT).trim()
        let pendingComment, failedComment
        transaction(() => {
          const latest = getTask.get(item.id,item.projectId)
          if (!latest || latest.threadId !== threadId || latest.activeTurnId !== turnId || !['running','needs_human'].includes(latest.status)) reject('任务结算状态已变化。')
          const latestRow = config(item.projectId)
          const connectionMatches = latest.adapter === latestRow.adapter && latest.remoteHost === latestRow.remoteHost && latest.remoteRef === latestRow.remoteRef
          const authenticated = connectionMatches && latestRow.authenticatedUser && latestRow.authenticatedUser === latestRow.assignee
          const priorAuthor = active.get(`${item.projectId}:${item.id}`)?.dispatchedAuthor ||
            db.prepare("SELECT author FROM workTaskComment WHERE taskId=? AND role='agent' AND author<>'' ORDER BY rowid DESC LIMIT 1").get(item.id)?.author
          if (latest.status === 'needs_human') db.prepare("UPDATE workTask SET status='running' WHERE id=? AND activeTurnId=?").run(item.id,turnId)
          const changed = db.prepare("UPDATE workTask SET status=?,activeTurnId='',updatedAt=? WHERE id=? AND threadId=? AND activeTurnId=? AND status IN ('running','needs_human')")
            .run(finalStatus,nowMs(),item.id,threadId,turnId)
          if (!changed.changes) reject('任务结算状态已变化。')
          if (summary) {
            const commentId = randomUUID(), stamp = nowMs()
            const safeSummary = redactSecrets(summary).slice(0,MAX_TEXT).trim()
            const signed = formatTaskComment({body:safeSummary,role:'agent',taskId:item.id,commentId})
            const author = authenticated ? latestRow.authenticatedUser : priorAuthor || latestRow.assignee || ''
            const syncState = authenticated ? 'pending' : 'failed'
            db.prepare('INSERT INTO workTaskComment(id,taskId,author,role,body,syncState,createdAt) VALUES(?,?,?,\'agent\',?,?,?)')
              .run(commentId,item.id,author,signed,syncState,stamp)
            if (authenticated) pendingComment = {id:commentId,taskId:item.id,body:signed,author,createdAt:stamp}
            else failedComment = commentId
          }
        })
        if (pendingComment) {
          try {
            if (!row.authenticatedUser || row.authenticatedUser !== row.assignee) reject('当前项目的远端账号未验证或与 assignee 不一致。','AUTH_REQUIRED')
            const adapter = adapterFor(row), auth = await verify(row,adapter)
            if (auth !== pendingComment.author || auth !== row.assignee) reject('评论作者与 assignee 不一致。','AUTH_REQUIRED')
            await sendComment(row,item,pendingComment,adapter)
          } catch (error) {
            clearAuthOnFailure(item.projectId,error)
            db.prepare("UPDATE workTaskComment SET syncState='failed' WHERE id=? AND taskId=? AND externalCommentId IS NULL")
              .run(pendingComment.id,item.id)
            db.prepare("UPDATE workTask SET lastError='评论回写失败，可重试',updatedAt=? WHERE id=?").run(nowMs(),item.id)
            push()
          }
        }
        if (failedComment) db.prepare("UPDATE workTask SET lastError='评论回写失败，可重试',updatedAt=? WHERE id=?").run(nowMs(),item.id)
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
