/** Work-only SQLite projections. Provider objects and native references never enter a snapshot. */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { dirname } from 'node:path'
import { realpathSync } from 'node:fs'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { isLocalePreference } from '../../shared/i18n/index.js'
import { readResolvedLocale, writeLocalePreference } from '../../shared/i18n/storage.js'
import { bindProject, validateProject } from './project.js'
import { decodeDraft } from './algorithms/composer.js'
import { plainDraftText } from './algorithms/citations.js'
import { correctMessage, forkThread, installHistoryViews } from './forks.js'
import { checkouts } from './checkouts.js'
import { scratchFolders } from './scratch.js'
import { now, openDatabase, reject, WorkError } from './database.js'
import { timeline, titleOf } from './timeline.js'
import { agentReader, legacyAgent } from './agent-threads.js'
import { textGeneration } from './text-generation.js'
import { validPrices } from './algorithms/usage-settings.js'
import { providerSettings } from './provider-settings.js'
import { effective } from './algorithms/provider-settings.js'
import { driverOf, providerId } from './algorithms/provider-settings.js'
import { providers } from './manifest.js'
import { isEffort, isModelId } from './models.js'
import { workIssues } from './issues.js'
import { createMemories } from './memories/index.js'
import { parseMemoryCitations } from './memories/algorithms/citations.js'
import { defaultAgentRoles, normalizeAgentRole } from './algorithms/agent-routing.js'
import { createTaskStore } from './tasks/store.js'
import { monitorCalls } from './algorithms/call-monitor.js'
import { createWorktree, rollbackCreatedWorktree } from './git-worktrees.js'
import { formatBranchName } from './algorithms/branch-name.js'
import { selectTaskExecution } from './algorithms/task-execution.js'
import { createTaskDelivery } from './tasks/delivery.js'
import { parseTaskComment } from '../../../core/modules/work-tasks/algorithms/comment-signature.js'

const limits = DESKTOP.work
export function resolveTaskExecution({ projectId, row, override, catalog, inspect, agentEnabled, db, registered = () => true }) {
  const candidates = catalog
    .filter(item => effective(item,projectId) && item.available !== false && registered(item.id))
    .map(item => item.id)
  const candidateSet = new Set(candidates)
  const infoFor = id => {
    if (!candidateSet.has(id) || !agentEnabled(driverOf(id))) return null
    const info = inspect(id, projectId)
    return info?.available ? info : null
  }
  const result = selectTaskExecution({
    override,
    projectDefault: row?.defaultProvider
      ? { provider: row.defaultProvider, model: row.defaultModel || '', effort: row.defaultEffort || '' }
      : null,
    recentThreads: () => [
      ...db.prepare('SELECT provider,instanceId,model,effort FROM thread WHERE projectId=? ORDER BY updatedAt DESC LIMIT 50').all(projectId),
      ...db.prepare('SELECT provider,instanceId,model,effort FROM thread WHERE projectId<>? ORDER BY updatedAt DESC LIMIT 50').all(projectId),
    ],
    candidates,
    infoFor,
  })
  if (!result.ok) reject(result.reason)
  return { provider: result.provider, model: result.model, effort: result.effort }
}
// macOS's display name can contain spaces and Unicode that its DNS name loses.
// Resolve it once in the work host, without gating the first SQLite snapshot.
let computerName
function localDeviceName(onChange) {
  let name = hostname().replace(/\.local\.?$/i, '')
  if (process.platform === 'darwin') {
    computerName ??= new Promise(resolve => {
      execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], {
        cwd: '/', env: {}, timeout: limits.availabilityTimeoutMs, maxBuffer: limits.maxPathChars,
      }, (error, output) => resolve(error ? '' : output.trim()))
    }).catch(() => '')
    computerName.then(value => {
      if (!value || value === name || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)) return
      name = value
      onChange()
    })
  }
  return () => name
}

import { commands } from './commands.js'
const identifier = value => typeof value === 'string' && value.length <= limits.maxRequestIdChars && /^[A-Za-z0-9_.:-]+$/.test(value)
const size = value => Buffer.byteLength(JSON.stringify(value))
const disabled = {
  inspect: () => ({ available: false, reason: '未启用执行器。', model: '' }),
  notices: () => false,
}

function validField(key, value, request) {
  if (key === 'nativeConfirmedReset') return value === true
  if (key === 'answers') return Array.isArray(value) && value.length <= limits.maxApprovalOptions && size(value) < limits.maxRequestBytes
  if (key === 'input') return value && typeof value === 'object' && !Array.isArray(value) && identifier(value.action) && size(value) < limits.maxRequestBytes / 2
  if (key === 'workspaceId' && !value) return value === ''
  if (key === 'worktreeIds') return Array.isArray(value) && value.length > 0 && value.length <= limits.maxEntries &&
    new Set(value).size === value.length && value.every(identifier)
  if (['startFromOrigin', 'isRemote', 'create', 'deleteWorktree', 'settled', 'pinned'].includes(key)) return typeof value === 'boolean'
  if (typeof value !== 'string') return false
  if (key === 'title') return value.isWellFormed() && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)
  if (key === 'mode') return request.type === 'setThreadMemoryMode'
    ? value === 'enabled' || value === 'disabled' : value === 'queue' || value === 'steer'
  if (key === 'agyPermission') return value === 'full' || value === 'ask'
  if (key === 'locale') return isLocalePreference(value)
  if (key === 'envMode') return value === 'local' || value === 'worktree'
  if (key === 'branch') return value.length <= limits.maxPathChars && value.isWellFormed() &&
    !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)
  if (key === 'previousThreadId' && !value) return true
  if (key === 'draft' || key === 'path') return true
  if (key === 'model' || key === 'expectedModel') return value === '' || isModelId(value)
  if (key === 'effort' || key === 'expectedEffort') return value === '' || isEffort(value)
  return identifier(value)
}

function validate(request) {
  let keys = commands.get(request.type)
  if (request.type === 'startTurn' || request.type === 'retryTurn') {
    keys = keys.concat(['expectedProvider', 'expectedProjectId', 'expectedModel', 'expectedEffort', 'expectedWorkspaceId']
      .filter(key => Object.hasOwn(request, key)))
  } else if (request.type === 'issues' && Object.hasOwn(request, 'threadId')) {
    keys = keys.concat('threadId')
  } else if (request.type === 'deleteThread' && request.deleteWorktree === true) {
    keys = keys.concat(['deleteWorktree','expectedWorkspaceId'])
  } else if (request.type === 'memories' && request.input?.action === 'reset' && request.nativeConfirmedReset === true) {
    keys = keys.concat('nativeConfirmedReset')
  } else if (['saveSessionDraft', 'saveDraft'].includes(request.type)) {
    keys = keys.concat(['model', 'effort', 'agyPermission'].filter(key => Object.hasOwn(request, key)))
    if (request.type === 'saveDraft' && Object.hasOwn(request, 'provider')) keys.push('provider')
  }
  if (!keys || Object.keys(request).length !== keys.length + 2 ||
      !keys.every(key => Object.hasOwn(request, key) && validField(key, request[key], request))) reject('工作请求格式不正确。')
  if ('provider' in request && !providerId(request.provider)) reject('请选择已登记的智能体提供方。')
  if (['saveSessionDraft', 'moveSessionDraft'].includes(request.type) &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(request.threadId)) {
    reject('草稿标识无效。')
  }
  if ('draft' in request && (request.draft.length > limits.maxDraftChars || request.draft.includes('\0') || !request.draft.isWellFormed())) {
    reject('草稿过长或包含无效字符。')
  }
}

