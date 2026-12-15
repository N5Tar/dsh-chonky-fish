/** Work-only SQLite projections. Provider objects and native references never enter a snapshot. */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { bindProject, validateProject } from './project.js'
import { decodeDraft } from './algorithms/composer.js'
import { checkouts } from './checkouts.js'
import { now, openDatabase, reject, WorkError } from './database.js'
import { assertModel, timeline, titleOf } from './timeline.js'
import { agentReader, legacyAgent } from './agent-threads.js'
import { textGeneration } from './text-generation.js'
import { validPrices } from './usage/service.js'
import { providerSettings } from './provider-settings.js'
import { driverOf, providerId } from './algorithms/provider-settings.js'
import { providers } from './manifest.js'
import { isEffort, isModelId } from './models.js'

const limits = DESKTOP.work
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

const commands = new Map([
  ['snapshot', []], ['loadModels', []], ['refreshModels', []], ['history', ['threadId', 'before']],
  ['historyIndex', ['threadId', 'before']],
  ['stepOutput', ['threadId', 'messageId']], ['agentThread', ['threadId', 'messageId']],
  ['openProject', ['path']], ['removeProject', ['projectId']],
  ['loadRefs', ['projectId']],
  ['providerSettings', ['input']],
  ['threadDetails', ['threadId', 'projectId', 'workspaceId', 'input']],
  ['listWorktrees', []], ['cleanWorktrees', ['worktreeIds']],
  ['setWorkspace', ['threadId','projectId','envMode','branch','isRemote','startFromOrigin','previousThreadId']],
  ['switchBranch', ['threadId','projectId','branch','isRemote','create']],
  ['createThread', ['projectId', 'provider']], ['deleteThread', ['threadId']], ['setSettled', ['threadId', 'settled']],
  ['saveSessionDraft', ['threadId', 'projectId', 'provider', 'draft']],
  ['moveSessionDraft', ['threadId', 'projectId', 'targetProjectId']],
  ['saveDraft', ['threadId', 'draft']], ['startTurn', ['threadId', 'inputId', 'draft']],
  ['setFollowUpMode', ['mode']], ['followUp', ['threadId', 'turnId', 'inputId', 'draft', 'mode']],
  ['manageFollowUp', ['threadId', 'turnId', 'inputId', 'action']],
  ['stopBackground', ['threadId', 'turnId']], ['cancel', ['threadId', 'turnId']], ['answer', ['threadId', 'turnId', 'approvalId', 'optionId']],
  ['resolveUnknown', ['threadId', 'turnId']], ['setNotice', ['level']],
])
const identifier = value => typeof value === 'string' && value.length <= limits.maxRequestIdChars && /^[A-Za-z0-9_.:-]+$/.test(value)
const size = value => Buffer.byteLength(JSON.stringify(value))
const disabled = {
  inspect: () => ({ available: false, reason: '未启用执行器。', model: '' }),
  notices: () => false,
}

function validField(key, value) {
  if (key === 'input') return value && typeof value === 'object' && !Array.isArray(value) && identifier(value.action) && size(value) < limits.maxRequestBytes / 2
  if (key === 'workspaceId' && !value) return value === ''
  if (key === 'worktreeIds') return Array.isArray(value) && value.length > 0 && value.length <= limits.maxEntries &&
    new Set(value).size === value.length && value.every(identifier)
  if (['startFromOrigin', 'isRemote', 'create', 'deleteWorktree', 'settled'].includes(key)) return typeof value === 'boolean'
  if (typeof value !== 'string') return false
  if (key === 'mode') return value === 'queue' || value === 'steer'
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
  if (request.type === 'startTurn') {
    keys = keys.concat(['expectedProvider', 'expectedProjectId', 'expectedModel', 'expectedEffort', 'expectedWorkspaceId']
      .filter(key => Object.hasOwn(request, key)))
  } else if (request.type === 'deleteThread' && request.deleteWorktree === true) {
    keys = keys.concat(['deleteWorktree','expectedWorkspaceId'])
  } else if (['saveSessionDraft', 'saveDraft'].includes(request.type)) {
    keys = keys.concat(['model', 'effort'].filter(key => Object.hasOwn(request, key)))
    if (request.type === 'saveDraft' && Object.hasOwn(request, 'provider')) keys.push('provider')
  }
  if (!keys || Object.keys(request).length !== keys.length + 2 ||
      !keys.every(key => Object.hasOwn(request, key) && validField(key, request[key]))) reject('工作请求格式不正确。')
  if ('provider' in request && !providerId(request.provider)) reject('请选择已登记的智能体提供方。')
  if (['saveSessionDraft', 'moveSessionDraft'].includes(request.type) &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(request.threadId)) {
    reject('草稿标识无效。')
  }
  if ('draft' in request && (request.draft.length > limits.maxDraftChars || request.draft.includes('\0') || !request.draft.isWellFormed())) {
    reject('草稿过长或包含无效字符。')
  }
}

export function openWorkspace({ directory, protectedRoots, runner = disabled, details, detailsEnabled }) {
  const database = openDatabase(directory)
  const { db, transaction } = database
  const policy = { protectedRoots: [...protectedRoots, directory] }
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
  const settings = runner.configure && providerSettings({ ...database, directory }, runner)
  const inspect = (id, projectId) => settings ? settings.inspect(id, projectId) : runner.inspect(id)
  const generators = settings && textGeneration({ ...database, directory, runner, inspect, push })
  const workspaces = checkouts({ ...database, directory, policy, available, push, runner, generators })
  workspaces.generators = generators
  const panel = details?.({ db, workspaces, enabled: detailsEnabled, runner })
  workspaces.details = panel
  const turns = timeline({ ...database, available, runner, inspect, push, notice, workspaces })
  runner.onHealthChange?.(() => push())
  // Stream live output. Once settled, fetch longer logs only on expansion.
  const recent = db.prepare(`SELECT m.id,m.turnId,m.role,m.title,m.status,m.steeredAt,m.phase,t.provider,
    t.startedAt AS turnStart,CASE WHEN t.status='completed' THEN t.updatedAt END AS turnEnd,
    ${legacyAgent} AS agentHistory, a.revision agentRevision,
    CASE WHEN s.kind='agent' THEN '' WHEN m.role='step' AND s.kind!='compaction' AND m.status!='running' AND length(m.text)>${limits.inlineStepChars}
      THEN NULL ELSE m.text END AS text, s.kind,s.summary,s.startedAt,s.exitCode,s.durationMs,s.viewedImagePath
    FROM message m JOIN turn t ON t.id=m.turnId LEFT JOIN stepInfo s ON s.messageId=m.id
    LEFT JOIN agentThread a ON a.messageId=m.id
    WHERE m.threadId=? AND m.seq<? ORDER BY m.seq DESC LIMIT ?`)
  function cursor(threadId, before) {
    const seq = before === 'latest' ? Number.MAX_SAFE_INTEGER :
      db.prepare('SELECT seq FROM message WHERE threadId=? AND id=?').get(threadId, before)?.seq
    if (!seq) reject('无法定位原消息。')
    return seq
  }

  // Index only the selected thread, independently of the 80-row transcript
  // pages. Never send step output or the composer's attachment metadata.
  const prompts = db.prepare(`SELECT id,role,CASE WHEN role='user' THEN text ELSE substr(text,1,?) END AS text
    FROM message WHERE threadId=? AND seq<? AND role IN ('user','assistant') ORDER BY seq DESC`)
  function historyIndex(threadId, before) {
    const items = []
    let assistant = '', bytes = limits.historyBytes
    for (const row of prompts.iterate(limits.minimapPreviewChars, threadId, cursor(threadId, before))) {
      if (row.role === 'assistant') {
        assistant ||= row.text
        continue
      }
      const user = decodeDraft(row.text).text.slice(0, limits.minimapPreviewChars).toWellFormed()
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
    for (const { turnStart, turnEnd, ...item } of recent.iterate(threadId, seq, limits.historyRows + 1)) {
      if (item.agentHistory) { item.agentHistory = true; item.role = 'agent' }
      else delete item.agentHistory
      for (const key of ['kind', 'summary', 'startedAt', 'exitCode', 'durationMs', 'viewedImagePath', 'agentRevision', 'steeredAt', 'phase']) if (item[key] === null) delete item[key]
      const timing = turnEnd && !completedTurns[item.turnId] ? { startedAt: turnStart, completedAt: turnEnd } : null
      const length = size(item) + 1 + (timing ? size({ [item.turnId]: timing }) : 0)
      if (length > bytes || messages.length >= limits.historyRows) { historyTruncated = true; break }
      if (timing) completedTurns[item.turnId] = timing
      messages.push(item)
      bytes -= length
    }
    return { messages: messages.reverse(), historyTruncated, completedTurns }
  }

  const providerHistory = db.prepare(`SELECT coalesce(instanceId,provider) provider FROM turn WHERE threadId=?
    GROUP BY coalesce(instanceId,provider) ORDER BY min(rowid)`)
  let sidebar = new Map()
  const deviceName = localDeviceName(() => { if (sidebar.size) push() })
  function snapshot() {
    const meta = db.prepare('SELECT * FROM settings').get()
    const health = settings?.health() ?? Object.fromEntries(Object.keys(providers).map(name => [name, runner.inspect(name)]))
    const projects = db.prepare('SELECT * FROM project ORDER BY rowid').all().map(row => ({
      id: row.id, name: row.name, path: row.path, unavailable: !available(row),
    }))
    const followUps = db.prepare('SELECT id,text,state,savedDraft FROM followUp WHERE threadId=? ORDER BY seq')
    const questions = db.prepare('SELECT body FROM pending WHERE turnId=? ORDER BY rowid')
    const projectThread = workspaces.projectThreads(projects)
    const nextSidebar = new Map()
    const threads = db.prepare(`SELECT t.id,t.projectId,coalesce(t.instanceId,t.provider) provider,t.draft,t.title,t.updatedAt,t.settledAt,t.model,t.effort,t.turnId,
      (SELECT coalesce(instanceId,provider) FROM turn WHERE threadId=t.id AND status IN ('completed','background') ORDER BY rowid DESC LIMIT 1) lastProvider,
      coalesce(turn.status,'idle') status,coalesce(turn.error,'') error,turn.startedAt turnStart,
      u.used,u.size,p.sessionId!='' hasSession FROM thread t LEFT JOIN turn ON t.turnId=turn.id
      LEFT JOIN providerSession p ON p.threadId=t.id AND p.provider=coalesce(t.instanceId,t.provider)
      LEFT JOIN contextUsage u ON u.threadId=t.id AND u.provider=coalesce(t.instanceId,t.provider) AND u.model=t.model
      ORDER BY t.updatedAt DESC,t.rowid DESC`).all().map(({ turnStart, used, size, hasSession, ...row }) => {
      if (!Object.hasOwn(health, row.provider)) reject('工作库中存在不支持的执行器。')
      const approvals = row.turnId ? questions.all(row.turnId).map(r => JSON.parse(r.body)) : []
      const cached = sidebar.get(row.turnId)
      const startedAt = ['starting', 'running', 'waiting', 'cancelling'].includes(row.status) ? turnStart : null
      const usedProviders = cached?.usedProviders ?? (row.turnId
        ? providerHistory.all(row.id).map(r => r.provider).filter(id => Object.hasOwn(health, id)) : [])
      if (row.turnId) nextSidebar.set(row.turnId, { usedProviders })
      return { ...row, ...turns.background(row.id), ...(used != null && { contextUsage: { used, size } }), ...projectThread(row), approvals, followUps: followUps.all(row.id),
        canCompact: !!hasSession && row.lastProvider === row.provider && !startedAt,
        canSteer: turns.canSteer(row.turnId), startedAt, usedProviders, isDraft: row.turnId === null,
        title: row.title || titleOf(row.draft) || '新会话' }
    })
    sidebar = nextSidebar
    const state = { ...meta, projects, threads, deviceName: deviceName(), providers: health,
      supportsWorktrees: true, supportsSettlement: true, noticeEnabled: runner.notices() }
    if (panel) state.details = true
    if (settings) {
      state.providerSettings = true
      if (runner.usage) state.usage = true
      state.textGeneration = { cleanup: generators.voice() }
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
    if (model && (!sameModel || (effort && effort !== previous.effort))) {
      assertModel(inspect(provider, request.projectId || row?.projectId), model, effort)
    }
    return { model, effort }
  }

  function mutate(request) {
    const { type, projectId, threadId, provider, draft } = request
    switch (type) {
      case 'openProject': {
        let binding
        try { binding = bindProject(request.path, policy) }
        catch { reject('无法使用这个文件夹。请选择与陪伴和工作数据分开的项目目录。') }
        const { name, path, device, inode } = binding
        workspaces.manager.assertOutsideRemoval(path)
        const same = db.prepare('SELECT * FROM project WHERE path = ? OR (device = ? AND inode = ?)').get(path, device, inode)
        if (same) {
          if (!available(same)) reject('项目目录发生了变化，请先核对原有记录。')
          return { projectId: same.id }
        }
        if (db.prepare('SELECT count(*) n FROM project').get().n >= limits.maxProjects) reject('项目数量已达上限。')
        const id = randomUUID()
        db.prepare('INSERT INTO project (id, name, path, device, inode) VALUES (?, ?, ?, ?, ?)').run(id, name, path, device, inode)
        return { projectId: id }
      }
      case 'moveSessionDraft': {
        const { targetProjectId } = request
        if (projectId === targetProjectId || !readDraft(threadId, projectId)) reject('请选择不同的目标项目。')
        checkDestination(targetProjectId)
        workspaces.assertReady(projectId)
        db.prepare('DELETE FROM checkout WHERE threadId=?').run(threadId)
        db.prepare('UPDATE thread SET projectId=?, updatedAt=? WHERE id=?').run(targetProjectId, now(), threadId)
        return { threadId, projectId: targetProjectId }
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
          db.prepare('UPDATE thread SET provider=?, instanceId=?, model=?, effort=?, draft=?, updatedAt=? WHERE id=?')
            .run(driverOf(provider), provider.includes('.') ? provider : null, model, effort, draft, now(), id)
          return { threadId: id }
        }
        if (db.prepare('SELECT count(*) n FROM thread').get().n >= limits.maxThreads) reject('线程数量已达上限。')
        db.prepare('INSERT INTO thread (id, projectId, provider, instanceId, model, effort, draft, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, projectId, driverOf(provider), provider.includes('.') ? provider : null, model, effort, draft ?? '', now())
        return { threadId: id }
      }
      case 'saveDraft': {
        const row = db.prepare('SELECT projectId,coalesce(instanceId,provider) provider,model,effort,turnId FROM thread WHERE id=?').get(threadId)
        if (!row) reject('此线程已不存在。')
        const target = provider ?? row.provider
        if (target !== row.provider && (!row.turnId || request.model === undefined)) reject('请明确选择下一轮使用的模型。')
        const { model, effort } = selectedModel(row, target, request)
        if (target !== row.provider || model !== row.model || effort !== row.effort) turns.assertIdle([threadId])
        if (target !== row.provider || model !== row.model) db.prepare('DELETE FROM contextUsage WHERE threadId=?').run(threadId)
        db.prepare('UPDATE thread SET provider=?,instanceId=?,model=?,effort=?,draft=?,updatedAt=? WHERE id=?')
          .run(driverOf(target), target.includes('.') ? target : null, model, effort, draft, now(), threadId)
        return { threadId }
      }
      case 'setSettled': {
        const row = db.prepare('SELECT turnId,settledAt FROM thread WHERE id=?').get(threadId)
        if (!row?.turnId) reject('请先发送新会话的首条消息。')
        turns.assertIdle([threadId])
        if (request.settled !== (row.settledAt !== null)) {
          const time = now()
          db.prepare('UPDATE thread SET settledAt=?,updatedAt=? WHERE id=?')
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
        workspaces.assertReady(projectId ?? db.prepare('SELECT projectId FROM thread WHERE id=?').get(threadId)?.projectId)
        const ids = type === 'deleteThread' ? [threadId] :
          db.prepare('SELECT id FROM thread WHERE projectId=?').all(projectId).map(row => row.id)
        turns.assertIdle(ids)
        const result = type === 'deleteThread' ? db.prepare('DELETE FROM thread WHERE id=?').run(threadId)
          : db.prepare('DELETE FROM project WHERE id=?').run(projectId)
        if (!result.changes) reject('此记录已不存在。')
        return { afterCommit: () => {
          for (const id of ids) runner.release?.(id)
          panel?.removed(ids)
        } }
      }
      case 'setFollowUpMode':
        db.prepare('UPDATE settings SET followUpMode=?').run(request.mode)
        return {}
      case 'manageFollowUp':
      case 'followUp': return turns.followUp(request)
      case 'startTurn': return turns.start(request)
      case 'answer':
      case 'stopBackground':
      case 'cancel':
      case 'resolveUnknown': return turns.control(request)
      case 'setNotice':
        if (!runner.notices() || !['off', 'attention', 'all'].includes(request.level)) reject('当前无法启用工作提醒。')
        db.prepare('UPDATE settings SET noticeLevel=?').run(request.level)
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
      validate(request)
      if (request.provider && !(settings?.has(request.provider) ?? Object.hasOwn(providers, request.provider))) reject('提供方不存在。')
      if (request.type === 'providerSettings') {
        if (!settings) reject('提供方设置不可用。')
        if (request.input.action === 'usage' && runner.usage) {
          if (request.input.mode === 'preferences') {
            const { value } = request.input
            if (value != null) {
              const { metric, days, hidden, prices } = value
              if (!['cost','tokens','limits'].includes(metric) || !limits.usage.periods.includes(days) ||
                  !Array.isArray(hidden) || !hidden.every(providerId) || !validPrices(prices)) reject('用量设置无效。')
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
        if (request.input.action === 'textGenerators') {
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
        const listing = request.type === 'listWorktrees'
        const operation = listing ? workspaces.manager.list() : workspaces.manager.clean(request.worktreeIds)
        return operation.then(result => ({ requestId, ok: true, ...result, ...(!listing && { state: snapshot() }) }))
          .catch(error => ({ requestId, ok: false, error: error instanceof WorkError ? error.message : '工作树操作失败，请刷新后重试。' }))
      }
      if (request.type === 'loadRefs') {
        return workspaces.refs(request.projectId).then(({ git }) => ({ requestId, ok: true, git }))
          .catch(error => ({ requestId, ok: false, error: error instanceof WorkError ? error.message : '无法读取 Git 分支。' }))
      }
      if (request.type === 'setWorkspace' || request.type === 'switchBranch' || request.deleteWorktree === true) {
        turns.assertIdle([request.threadId])
        runner.release?.(request.threadId)
        return workspaces.update(request)
          .then(result => {
            if (request.type === 'deleteThread') panel?.removed([request.threadId])
            return { requestId, ok: true, ...result, state: snapshot() }
          })
          .catch(error => ({ requestId, ok: false, error: error instanceof WorkError ? error.message : '无法更新工作区，请核对 Git 状态。' }))
      }
      if (request.type === 'agentThread') return readAgent(request).catch(() => ({ requestId, ok: false }))
      if (request.type === 'stepOutput') {
        const active = turns.background(request.threadId).background?.some(item => item.id === request.messageId)
        const row = db.prepare(`SELECT m.text FROM message m JOIN turn t ON t.id=m.turnId
          LEFT JOIN stepInfo s ON s.messageId=m.id WHERE m.threadId=? AND m.id=? AND m.role='step'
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
        if (['saveDraft', 'saveSessionDraft', 'createThread', 'openProject', 'followUp', 'manageFollowUp'].includes(request.type)) {
          const base = state.threads.map(({ messages, approvals, ...thread }) => thread)
          if (size([base, state.projects]) > limits.maxResponseBytes - limits.maxApprovalBytes - limits.maxRequestBytes) {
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
    subscribe(callback) { publish = callback },
    async close() {
      if (closing) return
      closing = true
      clearTimeout(timer)
      // Cancel discovery and ongoing turns together within the native quit timeout.
      const stopping = turns.shutdown()
      generators?.close()
      panel?.close()
      try { await runner.close?.() }
      finally {
        await Promise.allSettled([stopping, workspaces.close()])
        database.close()
      }
    },
  }
}