export function openWorkspace({ directory, protectedRoots, runner = disabled, details, detailsEnabled, issuesEnabled = () => false,
  memoriesEnabled = () => false, providerDrivers, allowTextGeneration = true, quick, storage,
  tasksEnabled = () => false, taskAdapters, taskDispatch, taskCancel, taskDelivery, startGitHubLogin, taskEnvironment }) {
  const database = openDatabase(directory)
  const { db, transaction } = database
  installHistoryViews(db)
  const policy = { protectedRoots: [...protectedRoots, directory] }
  const localeFile = join(directory, DESKTOP.files.locale)
  const scratch = scratchFolders(directory, policy)
  let publish, timer, closing = false, broken = false
  function available(project) {
    try { return validateProject(project, policy) }
    catch { return false }
  }
  function push(fatal = false) {
    if (closing) return
    if (fatal) broken = true
    if (!publish || timer) return
    timer = setTimeout(() => {
      timer = null
      try {
        if (broken) throw new Error()
        publish({ type: 'update', state: snapshot() })
      } catch { publish({ type: 'disconnected' }) }
    }, limits.pushDelayMs)
  }
  function notice(kind) {
    if (closing || !publish || !['needs_attention', 'completed', 'failed'].includes(kind)) return
    try {
      if (!runner.notices()) return
      const { noticeLevel } = db.prepare('SELECT noticeLevel FROM settings').get()
      if (noticeLevel === 'all' || (noticeLevel === 'attention' && kind === 'needs_attention')) {
        // The committed transition is consumed once. Never scan old rows on restart.
        publish({ v: 1, kind })
      }
    } catch { /* Losing a bubble must never affect execution. */ }
  }
  const settings = runner.configure && providerSettings({ ...database, directory }, runner, providerDrivers)
  const inspect = (id, projectId) => settings ? settings.inspect(id, projectId) : runner.inspect(id)
  const generators = settings && allowTextGeneration ? textGeneration({ ...database, directory, runner, inspect, push }) : null
  const roleModels = id => {
    return settings?.inspect(id)?.models ?? []
  }
  const resolveAgentProvider = value => {
    if (settings?.has(value)) return value
    const match = settings?.handle({ action: 'read' }).find(item => item.driver === value)
    return match?.id ?? ''
  }
  const normalizeRole = role => normalizeAgentRole(role, {
    now, driverOf, resolveProvider: resolveAgentProvider, models: roleModels, isEffort,
  })
  const agentRoleContext = () => {
    const catalog = settings?.handle({ action: 'read' }) ?? []
    return {
      roles: db.prepare('SELECT id,title,providerId,model,effort,whenToUse FROM agentRole ORDER BY id').all(),
      providers: catalog.map(item => ({ id: item.id, driver: item.driver, name: item.name, enabled: item.enabled, available: item.available,
        models: (item.models ?? roleModels(item.id)).map(model => ({ id: model.id, name: model.name, efforts: model.efforts, defaultEffort: model.defaultEffort })) })),
      normalize: role => {
        if (!role?.providerId || !settings?.has(resolveAgentProvider(role.providerId))) return null
        return normalizeRole(role)
      },
      maxRoles: DESKTOP.work.crossAgents.maxRoles,
      now,
    }
  }
  const memories = createMemories({ ...database, directory, textGeneration: generators, enabled: memoriesEnabled, push, agentRoleContext })
  function agentRoles(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) reject('分工配置无效。')
    const action = input.action
    if (action === 'read') {
      if (Object.keys(input).length !== 1) reject('分工配置无效。')
    } else if (action === 'save') {
      if (Object.keys(input).length !== 2 || !input.role || typeof input.role !== 'object' || Array.isArray(input.role) ||
          Object.keys(input.role).length !== 6 ||
          !['id','title','providerId','model','effort','whenToUse'].every(key => Object.hasOwn(input.role,key))) reject('分工配置无效。')
      const normalized = normalizeRole(input.role)
      if (!normalized) reject('分工配置无效。')
      if (normalized.providerId && !settings?.has(normalized.providerId)) reject('请选择已登记的提供方实例。')
      const exists = db.prepare('SELECT id FROM agentRole WHERE id=?').get(normalized.id)
      if (!exists && db.prepare('SELECT count(*) count FROM agentRole').get().count >= DESKTOP.work.crossAgents.maxRoles) reject('分工角色数量已达到上限。')
      db.prepare(`INSERT INTO agentRole(id,title,providerId,model,effort,whenToUse,updatedAt) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET title=excluded.title,providerId=excluded.providerId,model=excluded.model,
        effort=excluded.effort,whenToUse=excluded.whenToUse,updatedAt=excluded.updatedAt`)
        .run(normalized.id,normalized.title,normalized.providerId,normalized.model,normalized.effort,normalized.whenToUse,normalized.updatedAt)
    } else if (action === 'delete') {
      if (Object.keys(input).length !== 2 || typeof input.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(input.id)) reject('分工配置无效。')
      if (db.prepare('SELECT 1 FROM agentRole WHERE id=?').get(input.id)) {
        memories.removeRoleHandbook(input.id)
        db.prepare('DELETE FROM agentRole WHERE id=?').run(input.id)
      }
    } else if (action === 'reset') {
      if (Object.keys(input).length !== 1) reject('分工配置无效。')
      const removed = db.prepare('SELECT id FROM agentRole').all().map(role => role.id).filter(id => !defaultAgentRoles.some(role => role.id === id))
      for (const id of removed) memories.removeRoleHandbook(id)
      db.prepare('DELETE FROM agentRole').run()
      const insert = db.prepare(`INSERT INTO agentRole(id,title,whenToUse,updatedAt) VALUES(?,?,?,?)`)
      for (const role of defaultAgentRoles) insert.run(role.id,role.title,role.whenToUse,now())
    } else reject('未知的分工配置操作。')
    const catalog = settings?.handle({ action: 'read' }) ?? []
    return { roles: db.prepare('SELECT * FROM agentRole ORDER BY id').all(), maxRoles: DESKTOP.work.crossAgents.maxRoles,
      providers: catalog.map(item => ({ id:item.id,driver:item.driver,name:item.name,enabled:item.enabled,available:item.available,
        models:(item.models ?? roleModels(item.id)).map(model => ({ id:model.id,name:model.name,efforts:model.efforts,defaultEffort:model.defaultEffort })) })) }
  }
  function agentRolesFromTurn(input) {
    if (!input || !['read', 'save'].includes(input.action)) reject('仅支持读取或保存分工配置。')
    const result = transaction(() => agentRoles(input))
    if (input.action === 'save') push()
    return result
  }
  const workspaces = checkouts({ ...database, directory, policy, scratch, available, push, runner, generators })
  workspaces.generators = generators
  let panelRevision = 0
  const panel = details?.({ db, workspaces, enabled: detailsEnabled, runner, changed() { panelRevision++; push() } })
  workspaces.details = panel
  const issues = workIssues(db, issuesEnabled)
  const taskDeliveryService = taskDelivery || createTaskDelivery()
  let taskRevision = 0
  const taskPush = () => { taskRevision++; push() }
  let turns, taskService
  async function dispatchTask({ projectId,task,override,reason }) {
    if (taskDispatch) return taskDispatch({ projectId,task,...(override && { override }) })
    if (!tasksEnabled()) reject('任务中心未启用或未授权。')
    const project = db.prepare('SELECT * FROM project WHERE id=?').get(projectId)
    if (!project || !available(project)) reject('项目目录不可用，无法派发任务。')
    const row = db.prepare('SELECT * FROM projectTaskConfig WHERE projectId=?').get(projectId)
    const catalog = settings?.handle({ action:'read' }) ?? Object.keys(providers).map(id => ({id,enabled:true,available:true}))
    let threadId = task.threadId, branch = task.branch, cwd = project.path, binding, createdTree
    const existingThread = threadId ? db.prepare('SELECT * FROM thread WHERE id=?').get(threadId) : null
    const execution = existingThread ? null : resolveTaskExecution({ projectId,row,override,catalog,inspect,
      agentEnabled:driver => runner.agentEnabled(driver),db,registered:id => settings?.has(id) || Object.hasOwn(providers,id) })
    try {
      const git = (await workspaces.refs(projectId)).git
      if (git.isRepo && !threadId) {
        const base = git.defaultBranch || row?.defaultBranch || git.currentBranch
        if (!base) reject('未找到可用的 Git 基准分支。')
        const number = String(task.number || task.externalId).replace(/^#/,'').replace(/[^0-9a-z-]/gi,'-').toLowerCase().slice(0,30)
        const slug = formatBranchName(task.title, DESKTOP.work.maxBranchFragmentChars).replace(/^t3\//,'')
        branch = (`issue-${number}-${slug}`).slice(0, Math.min(200,limits.maxPathChars)).replace(/[-./]+$/,'')
        const deliveryTask = {...task,remoteHost:row.remoteHost,remoteRef:row.remoteRef,defaultBranch:base}
        const preflight = await taskDeliveryService({ projectId,path:project.path,task:deliveryTask,mode:'preflight' })
        if (!preflight?.matchesRemote) reject('本地 origin 与任务绑定的远端仓库不匹配。')
        const root = join(dirname(realpathSync.native(directory)), DESKTOP.files.worktrees)
        workspaces.assertReady(projectId)
        createdTree = await createWorktree(project.path,{baseRef:base,isRemote:false,startFromOrigin:true,branch},root)
        binding = bindProject(createdTree.path,policy)
        cwd = binding.path
      } else if (threadId) {
        const existing = db.prepare('SELECT id FROM thread WHERE id=? AND projectId=?').get(threadId,projectId)
        if (!existing) reject('原任务会话已移除，无法恢复到未知工作区。')
        const checkout = db.prepare('SELECT path FROM checkout WHERE threadId=?').get(threadId)
        if (task.branch && !checkout?.path) reject('原任务工作区已失效，禁止重新创建未知分支。')
        cwd = checkout?.path || project.path
      }
      const baseBranch = git.defaultBranch || row?.defaultBranch || ''
      const baseline = await taskDeliveryService({ projectId,path:cwd,task:{...task,branch,remoteHost:row?.remoteHost,remoteRef:row?.remoteRef,defaultBranch:baseBranch},mode:'capture' })
      threadId ||= randomUUID()
      const thread = db.prepare('SELECT * FROM thread WHERE id=?').get(threadId)
      const authenticatedUser = row?.authenticatedUser || ''
      const cursor = task.lastHandledCommentId || ''
      const pending = db.prepare(`SELECT id,author,role,body FROM workTaskComment
        WHERE taskId=? AND rowid>coalesce((SELECT rowid FROM workTaskComment WHERE taskId=? AND id=?),0)
          AND role='human' AND author=? AND syncState='synced' ORDER BY rowid`).all(task.id,task.id,cursor,authenticatedUser)
      const heading = `你正在处理工作台任务，请只在当前任务工作区完成工作。\n任务 ${task.number || task.externalId}: ${task.title}\n\n`
      const commentHeader = '未处理本人评论：\n'
      const truncation = `…[内容已截断；请调用 $CHONKYFISH_TASK read '{"id":"${task.id}"}' 查看完整内容]`
      const totalBudget = Math.max(0, limits.maxDraftChars - (pending.length ? commentHeader.length + 2 : 0))
      const headingBudget = Math.min(heading.length, Math.max(0,totalBudget - (pending.length ? Math.min(12000,Math.floor(totalBudget / 2)) : 0)))
      const bodyLimit = Math.max(0, totalBudget - headingBudget - (pending.length ? Math.min(12000,Math.floor(totalBudget / 2)) : 0))
      const body = task.body || ''
      const bodyText = body.slice(0, Math.max(0,bodyLimit - (body.length > bodyLimit ? truncation.length : 0))) +
        (body.length > bodyLimit ? truncation : '')
      const prefix = heading.slice(0,headingBudget) + bodyText
      let remaining = Math.max(0, limits.maxDraftChars - prefix.length - 2 - (pending.length ? commentHeader.length + 2 : 0))
      const included = []
      for (const item of pending) {
        if (remaining <= 0) break
        const label = `[本人 · ${item.author}] `
        const raw = (parseTaskComment(item.body)?.body ?? item.body) || '[空评论]'
        const suffix = included.length ? '' : truncation
        const contentLimit = remaining - label.length
        const content = raw.length > contentLimit
          ? (included.length ? '' : raw.slice(0,Math.max(0,contentLimit - suffix.length)) + suffix)
          : raw
        if (!content) break
        const line = label + content
        included.push({ id:item.id,line })
        remaining -= line.length + 2
      }
      const taskComments = included.map(item => item.line).join('\n\n')
      const draft = prefix + (taskComments ? '\n\n' + commentHeader + taskComments : '')
      const handledCommentId = included.at(-1)?.id || cursor
      let started
      transaction(() => {
      const latest = db.prepare('SELECT * FROM workTask WHERE id=? AND projectId=?').get(task.id,projectId)
      const latestConfig = db.prepare('SELECT * FROM projectTaskConfig WHERE projectId=?').get(projectId)
      const resumableComment = reason === 'comment' && ['needs_human','in_review'].includes(latest?.status)
      const eligibleStatus = latest && (resumableComment || latest.status === 'inbox' || latest.status === 'failed')
      if (!latest || !eligibleStatus || latest.activeTurnId || latest.remoteState !== 'open' ||
          latest.adapter !== latestConfig?.adapter || latest.remoteHost !== latestConfig?.remoteHost || latest.remoteRef !== latestConfig?.remoteRef ||
          !latestConfig?.authenticatedUser || latestConfig.authenticatedUser !== latestConfig.assignee ||
          taskService?.isApprovalLocked(projectId,task.id)) reject('任务派发期间状态、连接、认证或验收锁已变化。','TASK_CONFLICT')
      if (!thread) {
        db.prepare('INSERT INTO thread(id,projectId,provider,instanceId,model,effort,draft,updatedAt) VALUES(?,?,?,?,?,?,?,?)')
          .run(threadId,projectId,driverOf(execution.provider),execution.provider.includes('.') ? execution.provider : null,
            execution.model,execution.effort,draft,now())
        db.prepare("UPDATE thread SET memoryMode='disabled' WHERE id=?").run(threadId)
      }
      if (binding) db.prepare(`INSERT INTO checkout(threadId,id,mode,branch,isRemote,startFromOrigin,path,device,inode,cleaned)
        VALUES(?,?,'local',?,0,0,?,?,?,0) ON CONFLICT(threadId) DO UPDATE SET id=excluded.id,mode='local',branch=excluded.branch,
        path=excluded.path,device=excluded.device,inode=excluded.inode,cleaned=0`)
        .run(threadId,randomUUID(),branch,binding.path,binding.device,binding.inode)
      const changed = db.prepare("UPDATE workTask SET threadId=?,branch=?,lastHandledCommentId=?,status='running',activeTurnId='',lastError='',updatedAt=? WHERE id=? AND projectId=? AND status=? AND activeTurnId='' AND remoteState='open'")
        .run(threadId,branch || '',handledCommentId,Date.now(),task.id,projectId,latest.status)
      if (!changed.changes) reject('任务派发状态已变化。','TASK_CONFLICT')
      if (baseline?.baseline) db.prepare('UPDATE workTask SET deliveryBaseline=? WHERE id=?').run(baseline.baseline,task.id)
      started = turns.start({threadId,inputId:randomUUID(),draft,expectedProjectId:projectId},true)
      db.prepare('UPDATE workTask SET activeTurnId=? WHERE id=?').run(started.turnId,task.id)
      })
      started?.afterCommit?.()
      return { threadId,branch,turnId:started.turnId,waitForSettlement:true }
    } catch (error) {
      if (createdTree) await rollbackCreatedWorktree(project.path,createdTree.path,branch,createdTree.creationTip)
      throw error
    }
  }
  taskService = createTaskStore({ ...database, db, transaction, adapters:taskAdapters, enabled:tasksEnabled, push:taskPush, startGitHubLogin, taskEnvironment,
    notice,
    workspaces,
    projectPath: id => { const project = db.prepare('SELECT * FROM project WHERE id=?').get(id); return project && available(project) ? project.path : null },
    dispatchTask, cancelTask: taskCancel || ((threadId, activeTurnId) => {
      const turnId = activeTurnId || db.prepare('SELECT activeTurnId FROM workTask WHERE threadId=?').get(threadId)?.activeTurnId
        || db.prepare('SELECT turnId FROM thread WHERE id=?').get(threadId)?.turnId
      if (turnId) {
        const background = turns.background(threadId)
        const type = background.backgroundWaiting ? 'stopBackground' : 'cancel'
        const result = turns.control({type,threadId,turnId})
        result.afterCommit?.()
      }
    }),
    reportDelivery: taskDeliveryService })
  const agentProviders = projectId => (settings?.handle({ action:'read' }) ?? []).flatMap(item => {
    const info = inspect(item.id, projectId)
    return info?.available && runner.agentEnabled(item.driver)
      ? [{ id:item.id, driver:item.driver, name:item.name, model:info.model || '' }] : []
  })
  turns = timeline({ ...database, available, runner, inspect, agentProviders, agentRoles: agentRolesFromTurn, push, notice, workspaces, issues, memories,
    onTurnSettled: taskService.onTurnSettled,
    onTurnWaiting: taskService.onTurnWaiting,
    onTurnResumed: taskService.onTurnResumed,
    onWakeTurn: taskService.onWakeTurn,
    taskContext: context => tasksEnabled() ? taskService.turnContext(context) : null,
    taskCommand: taskService.handleAgent,
    taskInstructions: taskService.instructions })
  runner.onHealthChange?.(() => push())
  // Stream live output. Once settled, fetch longer logs only on expansion.
  const recent = db.prepare(`SELECT m.id,m.turnId,m.role,m.title,m.status,m.steeredAt,m.phase,t.provider,t.status turnStatus,
    coalesce(src.instanceId,src.provider) fromProvider,src.selectedModel fromModel,
    coalesce(t.instanceId,t.provider) toProvider,t.selectedModel toModel,
    t.startedAt AS turnStart,CASE WHEN t.status='completed' THEN t.updatedAt END AS turnEnd,
    ${legacyAgent} AS agentHistory, a.revision agentRevision,a.instanceId agentInstanceId,a.model agentModel,
    CASE WHEN s.kind='agent' THEN '' WHEN m.role='step' AND s.kind!='compaction' AND m.status!='running' AND length(m.text)>${limits.inlineStepChars}
      THEN NULL ELSE m.text END AS text, s.kind,s.summary,s.startedAt,s.exitCode,s.durationMs,s.viewedImagePath,s.appId,m.memoryCitations
    FROM message m JOIN turn t ON t.id=m.turnId LEFT JOIN stepInfo s ON s.messageId=m.id
    LEFT JOIN turn src ON src.id=t.forkHandoffFrom AND m.role='user' AND m.steeredAt IS NULL
    LEFT JOIN agentThread a ON a.messageId=m.id
    -- Limit the indexed merge before fetching message bodies and step data.
    WHERE m.seq IN (SELECT seq FROM visibleMessage WHERE viewId=? AND seq<? ORDER BY seq DESC LIMIT ?)
    ORDER BY m.seq DESC`)
  function cursor(threadId, before) {
    const seq = before === 'latest' ? Number.MAX_SAFE_INTEGER :
      db.prepare('SELECT seq FROM visibleMessage WHERE viewId=? AND id=?').get(threadId, before)?.seq
    if (!seq) reject('无法定位原消息。')
    return seq
  }

  // Index only the selected thread, independently of the 80-row transcript
  // pages. Never send step output or the composer's attachment metadata.
  const prompts = db.prepare(`SELECT id,role,CASE WHEN role='user' THEN text ELSE substr(text,1,?) END AS text
    FROM visibleMessage WHERE viewId=? AND seq<? AND role IN ('user','assistant') ORDER BY seq DESC`)
  function historyIndex(threadId, before) {
    const items = []
    let assistant = '', bytes = limits.historyBytes
    for (const row of prompts.iterate(limits.minimapPreviewChars, threadId, cursor(threadId, before))) {
      if (row.role === 'assistant') {
        assistant ||= row.text
        continue
      }
      const draft = decodeDraft(row.text)
      const user = (plainDraftText(draft) || draft.replyTo?.text || '').slice(0, limits.minimapPreviewChars).toWellFormed()
      const item = { id: row.id, user, assistant }
      bytes -= size(item) + 1
      if (bytes < 0 || items.length === limits.historyRows) return { items: items.reverse(), more: true }
      items.push(item)
      assistant = ''
    }
    return { items: items.reverse(), more: false }
  }

  function history(threadId, before, bytes) {
    const seq = cursor(threadId, before)
    const messages = [], completedTurns = {}
    let historyTruncated = false
    for (const { turnStart, turnEnd, fromProvider, fromModel, toProvider, toModel, ...item } of recent.iterate(threadId, seq, limits.historyRows + 1)) {
      if (item.memoryCitations) {
        try { item.memoryCitations = JSON.parse(item.memoryCitations) }
        catch { delete item.memoryCitations }
      } else delete item.memoryCitations
      if (fromProvider) item.forkHandoff = {
        from: { provider: fromProvider, model: fromModel }, to: { provider: toProvider, model: toModel },
      }
      if (item.agentHistory) { item.agentHistory = true; item.role = 'agent' }
      else delete item.agentHistory
      if (!item.agentInstanceId) { delete item.agentInstanceId; delete item.agentModel }
      for (const key of ['kind', 'summary', 'startedAt', 'exitCode', 'durationMs', 'viewedImagePath', 'appId', 'agentRevision', 'steeredAt', 'phase']) if (item[key] === null) delete item[key]
      const timing = turnEnd && !completedTurns[item.turnId] ? { startedAt: turnStart, completedAt: turnEnd } : null
      const length = size(item) + 1 + (timing ? size({ [item.turnId]: timing }) : 0)
      if (length > bytes || messages.length >= limits.historyRows) { historyTruncated = true; break }
      if (timing) completedTurns[item.turnId] = timing
      messages.push(item)
      bytes -= length
    }
    const ordered = messages.reverse()
    const hideCitationTag = !!memoriesEnabled()
    for (let index = 0; index < ordered.length;) {
      const activeTurn = ['starting', 'running', 'waiting', 'cancelling'].includes(ordered[index].turnStatus)
      if (!hideCitationTag || !activeTurn || ordered[index].role !== 'assistant') {
        delete ordered[index].turnStatus
        index++
        continue
      }
      let end = index + 1
      while (end < ordered.length && ordered[end].role === 'assistant' && ordered[end].turnId === ordered[index].turnId) end++
      const group = ordered.slice(index, end)
      const body = group.map(item => item.text || '').join('')
      const parsed = parseMemoryCitations(body, DESKTOP.files.workMemoryFiles, limits.memories, { streaming: true })
      if (parsed.text !== body) {
        let offset = 0
        for (const item of group) {
          const length = (item.text || '').length
          item.text = parsed.text.slice(offset, offset + length)
          offset += length
        }
      }
      for (const item of group) delete item.turnStatus
      index = end
    }
    return { messages: ordered, historyTruncated, completedTurns }
  }

  const providerHistory = db.prepare(`SELECT coalesce(instanceId,provider) provider FROM visibleTurn WHERE viewId=?
    GROUP BY coalesce(instanceId,provider) ORDER BY min(ordinal)`)
  let sidebar = new Map()
  const deviceName = localDeviceName(() => { if (sidebar.size) push() })
  function snapshot() {
    const meta = db.prepare('SELECT * FROM settings').get()
    const health = settings?.health() ?? Object.fromEntries(Object.keys(providers).map(name => [name, runner.inspect(name)]))
    const projects = db.prepare('SELECT * FROM project ORDER BY rowid').all().map(row => ({
      id: row.id, name: row.scratch ? '无项目' : row.name, path: row.path, unavailable: !available(row),
      ...(row.scratch && { scratch: true }), ...(row.pinned && { pinned: true }),
    }))
    const followUps = db.prepare('SELECT id,text,state,savedDraft FROM followUp WHERE threadId=? ORDER BY seq')
    const questions = db.prepare('SELECT body FROM pending WHERE turnId=? ORDER BY rowid')
    const projectThread = workspaces.projectThreads(projects)
    const nextSidebar = new Map()
    const threads = db.prepare(`SELECT t.id,t.projectId,coalesce(t.instanceId,t.provider) provider,t.draft,t.title,t.updatedAt,t.settledAt,t.model,t.effort,t.turnId,t.unread,t.memoryMode,t.agyPermission,
      CASE WHEN turn.status IN ('completed','background') THEN coalesce(turn.instanceId,turn.provider)
        WHEN turn.id IS NOT NULL THEN
          (SELECT coalesce(instanceId,provider) FROM visibleTurn WHERE viewId=t.id AND status IN ('completed','background') ORDER BY ordinal DESC LIMIT 1)
      END lastProvider,
      coalesce(turn.status,'idle') status,coalesce(turn.error,'') error,turn.startedAt turnStart,turn.retrySuggested,
      f.sourceThreadId,f.turnId AS forkPoint,u.used,u.size FROM thread t LEFT JOIN turn ON t.turnId=turn.id
      LEFT JOIN threadFork f ON f.threadId=t.id
      LEFT JOIN contextUsage u ON u.threadId=t.id AND u.provider=coalesce(t.instanceId,t.provider) AND u.model=t.model
      ORDER BY t.updatedAt DESC,t.rowid DESC`).all().map(({ turnStart, used, size, sourceThreadId, forkPoint, unread, ...row }) => {
      if (unread) row.unread = true
      if (sourceThreadId) row.forkedFrom = { threadId: sourceThreadId, turnId: forkPoint }
      const approvals = row.turnId ? questions.all(row.turnId).map(r => JSON.parse(r.body)) : []
      const cached = sidebar.get(row.turnId)
      const startedAt = ['starting', 'running', 'waiting', 'cancelling'].includes(row.status) ? turnStart : null
      const usedProviders = cached?.usedProviders ?? (row.turnId
        ? providerHistory.all(row.id).map(r => r.provider).filter(id => Object.hasOwn(health, id)) : [])
      if (row.turnId) nextSidebar.set(row.turnId, { usedProviders })
      const checkout = projectThread(row)
      if (detailsEnabled && !detailsEnabled() && checkout.canDeleteWorktree) checkout.canDeleteWorktree = false
      return { ...row, ...turns.background(row.id), ...(used != null && { contextUsage: { used, size } }), ...checkout, approvals, followUps: followUps.all(row.id),
        ...((row.status === 'failed' || row.retrySuggested) && turns.canRetry(row) && { canRetry: true }),
        canSteer: turns.canSteer(row), startedAt, usedProviders, isDraft: row.turnId === null,
        title: row.title || titleOf(row.draft) || '新会话' }
    })
    sidebar = nextSidebar
    const state = { ...meta, ...readResolvedLocale(localeFile), projects, threads, deviceName: deviceName(), providers: health,
      supportsWorktrees: !detailsEnabled || !!detailsEnabled(), supportsSettlement: true, noticeEnabled: runner.notices() }
    state.tasksEnabled = !!tasksEnabled()
    state.taskRevision = taskRevision
    state.memoryStatus = memories.status()
    if (panel) Object.assign(state, { details: true, panelRevision })
    const issueIndex = issues.index()
    if (issueIndex) state.issues = issueIndex
    if (settings) {
      state.providerSettings = true
      if (runner.usage) state.usage = true
      if (generators) state.textGeneration = { cleanup: generators.voice() }
    }
    // Page older rows instead of truncating diffs, losing a draft or overflowing the pipe.
    let bytes = Math.min(limits.maxTimelineBytes, limits.maxResponseBytes - size(state) - limits.maxRequestBytes)
    for (const thread of threads) {
      const page = history(thread.id, 'latest', bytes)
      Object.assign(thread, page)
      bytes -= size(page)
    }
    return state
  }

  function readDraft(id, projectId) {
    const row = db.prepare('SELECT projectId,coalesce(instanceId,provider) provider,model,effort,turnId FROM thread WHERE id=?').get(id)
    if (row && (row.projectId !== projectId || row.turnId !== null ||
        db.prepare('SELECT 1 FROM turn WHERE threadId=? LIMIT 1').get(id))) {
      reject('此草稿已发送或不属于所选项目。')
    }
    return row
  }

  function checkDestination(projectId) {
    const project = db.prepare('SELECT * FROM project WHERE id=?').get(projectId)
    if (!project || !available(project)) reject('项目目录不可用，请重新选择。')
  }

  // Keep text edits available offline. A new model never implicitly inherits
  // the previous model's effort. agy encodes the level in its invocation ID.
  function selectedModel(row, provider, request) {
    const previous = row?.provider === provider ? row : null
    const model = request.model ?? previous?.model ?? ''
    const sameModel = model === previous?.model
    const effort = request.effort ?? (sameModel ? previous.effort : '')
    if (effort && (driverOf(provider) !== 'codex' || !model)) reject('请先选择支持思考强度的 Codex 模型。')
    return { model, effort }
  }

  function mutate(request) {
    const { type, projectId, threadId, provider, draft } = request
    switch (type) {
      case 'agentRoles': return { data: agentRoles(request.input) }
      case 'issues': return issues.handle(request)
      case 'tasks': return { data: taskService.handle(request.input) }
      case 'setThreadMemoryMode': {
        if (!memoriesEnabled()) reject('记忆插件未启用。')
        return memories.setThreadMode(threadId, request.mode)
      }
      case 'pinProject': {
        if (!db.prepare('UPDATE project SET pinned=? WHERE id=?').run(Number(request.pinned), projectId).changes) reject('项目已移除。')
        return { projectId }
      }
      case 'openScratch': {
        const current = db.prepare('SELECT * FROM project WHERE scratch=1').get()
        if (current) {
          if (!available(current) || current.path !== scratch.root) reject('无项目会话目录已变化。')
          return { projectId: current.id }
        }
        const { name, path, device, inode } = scratch.open()
        const id = randomUUID()
        db.prepare('INSERT INTO project (id,name,path,device,inode,scratch) VALUES (?,?,?,?,?,1)').run(id,name,path,device,inode)
        return { projectId: id }
      }
      case 'openProject': {
        let binding
        try { binding = bindProject(request.path, policy) }
        catch { reject('无法使用这个文件夹。请选择与陪伴和工作数据分开的项目目录。') }
        const { name, path, device, inode } = binding
        workspaces.manager.assertOutsideRemoval(path)
        const same = db.prepare('SELECT * FROM project WHERE path = ? OR (device = ? AND inode = ?)').get(path, device, inode)
        if (same?.scratch || path === scratch.root) reject('请选择「无项目」来创建独立会话。')
        if (same) {
          // Explicitly choosing a replacement checkout rebinds the existing project.
          if (!available(same)) {
            const threads = db.prepare('SELECT id FROM thread WHERE projectId=?').all(same.id)
            workspaces.assertReady(same.id)
            turns.assertIdle(threads.map(t => t.id))
            db.prepare('UPDATE project SET name=?,path=?,device=?,inode=? WHERE id=?').run(name,path,device,inode,same.id)
            db.prepare('DELETE FROM providerSession WHERE threadId IN (SELECT id FROM thread WHERE projectId=?)').run(same.id)
            db.prepare('DELETE FROM nativeTurn WHERE turnId IN (SELECT t.id FROM turn t JOIN thread h ON t.threadId=h.id WHERE h.projectId=?)').run(same.id)
            db.prepare('DELETE FROM contextUsage WHERE threadId IN (SELECT id FROM thread WHERE projectId=?)').run(same.id)
            return { projectId: same.id, afterCommit() {
              for (const thread of threads) runner.release?.(thread.id)
            } }
          }
          return { projectId: same.id }
        }
        const id = randomUUID()
        db.prepare('INSERT INTO project (id, name, path, device, inode) VALUES (?, ?, ?, ?, ?)').run(id, name, path, device, inode)
        return { projectId: id }
      }
      case 'moveSessionDraft': {
        const { targetProjectId } = request
        if (projectId === targetProjectId || !readDraft(threadId, projectId)) reject('请选择不同的目标项目。')
        checkDestination(targetProjectId)
        workspaces.assertReady(projectId, threadId)
        db.prepare('DELETE FROM checkout WHERE threadId=?').run(threadId)
        db.prepare('UPDATE thread SET projectId=?, updatedAt=? WHERE id=?').run(targetProjectId, now(), threadId)
        return { threadId, projectId: targetProjectId }
      }
      case 'forkThread': return forkThread(db, workspaces, request)
      case 'correctMessage': return correctMessage(db, workspaces, request)
      case 'renameThread': {
        const title = request.title.trim()
        if (!title) reject('会话标题不能为空。')
        if (Array.from(title).length > limits.maxTitleChars) reject('会话标题最多 ' + limits.maxTitleChars + ' 个字符。')
        // Renaming is metadata-only, including while a CLI turn is running.
        if (!db.prepare('UPDATE thread SET title=? WHERE id=? AND turnId IS NOT NULL').run(title, threadId).changes) {
          reject('会话已不存在或尚未发送。')
        }
        return { threadId }
      }
      case 'createThread':
      case 'saveSessionDraft': {
        // The window allocates a local draft UUID. Saving it never schedules work.
        // A first accepted turn permanently closes this provider-selection path.
        const id = threadId ?? randomUUID()
        const row = readDraft(id, projectId)
        if (!row || row.provider !== provider) checkDestination(projectId)
        const { model, effort } = selectedModel(row, provider, request)
        if (row) {
          db.prepare('UPDATE thread SET provider=?, instanceId=?, model=?, effort=?, draft=?, updatedAt=?, agyPermission=coalesce(?,agyPermission) WHERE id=?')
            .run(driverOf(provider), provider.includes('.') ? provider : null, model, effort, draft, now(), request.agyPermission ?? null, id)
          return { threadId: id }
        }
        db.prepare('INSERT INTO thread (id, projectId, provider, instanceId, model, effort, draft, updatedAt, agyPermission) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, projectId, driverOf(provider), provider.includes('.') ? provider : null, model, effort, draft ?? '', now(), request.agyPermission ?? 'full')
        return { threadId: id }
      }
      case 'saveDraft': {
        const row = db.prepare('SELECT projectId,coalesce(instanceId,provider) provider,model,effort,turnId FROM thread WHERE id=?').get(threadId)
        if (!row) reject('此线程已不存在。')
        const target = provider ?? row.provider
        if (target !== row.provider && (!row.turnId || request.model === undefined)) reject('请明确选择下一轮使用的模型。')
        const { model, effort } = selectedModel(row, target, request)
        if (target !== row.provider || model !== row.model) db.prepare('DELETE FROM contextUsage WHERE threadId=?').run(threadId)
        db.prepare('UPDATE thread SET provider=?,instanceId=?,model=?,effort=?,draft=?,updatedAt=?,agyPermission=coalesce(?,agyPermission) WHERE id=?')
          .run(driverOf(target), target.includes('.') ? target : null, model, effort, draft, now(), request.agyPermission ?? null, threadId)
        return { threadId }
      }
      case 'markRead': {
        // A delayed acknowledgement must not clear a later turn or reorder the inbox.
        db.prepare('UPDATE thread SET unread=0 WHERE id=? AND turnId=? AND unread=1').run(threadId, request.turnId)
        return { threadId }
      }
      case 'setSettled': {
        const row = db.prepare('SELECT turnId,settledAt FROM thread WHERE id=?').get(threadId)
        if (!row?.turnId) reject('请先发送新会话的首条消息。')
        turns.assertIdle([threadId])
        if (request.settled !== (row.settledAt !== null)) {
          const time = now()
          db.prepare('UPDATE thread SET settledAt=?,updatedAt=?,unread=0 WHERE id=?')
            .run(request.settled ? time : null, time, threadId)
          if (request.settled) return { threadId, afterCommit: () => {
            runner.release?.(threadId)
            panel?.settled(threadId)
          } }
        }
        return { threadId }
      }
      case 'deleteThread':
      case 'removeProject': {
        if (type === 'removeProject' && db.prepare('SELECT 1 FROM project WHERE id=? AND scratch=1').get(projectId)) reject('请单独管理无项目会话。')
        workspaces.assertReady(projectId ?? db.prepare('SELECT projectId FROM thread WHERE id=?').get(threadId)?.projectId, threadId)
        const ids = type === 'deleteThread' ? [threadId] :
          db.prepare('SELECT id FROM thread WHERE projectId=?').all(projectId).map(row => row.id)
        turns.assertIdle(ids)
        const result = type === 'deleteThread' ? db.prepare('DELETE FROM thread WHERE id=?').run(threadId)
          : db.prepare('DELETE FROM project WHERE id=?').run(projectId)
        if (!result.changes) reject('此记录已不存在。')
        return { afterCommit: () => {
          for (const id of ids) runner.release?.(id)
          panel?.removed(ids)
          memories.pruneSources(ids)
        } }
      }
      case 'setFollowUpMode':
        db.prepare('UPDATE settings SET followUpMode=?').run(request.mode)
        return {}
      case 'manageFollowUp':
      case 'followUp': return turns.followUp(request)
      case 'startTurn': return turns.start(request)
      case 'retryTurn': return turns.retry(request)
      case 'stopBackground':
        if (runner.background && !runner.background()) reject('后台任务插件未启用。')
        return turns.control(request)
      case 'answer':
      case 'answerQuestions':
      case 'cancel':
        return turns.control(request)
      case 'setNotice':
        if (!runner.notices() || !['off', 'attention', 'all'].includes(request.level)) reject('当前无法启用工作提醒。')
        db.prepare('UPDATE settings SET noticeLevel=?').run(request.level)
        return {}
      case 'setLocale':
        writeLocalePreference(localeFile, request.locale)
        return {}
      default: reject('未识别的工作请求。')
    }
  }

  const readAgent = agentReader(db, runner, () => !closing && !broken)
  function handle(request) {
    const requestId = request?.requestId
    if (!identifier(requestId)) return { requestId: '', ok: false, error: '工作请求标识无效。' }
    try {
      if (closing || broken) reject('请重新连接工作台，核实运行状态。')
      if (request.type === 'quickDecision') {
        if (!quick) return { requestId, ok: false, error: '当前工作台不支持快速决策。' }
        return quick.handle(request)
      }
      if (request.type === 'tasks') {
        validate(request)
        const result = taskService.handle(request.input)
        const taskFailure = error => {
          const codes = new Set(['INVALID_REPOSITORY_URL','INVALID_ADAPTER','INVALID_ASSIGNEE','AUTH_REQUIRED','GH_NOT_INSTALLED','INSTALL_UNAVAILABLE','TERMINAL_UNAVAILABLE','NOT_FOUND','TIMEOUT','REMOTE_ERROR'])
          if (codes.has(error?.code)) return { requestId, ok:false, code:error.code, error:error.message }
          return { requestId,ok:false,error:error instanceof WorkError ? error.message : '任务操作失败，请检查连接和项目状态。' }
        }
        const finish = data => {
          if (size(data) > limits.maxResponseBytes - limits.maxRequestBytes) reject('任务结果过大，请缩小范围后重试。')
          return { requestId, ok:true, data }
        }
        return result instanceof Promise ? result.then(finish).catch(taskFailure) : finish(result)
      }
      validate(request)
      if (request.draft) {
        const { replyTo: reply, citations } = decodeDraft(request.draft)
        if (citations) {
          const source = db.prepare("SELECT 1 FROM visibleMessage WHERE viewId=? AND id=? AND role='assistant'")
          for (const { citation: c } of citations) {
            if (c.threadId !== request.threadId || !source.get(request.threadId, c.messageId)) reject('引用的文字不在当前会话中。')
            if (c.text.length > limits.composer.citationTextChars || c.comment?.length > limits.composer.citationCommentChars ||
              c.prefix.length > limits.composer.citationContextChars || c.suffix.length > limits.composer.citationContextChars) reject('引用或批注过长。')
          }
        }
        if (reply && (reply.text.length > limits.composer.replyPreviewChars || reply.agents.length > limits.composer.replyAgents ||
            !db.prepare(`SELECT 1 FROM visibleMessage m JOIN turn t ON t.id=m.turnId WHERE m.viewId=? AND m.id=?
              AND m.role='assistant' AND m.status!='continuation' AND t.status IN ('completed','failed','cancelled','background')`)
              .get(request.threadId, reply.messageId))) reject('引用的回答不在当前会话中或尚未完成。')
      }
      if (request.provider && !(settings?.has(request.provider) ?? Object.hasOwn(providers, request.provider))) reject('提供方不存在。')
      if (request.type === 'issues' && ['read', 'preview', 'visuals'].includes(request.input.action)) {
        return { requestId, ok: true, ...issues.handle(request) }
      }
      if (request.type === 'storage') {
        if (!storage) reject('存储空间统计暂不可用。')
        const action = request.input?.action
        if (!['status', 'scan', 'cancel', 'clearCache'].includes(action)) reject('存储空间请求无效。')
        if (action === 'status') return { requestId, ok: true, data: storage.status() }
        if (action === 'cancel') return { requestId, ok: true, data: storage.cancel() }
        if (action === 'scan') {
          if (request.input.force !== undefined && typeof request.input.force !== 'boolean') reject('存储空间请求无效。')
          return storage.scan({ force: request.input.force === true })
            .then(report => ({ requestId, ok: true, data: { scanning: false, report } }))
            .catch(error => error?.cancelled
              ? { requestId, ok: true, data: { cancelled: true, ...storage.status() } }
              : { requestId, ok: false, error: error?.message || '计算磁盘占用失败。' })
        }
        return storage.clearCache()
          .then(result => ({ requestId, ok: true, data: result }))
          .catch(error => ({ requestId, ok: false, error: error?.message || '清理缓存失败。' }))
      }
      if (request.type === 'memories') {
        if (request.input.action !== 'status' && !memoriesEnabled()) reject('记忆插件未启用。')
        if (request.input.action === 'reset' && request.nativeConfirmedReset !== true) reject('重置记忆需要原生确认。')
        const data = memories.handle(request.input)
        const finish = value => ({ requestId, ok: true, data: value,
          ...(!['status', 'readFile'].includes(request.input.action) && { state: snapshot() }) })
        return data instanceof Promise ? data.then(finish, error => ({ requestId, ok: false,
          error: error instanceof WorkError ? error.message : '无法访问本机工作记录。' })) : finish(data)
      }
      if (request.type === 'providerSettings') {
        if (!settings) reject('提供方设置不可用。')
        if (request.input.action === 'usage') {
          if (!runner.usage) reject('用量插件未启用。')
          if (request.input.mode === 'preferences') {
            const { value } = request.input
            if (value != null) {
              const { metric, days, hidden, prices } = value
              if (!['cost','tokens','limits'].includes(metric) || !limits.usage.periods.includes(days) ||
                  !Array.isArray(hidden) || !hidden.every(providerId) || !validPrices(prices, limits.maxModelNameChars)) reject('用量设置无效。')
              db.prepare('INSERT OR REPLACE INTO usagePreferences VALUES(1,?)').run(JSON.stringify({ metric, days, hidden, prices }))
            }
            return { requestId, ok: true, data: JSON.parse(db.prepare('SELECT value FROM usagePreferences WHERE id=1').get()?.value || 'null') }
          }
          const enabled = () => settings.handle({ action: 'read' }).filter(c => c.enabled || Object.values(c.overrides).includes(true))
          const rows = enabled()
          return runner.usage(request.input, rows).then(data => {
            const active = enabled()
            if (rows.some(c => c.plugin && c.usageAccess && !active.some(v => v.id === c.id && v.plugin && v.usageAccess && v.generation === c.generation))) reject('提供方设置已变更，请刷新。')
            if (size(data) > limits.maxResponseBytes - limits.maxRequestBytes) reject('用量明细过多，请选择较短的时间范围。')
            return { requestId, ok: true, data }
          }).catch(error => ({ requestId, ok: false, error: error instanceof WorkError ? error.message : '读取用量失败，请刷新后重试。' }))
        }
        if (request.input.action === 'textGenerators' && generators) {
          return generators.handle(request.input).then(data => ({ requestId, ok: true, data }))
            .catch(error => ({ requestId, ok: false, error: error instanceof WorkError ? error.message : '生成器连接失败，请检查网络和配置。' }))
        }
        const data = settings.handle(request.input)
        const update = request.input.action !== 'read'
        if (update) push()
        // A large collection of settings travels separately from the scheduled
        // snapshot so a successful save cannot overflow the native pipe.
        const response = { requestId, ok: true, data }
        if (update && size(response) < limits.maxRequestBytes) response.state = snapshot()
        return response
      }
      if (request.type === 'threadDetails') {
        if (!panel) reject('会话详情插件未启用。')
        return panel.handle(request).then(data => {
          if (size(data) > limits.maxResponseBytes - limits.maxRequestBytes) reject('内容过大，请缩小范围后重试。')
          return { requestId, ok: true, data }
        }).catch(error => ({ requestId, ok: false, error: error instanceof WorkError ? error.message : '项目操作失败，请检查目录、工具和登录状态。' }))
      }
      if (request.type === 'listWorktrees' || request.type === 'cleanWorktrees') {
        if (detailsEnabled && !detailsEnabled()) reject('会话详情与项目操作插件未启用。')
        const listing = request.type === 'listWorktrees'
        const operation = listing ? workspaces.manager.list() : workspaces.manager.clean(request.worktreeIds)
        return operation.then(result => ({ requestId, ok: true, ...result, ...(!listing && { state: snapshot() }) }))
          .catch(error => ({ requestId, ok: false, error: error instanceof WorkError ? error.message : '工作树操作失败，请刷新后重试。' }))
      }
      if (request.type === 'loadRefs') {
        if (detailsEnabled && !detailsEnabled()) reject('会话详情与项目操作插件未启用。')
        return workspaces.refs(request.projectId).then(({ git }) => ({ requestId, ok: true, git }))
          .catch(error => ({ requestId, ok: false, error: error instanceof WorkError ? error.message : '无法读取 Git 分支。' }))
      }
      if (request.type === 'setWorkspace' || request.type === 'switchBranch' || request.deleteWorktree === true) {
        if (detailsEnabled && !detailsEnabled()) reject('会话详情与项目操作插件未启用。')
        turns.assertIdle([request.threadId])
        runner.release?.(request.threadId)
        const removingThread = request.type === 'deleteThread'
        return workspaces.update(request)
          .then(result => {
            if (removingThread) {
              panel?.removed([request.threadId])
              memories.pruneSources([request.threadId])
            }
            return { requestId, ok: true, ...result, state: snapshot() }
          })
          .catch(error => {
            return { requestId, ok: false, error: error instanceof WorkError ? error.message : '无法更新工作区，请核对 Git 状态。' }
          })
      }
      if (request.type === 'agentThread') return readAgent(request).catch(() => ({ requestId, ok: false }))
      if (request.type === 'callMonitor') {
        const steps = db.prepare(`SELECT m.turnId,m.title,m.status,s.kind,s.durationMs,
          CASE WHEN s.kind IN ('tool','mcp','read','command') THEN s.summary END AS summary
          FROM stepInfo s JOIN message m ON m.id=s.messageId
          WHERE m.status IN ('completed','failed','cancelled','unknown')`)
        const drafts = db.prepare(`SELECT turnId,text FROM message WHERE role='user' AND instr(text,?)>0`)
        const data = monitorCalls(steps.iterate(), drafts.iterate('"skill"'))
        if (size(data) > limits.maxResponseBytes - limits.maxRequestBytes) reject('监控记录过多。')
        return { requestId, ok: true, data }
      }
      if (request.type === 'stepOutput') {
        const active = turns.background(request.threadId).background?.some(item => item.id === request.messageId)
        const row = db.prepare(`SELECT m.text FROM visibleMessage m JOIN turn t ON t.id=m.turnId
          LEFT JOIN stepInfo s ON s.messageId=m.id WHERE m.viewId=? AND m.id=? AND m.role='step'
          AND (m.status!='running' OR ?) AND NOT coalesce((${legacyAgent}),0)`).get(request.threadId, request.messageId, active ? 1 : 0)
        if (!row) reject('未找到对应的步骤记录。')
        return { requestId, ok: true, text: row.text }
      }
      if (request.type === 'historyIndex') {
        return { requestId, ok: true, ...historyIndex(request.threadId, request.before) }
      }
      if (request.type === 'history') {
        return { requestId, ok: true, threadId: request.threadId, ...history(request.threadId, request.before, limits.historyBytes) }
      }
      if (request.type === 'snapshot' || request.type === 'refreshModels' || request.type === 'loadModels') {
        if (request.type !== 'loadModels') runner.retryHealth?.()
        if (request.type !== 'snapshot') runner.refreshModels?.(() => push(), request.type === 'loadModels')
        return { requestId, ok: true, state: snapshot() }
      }
      let after
      const result = transaction(() => {
        const { afterCommit, ...ids } = mutate(request)
        after = afterCommit
        const state = snapshot()
        // Reserve space for future live requests. A large saved draft cannot break an approval.
        if (['saveDraft', 'saveSessionDraft', 'createThread', 'forkThread', 'correctMessage', 'renameThread', 'openProject', 'openScratch', 'followUp', 'manageFollowUp', 'issues'].includes(request.type)) {
          const base = state.threads.map(({ messages, approvals, ...thread }) => thread)
          if (size([base, state.projects, state.issues]) > limits.maxResponseBytes - limits.maxApprovalBytes - limits.maxRequestBytes) {
            reject('工作记录空间不足，请清理不需要的草稿。')
          }
        }
        return { requestId, ok: true, ...ids, state }
      })
      after?.()
      return result
    } catch (error) {
      return { requestId, ok: false, error: error instanceof WorkError ? error.message : '无法访问本机工作记录。' }
    }
  }
  return {
    handle,
    taskContextForTurn: taskService.turnContext,
    handleTaskAgent: taskService.handleAgent,
    subscribe(callback) { publish = callback },
    async close() {
      if (closing) return
      closing = true
      clearTimeout(timer)
      // Cancel discovery and ongoing turns together within the native quit timeout.
      const stopping = turns.shutdown()
      taskService.shutdown()
      const closingMemories = memories.close()
      generators?.close()
      const closingPanel = panel?.close()
      try { await runner.close?.() }
      finally {
        await Promise.allSettled([stopping, closingMemories, closingPanel, workspaces.close(), storage?.close()])
        database.close()
      }
    },
  }
}
