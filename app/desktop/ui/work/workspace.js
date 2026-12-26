import { driverOf, effective, providerId } from '../../work/algorithms/provider-settings.js'
import { draftSummary } from '../../work/algorithms/composer.js'
/** 同一会话的草稿和发送按顺序处理，其他会话独立接收回执。 */
const running = thread => ['starting', 'running', 'waiting', 'cancelling'].includes(thread?.status)
const active = item => !!item?.turnId && running(item) && item.status !== 'cancelling'
const startsTurn = task => task?.type === 'startTurn' || task?.type === 'retryTurn'
const submitting = task => startsTurn(task) || task?.type === 'followUp'
const locked = thread => !!thread?.background || running(thread)
const validState = value => Array.isArray(value?.projects) && Array.isArray(value?.threads)

function scopedState(state, projectId) {
  if (!state.providerSettings) return state
  const providers = Object.fromEntries(Object.entries(state.providers).map(([id, info]) =>
    [id, effective(info, projectId) ? info : { ...info, available: false, disabled: true, reason: '已停用此提供方，请切换模型或前往设置启用。' }]))
  return { ...state, providers }
}
const savingDraft = task => task?.type === 'saveDraft' || task?.type === 'saveSessionDraft'
const changingCheckout = task => task?.type === 'setWorkspace' || task?.type === 'switchBranch'
const blocking = task => task && !savingDraft(task) && !['loadModels', 'refreshModels', 'renameThread', 'pinProject'].includes(task.type)

export function createWorkspace({ post, changed, prefix, maxDraftChars, maxTitleChars, initialSelection }) {
  let state = { projects: [], threads: [] }
  let projectId = null, threadId = null, selection = 0, preferred = null
  const pending = new Map()
  let serial = 0, error = '', ready = false, disconnected = false
  const queue = []
  const reads = new Map()
  const repositories = new Map()
  const edits = new Map()
  const errors = new Map()
  const waiters = new Set()
  // 空白会话只在窗口中预留 ID。保存正文后由宿主快照接管，首发受理后沿用同一 ID。
  const local = new Map()
  let openedPreview = ''
  const project = () => state.projects.find(item => item.id === projectId)
  const stored = id => state.threads.find(item => item.id === id)
  const findThread = id => stored(id) || local.get(id)
  const textOf = item => edits.get(item?.id)?.draft ?? item?.draft ?? ''
  const outstanding = () => [...pending.values(), ...queue]
  const busy = () => outstanding().some(task => blocking(task) && (task.body.threadId ?? task.movingDraftId ?? null) === threadId)
  const waitingSend = id => outstanding().find(item => submitting(item) && item.body.threadId === id)

  function thread() {
    const item = findThread(threadId)
    const edit = edits.get(threadId)
    if (!item || !edit || (!item.isDraft && !edit.chooseModel)) return item
    const choice = { ...item, agyPermission: edit.agyPermission ?? item.agyPermission, provider: edit.provider, model: edit.model ?? item.model, effort: edit.effort ?? item.effort }
    if (active(item) && (choice.provider !== item.provider || choice.model !== item.model || choice.effort !== item.effort)) choice.canSteer = false
    return choice
  }

  function available(item) {
    return item && !item.worktreeUnavailable && providerId(item.provider) && effective(state.providers?.[item.provider], item.projectId) && state.providers?.[item.provider]?.available === true &&
      state.projects.some(p => p.id === item.projectId && !p.unavailable) &&
      !item.backgroundStopping && ['idle', 'completed', 'failed', 'cancelled', 'unknown', 'background'].includes(item.status)
  }

  const canFollow = item => !!state.followUpMode && active(item)
  function validControl(type, body) {
    const current = stored(body.threadId)
    if (type === 'stopBackground') return current?.turnId === body.turnId && !!current?.background?.length &&
      !current.backgroundStopping && !running(current)
    if (type === 'retryTurn') return available(current) && current.canRetry && current.turnId === body.turnId
    if (type === 'startTurn') return available(current) && current.draft === body.draft
    if (type === 'followUp') return canFollow(current) && current.turnId === body.turnId && current.draft === body.draft
    if (type === 'manageFollowUp') return current?.turnId === body.turnId &&
      current.followUps?.some(item => item.id === body.inputId && item.state !== 'steering') &&
      (body.action !== 'promote' || canFollow(current))
    if (type === 'moveSessionDraft') return current?.isDraft && current.projectId === body.projectId
    if (type === 'setWorkspace' || type === 'switchBranch') return current && !locked(current) &&
      current.projectId === body.projectId
    if (type === 'removeProject') return !state.threads.some(t => t.projectId === body.projectId && locked(t))
    if (type === 'forkThread') return current?.messages.some(row => row.id === body.messageId && row.role === 'assistant')
    if (type === 'correctMessage') return current?.messages.some(row => row.id === body.messageId && row.role === 'user')
    if (type === 'deleteThread') return current && !locked(current)
    if (type === 'renameThread') return current && !current.isDraft
    if (type === 'setSettled') return state.supportsSettlement && current && !current.isDraft && !locked(current)
    if (['answer', 'answerQuestions', 'cancel'].includes(type)) {
      if (!body.turnId || current?.turnId !== body.turnId) return false
      if (type === 'cancel') return running(current) && current.status !== 'cancelling'
      return current.status === 'waiting' && current.approvals?.some(a =>
        a.id === body.approvalId && (type === 'answerQuestions'
          ? a.questions?.length && Array.isArray(body.answers)
          : a.options.some(option => option.id === body.optionId)))
    }
    return true
  }

  function send(task) {
    const requestId = prefix + '-' + ++serial
    if (task.type !== 'openCompanion') pending.set(requestId, task)
    try {
      post({ requestId, type: task.type, ...task.body })
    } catch {
      if (task.type !== 'openCompanion') receive({ type: 'disconnected' })
      else { error = '无法切换到宠物陪伴。'; changed() }
    }
  }

  function fail(body, reason) {
    if (body.threadId) errors.set(body.threadId, reason)
    else error = reason
  }

  function settle() {
    if (!pending.size && !queue.length && waiters.size) {
      for (const finish of waiters) finish(!edits.size)
      waiters.clear()
    }
  }

  function pump() {
    const occupied = new Set([...pending.values()].map(task => task.body.threadId))
    while (queue.length) {
      const index = queue.findIndex(task => !occupied.has(task.body.threadId))
      if (index < 0) break
      const [task] = queue.splice(index, 1)
      const item = findThread(task.body.threadId)
      if (savingDraft(task)) {
        if (!item) continue
        // 首发等待受理时可以继续输入。上一条转正后，下条文字只更新后续草稿。
        task.type = item.isDraft ? 'saveSessionDraft' : 'saveDraft'
        task.body = { threadId: item.id, draft: task.edit.draft }
        if (task.edit.agyPermission !== undefined) task.body.agyPermission = task.edit.agyPermission
        if (item.isDraft) Object.assign(task.body, { projectId: item.projectId, provider: task.edit.provider })
        // 只编辑正文时保留已保存的模型和强度。
        if ((item.isDraft || task.edit.chooseModel) && task.edit.model !== undefined) {
          const previous = stored(item.id)?.provider === task.edit.provider ? item : null
          const switching = !item.isDraft && item.provider !== task.edit.provider
          if (switching) task.body.provider = task.edit.provider
          if (switching || task.edit.model !== (previous?.model || '')) task.body.model = task.edit.model
          if (task.edit.effort !== (previous?.effort || '') || (task.body.model && task.edit.effort)) {
            task.body.effort = task.edit.effort
          }
        }
      }
      if (!validControl(task.type, task.body) ||
          (startsTurn(task) && (item.provider !== task.provider || item.projectId !== task.projectId ||
            (item.agyPermission ?? 'full') !== task.agyPermission ||
            item.workspaceId !== task.workspaceId || (item.model || '') !== task.model || (item.effort || '') !== task.effort))) {
        fail(task.body, '工作状态已变化，请核对当前会话后再操作。')
        continue
      }
      occupied.add(task.body.threadId)
      send(task)
    }
    settle()
  }

  function save(id = threadId) {
    const edit = edits.get(id)
    if (!edit || !ready) return
    clearTimeout(edit.timer)
    edit.error = ''
    if (outstanding().some(task => task.edit === edit)) return
    const task = { type: 'saveDraft', body: { threadId: id }, edit, selection }
    const slot = queue.findIndex((item, index) => savingDraft(item) && item.body.threadId === id &&
      !queue.slice(index + 1).some(later => (submitting(later) || later.type === 'manageFollowUp') && later.body.threadId === id))
    if (slot === -1) queue.push(task)
    else queue[slot] = task
    pump()
    changed('status')
  }

  function flush() {
    if (!ready) return Promise.resolve(!edits.size)
    for (const id of edits.keys()) save(id)
    if (!pending.size && !queue.length) return Promise.resolve(!edits.size)
    return new Promise(resolve => waiters.add(resolve))
  }

  function activate(nextProject, nextThread) {
    selection++
    projectId = nextProject
    threadId = nextThread
    const item = findThread(threadId)
    openedPreview = item?.isDraft ? draftSummary(textOf(item)) : ''
    error = ''
  }

  function blank(nextProject) {
    const target = state.projects.find(p => p.id === nextProject)
    if (!target || target.unavailable) return
    const same = item => item?.projectId === nextProject && item.isDraft && !draftSummary(textOf(item)) && !waitingSend(item.id) &&
      !state.issues?.some(issue => issue.threadIds.includes(item.id))
    const current = thread()
    const previous = same(current) ? current : [...local.values(), ...state.threads].find(same)
    if (previous) {
      activate(nextProject, previous.id)
      return
    }
    const prior = preferred || current || state.threads.find(t => t.projectId === nextProject)
    const last = prior?.provider
    const providers = Object.keys(state.providers ?? {}).filter(id => providerId(id) && effective(state.providers[id], nextProject))
    const installed = name => providers.includes(name) && (state.providers[name].available || state.providers[name].checking)
    const provider = (last && installed(last) && last) || providers.find(installed) || (providers.includes(last) && last) || providers[0] || 'codex'
    const id = crypto.randomUUID()
    const model = provider === last ? prior.model || '' : ''
    const effort = model ? prior.effort || '' : ''
    local.set(id, { id, projectId: nextProject, provider, model, effort, isDraft: true, title: '新会话', draft: '',
      status: 'idle', messages: [], approvals: [] })
    activate(nextProject, id)
  }

  function openProject(id) {
    const recent = state.threads.find(item => item.projectId === id && !item.isDraft)
    if (recent) activate(id, recent.id)
    else blank(id)
  }

  function select(nextProject, nextThread = null) {
    if (nextThread && findThread(nextThread)?.projectId !== nextProject) return
    if (!state.projects.some(item => item.id === nextProject)) return
    save()
    if (nextThread) activate(nextProject, nextThread)
    else blank(nextProject)
    changed('focus')
  }

  function editDraft(draft, choice) {
    const current = thread()
    if (!current || draft.length > maxDraftChars) return
    const id = threadId
    const previous = edits.get(id)
    clearTimeout(previous?.timer)
    const chooseModel = !waitingSend(id) && !!(choice || previous?.chooseModel)
    const provider = choice?.provider ?? current.provider
    const model = (current.isDraft || chooseModel) ? (choice?.model ?? current.model ?? '') : undefined
    const effort = model === undefined ? undefined : choice?.effort ?? current.effort ?? ''
    const agyPermission = choice?.agyPermission ?? previous?.agyPermission
    edits.set(id, { draft, provider, model, effort, agyPermission, chooseModel, timer: setTimeout(() => save(id), 300), error: '' })
    if (waiters.size) save(id)
    changed('status')
  }

  function moveDraft(targetProjectId) {
    const current = thread()
    if (!current?.isDraft || current.projectId === targetProjectId ||
        !state.projects.some(item => item.id === targetProjectId && !item.unavailable)) return
    if (local.has(threadId) && !edits.has(threadId)) {
      // 在标题里切换项目时保留这份空白草稿的身份和执行器。
      for (const [id, item] of local) {
        if (item.projectId === targetProjectId && !edits.has(id)) local.delete(id)
      }
      local.get(threadId).projectId = targetProjectId
      activate(targetProjectId, threadId)
      changed('focus')
      return
    }
    save()
    queue.push({ type: 'moveSessionDraft', body: { threadId, projectId, targetProjectId }, selection })
    pump()
    changed()
  }

  // Git discovery is independent of the draft/send queue. Late results
  // belong to the project which requested them, never the current selection.
  function loadRefs(force = false) {
    if (!ready || !state.supportsWorktrees || !project() || project().scratch || project().unavailable) return
    const id = projectId
    const cached = repositories.get(id)
    if (cached?.loading || (cached && !force)) return
    const requestId = prefix + '-' + ++serial
    repositories.set(id, { ...cached, loading: true, requestId, error: '' })
    reads.set(requestId, { resolve(reply) {
      if (repositories.get(id)?.requestId !== requestId) return
      repositories.set(id, reply?.ok && reply.git ? reply.git :
        { ...cached, error: reply?.error || '无法读取 Git 分支。', loading: false })
      if (projectId === id) changed()
    } })
    try { post({ type: 'loadRefs', requestId, projectId: id }) }
    catch { reads.delete(requestId); repositories.delete(id) }
  }

  // Settings has no selected thread. Keep a scan off the edit queue and
  // settle drafts before requesting native confirmation for a cleanup.
  async function manageWorktrees(type, body = {}) {
    const offline = { ok: false, error: '请重新连接工作台后刷新工作树。' }
    if (!ready || !state.supportsWorktrees) return offline
    if (edits.size && !await flush()) return { ok: false, error: '请先保存草稿再管理工作树。' }
    if (!ready) return offline
    const requestId = prefix + '-' + ++serial
    const reply = await new Promise(resolve => {
      reads.set(requestId, { resolve })
      try { post({ type, requestId, ...body }) }
      catch { reads.delete(requestId); resolve(null) }
    })
    if (!reply || !ready) return offline
    if (type === 'cleanWorktrees' && reply.ok) {
      if (!validState(reply.state)) return offline
      if (reply.removed) repositories.clear()
      apply(reply.state)
      if (reply.removed) loadRefs()
      changed()
    }
    return reply
  }

  function changeCheckout(type, value, current) {
    const git = repositories.get(projectId)
    if (!current || locked(current) || !git?.isRepo || !value) return
    const body = { threadId, projectId }
    if (type === 'setWorkspace') {
      const previous = value.worktreePath && state.threads.find(t =>
        t.projectId === projectId && t.worktreePath === value.worktreePath && !t.worktreeUnavailable && !t.worktreeCleaned)
      if (value.worktreePath && !previous) return
      const base = value.envMode === 'worktree'
      const ref = base && (value.branch
        ? git.refs.find(r => r.name === value.branch && (value.isRemote === undefined || r.isRemote === value.isRemote))
        : git.refs.find(r => r.isDefault) ?? git.refs.find(r => r.current))
      if (base && !ref) {
        fail(body, '没有可用的起始分支，请先在仓库中创建提交。')
        changed()
        return
      }
      Object.assign(body, { envMode: value.envMode, branch: ref?.name || '', isRemote: !!ref?.isRemote,
        previousThreadId: previous?.id || '', startFromOrigin: value.startFromOrigin !== false })
    } else Object.assign(body, { branch: value.branch, create: !!value.create, isRemote: !!value.isRemote })
    if (local.has(threadId) && !edits.has(threadId)) editDraft(textOf(current))
    save()
    errors.delete(threadId)
    queue.push({ type, body, selection })
    pump()
    changed()
  }

  function action(type, value) {
    if (type === 'openCompanion') { save(); send({ type }); return }
    if (ready && type === 'newSession') return select(value ?? projectId)
    if (ready && type === 'openScratch') {
      const existing = state.projects.find(item => item.scratch)
      if (existing?.unavailable) {
        error = '无项目会话目录不可用。请恢复原目录后重试。'
        return changed()
      }
      if (existing) return value === 'move' ? moveDraft(existing.id) : select(existing.id)
      if (outstanding().some(task => task.type === type)) return
      save()
      const movingDraftId = value === 'move' && thread()?.isDraft ? threadId : null
      queue.push({ type, body: {}, selection, movingDraftId })
      pump()
      changed()
      return
    }
    if (ready && type === 'pinProject') {
      if (!state.projects.some(p => p.id === value.projectId) || typeof value.pinned !== 'boolean') return
      queue.push({ type, body: { projectId: value.projectId, pinned: value.pinned }, selection })
      pump()
      return
    }
    if (type === 'renameThread') {
      if (!ready || !validControl(type, value)) return
      const title = value.title.trim()
      error = !title ? '会话标题不能为空。' : Array.from(title).length > maxTitleChars
        ? '会话标题最多 ' + maxTitleChars + ' 个字符。' : ''
      if (!error) {
        queue.push({ type, body: { threadId: value.threadId, title }, selection })
        pump()
      }
      changed()
      return
    }
    if (busy() || (!ready && type !== 'snapshot')) return
    const body = {}
    const current = thread()
    if (type === 'setWorkspace' || type === 'switchBranch') return changeCheckout(type, value, current)
    if (type === 'moveSessionDraft') return moveDraft(value)
    if (type === 'refreshModels' || type === 'loadModels') {
      if (outstanding().some(item => item.type === type)) return
      queue.push({ type, body, selection })
      pump()
      return
    }
    if (type === 'setAgyPermission') {
      if (!current || driverOf(current.provider) !== 'agy' || !['ask', 'full'].includes(value) ||
          active(current) || waitingSend(threadId) || current.status === 'background') return
      editDraft(textOf(current), { provider: current.provider, agyPermission: value })
      changed('model')
      return
    }
    if (type === 'setModel') {
      const { provider, model, effort = '' } = value || {}
      if (!current || !providerId(provider) || !effective(state.providers?.[provider], projectId) || (state.providerSettings && !state.providers[provider]) || typeof model !== 'string' || typeof effort !== 'string' ||
          project()?.unavailable ||
          (effort && (!model || driverOf(provider) !== 'codex'))) return
      preferred = { provider, model, effort }
      if (current.provider !== provider || (current.model || '') !== model || (current.effort || '') !== effort) {
        if (local.has(threadId) && !edits.has(threadId)) Object.assign(local.get(threadId), preferred)
        else editDraft(textOf(current), preferred)
      }
      changed('model')
      return
    }
    if (type === 'setSettled') {
      if (typeof value?.settled !== 'boolean') return
      Object.assign(body, { threadId: value.threadId, settled: value.settled })
    } else if ((type === 'forkThread' || type === 'correctMessage') && current) {
      Object.assign(body, { threadId, messageId: value })
    } else if (type === 'deleteThread' && current) body.threadId = threadId
    else if (type === 'removeProject' && project()) body.projectId = value ?? projectId
    else if (type === 'history') {
      if (!current?.historyTruncated) return
      const before = current.messages[0]?.id || 'latest'
      Object.assign(body, { threadId, before })
    } else if (type === 'startTurn' || type === 'followUp') {
      const draft = textOf(current)
      if (!draft.trim()) return
      if (type === 'followUp') {
        if (!canFollow(current) || !['steer', 'queue'].includes(value)) return
        Object.assign(body, { turnId: current.turnId, mode: value })
      } else if (!available(current)) return
      Object.assign(body, { threadId, draft, inputId: crypto.randomUUID() })
    } else if (type === 'manageFollowUp') {
      if (!current || !['promote', 'edit', 'remove', 'update', 'discard'].includes(value?.action)) return
      Object.assign(body, { threadId, turnId: current.turnId, inputId: value.id, action: value.action })
    } else if (type === 'setFollowUpMode') {
      if (!state.followUpMode || !['steer', 'queue'].includes(value)) return
      body.mode = value
    } else if (['cancel', 'answer', 'answerQuestions', 'stopBackground', 'retryTurn'].includes(type)) {
      if (!current || value?.threadId !== threadId) return
      Object.assign(body, { threadId, turnId: value.turnId })
      if (type === 'answer') Object.assign(body, { approvalId: value.approvalId, optionId: value.optionId })
      if (type === 'answerQuestions') Object.assign(body, { approvalId: value.approvalId, answers: value.answers })
    } else if (type === 'setNotice') {
      if (!state.noticeEnabled || !['off', 'attention', 'all'].includes(value)) return
      body.level = value
    } else if (type === 'setLocale') {
      if (!['system', 'zh-CN', 'en'].includes(value)) return
      body.locale = value
    } else if (!['snapshot', 'chooseProject'].includes(type)) return
    if (!['startTurn', 'followUp'].includes(type) && !validControl(type, body)) return
    save()
    if (!ready && type !== 'snapshot') return
    error = ''
    errors.delete(threadId)
    queue.push({ type, body, selection, projectId, workspaceId: current?.workspaceId, agyPermission: current?.agyPermission ?? 'full', provider: current?.provider, model: current?.model || '', effort: current?.effort || '',
      moveOnChoose: type === 'chooseProject' && value === 'move' && current?.isDraft })
    pump()
    changed()
  }

  function apply(next) {
    if (ready && next.revision < state.revision) return
    const known = new Map(state.threads.map(t => [t.id, t]))
    for (const id of repositories.keys()) if (!next.projects.some(p => p.id === id)) repositories.delete(id)
    const refresh = next.threads.some(t => {
      const prior = known.get(t.id)
      return prior && t.projectId === projectId &&
        (prior.worktreePath !== t.worktreePath || prior.worktreeCleaned !== t.worktreeCleaned || (running(prior) && !running(t)))
    })
    state = { ...next, threads: next.threads.map(item => {
      local.delete(item.id)
      const previous = known.get(item.id)
      if (!item.historyTruncated || !previous) return item
      if (!item.messages.length) {
        if (previous.messages.length && item.turnId === previous.turnId && item.updatedAt === previous.updatedAt) {
          return { ...item, historyTruncated: previous.historyTruncated, messages: previous.messages,
            completedTurns: previous.completedTurns }
        }
        return item
      }
      const offset = previous.messages.findIndex(message => message.id === item.messages[0].id)
      if (offset < 1) return item
      return { ...item, historyTruncated: previous.historyTruncated, messages: [...previous.messages.slice(0, offset), ...item.messages],
        completedTurns: { ...previous.completedTurns, ...item.completedTurns } }
    }) }
    for (const [id, item] of local) if (!state.projects.some(p => p.id === item.projectId)) local.delete(id)
    if (state.providerSettings) {
      if (preferred && !state.providers[preferred.provider]) preferred = null
      for (const draft of [...local.values(), ...edits.values()]) {
        if (draft.provider && !state.providers[draft.provider]) {
          Object.assign(draft, { provider: driverOf(draft.provider), model: '', effort: '' })
        }
      }
    }
    ready = true
    disconnected = false
    // 只在首次有效快照恢复定位，断线重连和手动刷新沿用当前选择。
    if (initialSelection) {
      const saved = initialSelection
      initialSelection = null
      if (state.projects.some(p => p.id === saved.projectId)) {
        projectId = saved.projectId
        if (saved.threadId === null) blank(projectId)
        else if (stored(saved.threadId)?.projectId === projectId) activate(projectId, saved.threadId)
      }
    }
    if (!project() || !findThread(threadId)) {
      // 定位失效时优先回到同一项目的最近会话或草稿。
      const recent = state.threads.find(item => (!project() || item.projectId === projectId) && (!item.isDraft || draftSummary(textOf(item))))
      projectId = recent?.projectId ?? project()?.id ?? state.projects[0]?.id ?? null
      threadId = recent?.id ?? null
      openedPreview = recent?.isDraft ? draftSummary(textOf(recent)) : ''
      if (!recent && projectId) blank(projectId)
    } else if (thread()?.projectId !== projectId) projectId = thread().projectId
    for (const id of errors.keys()) if (!findThread(id)) errors.delete(id)
    if (refresh && repositories.get(projectId)?.isRepo) loadRefs(true)
  }

  function readPage(type, before) {
    if (!ready || !threadId) return Promise.resolve(null)
    return new Promise(resolve => {
      const requestId = prefix + '-' + ++serial
      reads.set(requestId, { resolve })
      try { post({ requestId, type, threadId, before }) }
      catch { reads.delete(requestId); resolve(null) }
    })
  }

  // Project data requests share the workspace request lifecycle so disconnect
  // settles them with the history and detail reads above.
  function readData(input) {
    if (disconnected) return Promise.resolve(null)
    return new Promise(resolve => {
      const requestId = prefix + '-' + ++serial
      reads.set(requestId, { resolve })
      try { post({ requestId, type: 'tasks', input }) }
      catch { reads.delete(requestId); resolve(null) }
    })
  }

  // Use the history cursor without blocking the composer or redrawing every
  // intermediate page. A later navigation invalidates an outstanding jump.
  async function loadThrough(messageId, signal) {
    const selected = selection
    const pages = []
    let before = stored(threadId)?.messages[0]?.id ?? 'latest'
    const start = before
    for (;;) {
      const page = await readPage('history', before)
      if (signal.aborted || selected !== selection || !ready) return false
      const item = stored(threadId)
      if (!item || (item.messages[0]?.id ?? 'latest') !== start) return false
      if (!page?.ok || !page.messages?.length || page.messages[0].id === before) {
        fail({ threadId }, page?.error || '无法定位原消息。')
        changed()
        return false
      }
      pages.push(page)
      if (page.messages.some(row => row.id === messageId) || !page.historyTruncated) {
        for (const part of pages) Object.assign(item.completedTurns ??= {}, part.completedTurns)
        item.messages = pages.reverse().flatMap(part => part.messages).concat(item.messages)
        item.historyTruncated = page.historyTruncated === true
        changed()
        return true
      }
      before = page.messages[0].id
    }
  }

  function readDetail(type, messageId) {
    const agent = type === 'agentThread'
    const message = stored(threadId)?.messages.find(m => m.id === messageId)
    const task = stored(threadId)?.background?.find(t => t.id === messageId)
    const background = task && (task.kind === 'subagent') === agent
    if (!ready || !background && (!message || (agent ? message.role !== 'agent' : message.role !== 'step' || message.text !== null))) {
      return Promise.resolve(null)
    }
    return new Promise(resolve => {
      const requestId = prefix + '-' + ++serial
      reads.set(requestId, { threadId, messageId, role: agent ? 'agent' : 'step', resolve })
      try { post({ requestId, type, threadId, messageId }) }
      catch { reads.delete(requestId); resolve(null) }
    })
  }

  function receive(reply) {
    if (reply?.type === 'disconnected') {
      ready = false
      disconnected = true
      repositories.clear()
      for (const task of reads.values()) task.resolve(null)
      reads.clear()
      pending.clear()
      queue.length = 0
      error = '与工作进程的连接已断开。请重新连接并核对执行结果，未确认的操作不会重发。'
      settle()
      changed()
      return
    }
    if (reply?.type === 'update' && !reply.requestId) {
      if (!ready || !validState(reply.state) || !Number.isSafeInteger(reply.state.revision) ||
          reply.state.revision < (state.revision ?? 0)) return
      apply(reply.state)
      changed()
      return
    }
    const read = reads.get(reply?.requestId)
    if (read) {
      reads.delete(reply.requestId)
      if (!read.messageId) return read.resolve(reply)
      const exists = stored(read.threadId)?.background?.some(t => t.id === read.messageId) || stored(read.threadId)?.messages.some(m => m.id === read.messageId && m.role === read.role)
      const result = read.role === 'agent' ? (Array.isArray(reply.agents) ? reply.agents : null) :
        typeof reply.text === 'string' ? reply.text : null
      read.resolve(exists && reply.ok ? result : null)
      return
    }
    const task = pending.get(reply?.requestId)
    if (!task) return
    pending.delete(reply.requestId)
    const { type, body } = task
    const ok = reply.ok === true && validState(reply.state)
    const reason = typeof reply.error === 'string' && reply.error || '未能读取本机工作记录。'
    if (type === 'history') {
      const item = stored(body.threadId)
      if (item && reply.ok === true && Array.isArray(reply.messages) && (item.messages[0]?.id || 'latest') === body.before) {
        const seen = new Set(item.messages.map(message => message.id))
        const earlier = reply.messages.filter(message => !seen.has(message.id))
        item.messages = [...earlier, ...item.messages]
        item.completedTurns = { ...reply.completedTurns, ...item.completedTurns }
        item.historyTruncated = reply.historyTruncated === true
      } else fail(body, reason)
      pump()
      changed()
      return
    }
    const inPlace = task.selection === selection
    let focus = false
    if (ok) {
      const initial = !ready
      apply(reply.state)
      if (type === 'switchBranch' || type === 'deleteThread' || (type === 'snapshot' && !initial)) loadRefs(true)
      if (reply.warning) error = reply.warning
      if (type === 'deleteThread' || type === 'removeProject') {
        for (const [id, edit] of edits) {
          if (!findThread(id)) {
            clearTimeout(edit.timer)
            edits.delete(id)
          }
        }
      }
      if (inPlace) {
        if (type === 'forkThread' || type === 'correctMessage') {
          const fork = stored(reply.threadId)
          if (fork && fork.projectId === task.projectId && fork.id !== body.threadId) {
            activate(fork.projectId, fork.id)
            focus = true
          } else fail(body, type === 'correctMessage' ? '已创建纠错会话，请刷新后从侧栏打开。' : '已创建分叉，请刷新后从侧栏打开。')
        } else if (type === 'chooseProject' || type === 'openScratch') {
          if (task.movingDraftId) {
            if (thread()?.isDraft && threadId === task.movingDraftId) moveDraft(reply.projectId)
          } else if (task.moveOnChoose) moveDraft(reply.projectId)
          else if (type === 'openScratch') blank(reply.projectId)
          else openProject(reply.projectId)
          focus = true
        } else if (type === 'moveSessionDraft' || submitting(task) || type === 'manageFollowUp' || (initial && thread()?.isDraft)) {
          focus = true
        }
      }
    }
    if (savingDraft(task)) {
      const saved = ok && reply.state.threads.find(item => item.id === body.threadId)
      const confirmed = saved && saved.draft === body.draft &&
        (body.provider === undefined || saved.provider === body.provider) &&
        (body.agyPermission === undefined || saved.agyPermission === body.agyPermission) &&
        (body.effort === undefined || (saved.effort || '') === body.effort) &&
        (body.model === undefined || (saved.model || '') === body.model) && (type !== 'saveSessionDraft' ||
        (saved.isDraft && saved.projectId === body.projectId))
      if (edits.get(body.threadId) === task.edit) {
        if (confirmed) edits.delete(body.threadId)
        else task.edit.error = ok ? '未能确认草稿已保存。' : reason
      }
      if (!confirmed) {
        const index = queue.findIndex(item => item.body.threadId === body.threadId &&
          (changingCheckout(item) || ['setSettled', 'moveSessionDraft', 'manageFollowUp', 'forkThread', 'correctMessage', 'retryTurn'].includes(item.type) || (submitting(item) && item.body.draft === body.draft)))
        if (index !== -1) {
          queue.splice(index, 1)
          fail(body, '草稿未保存，已取消操作。')
        }
      }
    } else if (!ok && !reply.cancelled) {
      if (type === 'renameThread') error = reason
      else fail(body, reason)
    }
    pump()
    changed(focus ? 'focus' : undefined)
  }

  // 固定当前草稿进入时的预览，避免打字时侧栏实时重排。离开时再显示新文字。
  function listedDrafts() {
    const drafts = []
    for (const item of [...local.values(), ...state.threads]) {
      if (!item.isDraft) continue
      const preview = item.id === threadId ? openedPreview : draftSummary(textOf(item))
      if (preview) drafts.push({ id: item.id, projectId: item.projectId, title: preview.split(/\r?\n/, 1)[0] })
      else if (state.issues?.some(issue => issue.threadIds.includes(item.id))) {
        drafts.push({ id: item.id, projectId: item.projectId, title: '新会话' })
      }
    }
    return drafts
  }

  async function requestIssue(input, sourceId) {
    const requestId = prefix + '-' + ++serial
    const reply = await new Promise(resolve => {
      reads.set(requestId, { resolve })
      try { post({ type: 'issues', requestId, input, ...(sourceId && { threadId: sourceId }) }) }
      catch { reads.delete(requestId); resolve(null) }
    })
    if (!reply?.ok || !ready || !state.issues) throw new Error(reply?.error || '议题不可用，请重新连接工作台。')
    if (validState(reply.state)) {
      apply(reply.state)
      changed()
    }
    return reply.data
  }

  return {
    select, action, editDraft, save, flush, receive, loadRefs, data: readData,
    markRead() {
      const item = stored(threadId)
      if (!ready || !item?.unread || item.status !== 'completed' || item.backgroundWaiting || !item.turnId) return
      const { turnId } = item
      if ([...reads.values()].some(read => read.readTurn === turnId)) return
      // This receipt must not block the composer or change the current selection.
      const requestId = prefix + '-' + ++serial
      reads.set(requestId, { readTurn: turnId, resolve(reply) {
        if (reply?.ok && validState(reply.state)) {
          apply(reply.state)
          changed()
        }
      } })
      try { post({ type: 'markRead', requestId, threadId, turnId }) }
      catch { reads.delete(requestId) }
    },
    openRelatedThread(id) {
      const source = stored(id)
      if (source) return select(source.projectId, source.id)
      error = '原对话已不可用。'
      changed()
    },
    async providers(input) {
      if (!ready || !state.providerSettings) throw new Error('请重新连接工作台。')
      const requestId = prefix + '-' + ++serial
      const reply = await new Promise(resolve => {
        reads.set(requestId, { resolve })
        try { post({ type: 'providerSettings', input, requestId }) }
        catch { reads.delete(requestId); resolve(null) }
      })
      if (!reply?.ok) throw new Error(reply?.error || '工作台连接已断开。')
      if (validState(reply.state)) {
        apply(reply.state)
        changed()
      }
      return reply.data
    },
    async memories(input) {
      if (!ready || !input || typeof input.action !== 'string') throw new Error('请重新连接工作台。')
      const requestId = prefix + '-' + ++serial
      const reply = await new Promise(resolve => {
        reads.set(requestId, { resolve })
        try { post({ type: 'memories', input, requestId }) }
        catch { reads.delete(requestId); resolve(null) }
      })
      if (!reply?.ok) {
        if (reply?.cancelled) return { cancelled: true }
        throw new Error(reply?.error || '工作台连接已断开。')
      }
      if (validState(reply.state)) {
        apply(reply.state)
        changed()
      }
      return reply.data
    },
    async agentRoles(input) {
      if (!ready || !input || typeof input.action !== 'string') throw new Error('请重新连接工作台。')
      const requestId = prefix + '-' + ++serial
      const reply = await new Promise(resolve => {
        reads.set(requestId, { resolve })
        try { post({ type: 'agentRoles', input, requestId }) }
        catch { reads.delete(requestId); resolve(null) }
      })
      if (!reply?.ok) throw new Error(reply?.error || '工作台连接已断开。')
      if (validState(reply.state)) {
        apply(reply.state)
        changed()
      }
      return reply.data
    },
    async callMonitor() {
      if (!ready) throw new Error('Disconnected')
      const requestId = prefix + '-' + ++serial
      const reply = await new Promise(resolve => {
        reads.set(requestId, { resolve })
        try { post({ type: 'callMonitor', requestId }) }
        catch { reads.delete(requestId); resolve(null) }
      })
      if (!reply?.ok) throw new Error('Monitor unavailable')
      return reply.data
    },
    async storage(input) {
      if (!ready || !input || typeof input.action !== 'string') throw new Error('请重新连接工作台。')
      const requestId = prefix + '-' + ++serial
      const reply = await new Promise(resolve => {
        reads.set(requestId, { resolve })
        try { post({ type: 'storage', input, requestId }) }
        catch { reads.delete(requestId); resolve(null) }
      })
      if (!reply?.ok) throw new Error(reply?.error || '工作台连接已断开。')
      return reply.data
    },
    async setThreadMemoryMode(id, mode) {
      if (!ready || !stored(id) || !['enabled', 'disabled'].includes(mode)) throw new Error('当前会话已不可用。')
      const requestId = prefix + '-' + ++serial
      const reply = await new Promise(resolve => {
        reads.set(requestId, { resolve })
        try { post({ type: 'setThreadMemoryMode', threadId: id, mode, requestId }) }
        catch { reads.delete(requestId); resolve(null) }
      })
      if (!reply?.ok) throw new Error(reply?.error || '工作台连接已断开。')
      if (validState(reply.state)) {
        apply(reply.state)
        changed()
      }
      return reply.data
    },
    async issues(input, sourceId) {
      if (!ready || !state.issues) throw new Error('议题插件不可用。')
      if (sourceId) {
        const selected = selection
        if (threadId !== sourceId) throw new Error('当前会话已变更。')
        // An empty draft has a client UUID only. Persist it before linking,
        // without starting a turn, and never retarget after navigation.
        if (local.has(sourceId)) {
          if (!edits.has(sourceId)) editDraft(textOf(thread()))
          await flush()
        }
        if (!ready || !state.issues || selected !== selection || !stored(sourceId)) {
          throw new Error('会话已变更或草稿未保存，请核对后重试。')
        }
      }
      const data = await requestIssue(input, sourceId)
      if (input.action !== 'read') return data
      // Join transport fragments before parsing Markdown. A table, code fence
      // or inline document may cross a page boundary.
      while (data.next) {
        const page = await requestIssue({ ...input, cursor: data.next })
        const last = data.notes.at(-1)
        if (page.notes[0]?.id === last.id) last.text += page.notes.shift().text
        data.notes.push(...page.notes)
        data.next = page.next
      }
      return data
    },
    async details(input) {
      if (!ready || !state.details || !thread()) throw new Error('请重新连接工作台。')
      const requestId = prefix + '-' + ++serial
      const reply = await new Promise(resolve => {
        reads.set(requestId, { resolve })
        try { post({ type:'threadDetails', requestId, projectId, threadId, workspaceId:thread().workspaceId || '', input }) }
        catch { reads.delete(requestId); resolve(null) }
      })
      if (!reply?.ok) throw new Error(reply?.error || '工作台连接已断开。')
      return reply.data
    },
    listWorktrees: () => manageWorktrees('listWorktrees'),
    cleanWorktrees: worktreeIds => manageWorktrees('cleanWorktrees', { worktreeIds }),
    history: { index: before => readPage('historyIndex', before), loadThrough },
    readStep: id => readDetail('stepOutput', id),
    readAgent: id => readDetail('agentThread', id),
    view() {
      const current = thread()
      const edit = edits.get(threadId)
      const saving = [...pending.values()].some(task => savingDraft(task) && task.body.threadId === threadId)
      const sending = waitingSend(threadId)
      const editing = current?.followUps?.find(item => item.savedDraft != null)
      const draft = edit?.draft ?? sending?.body.draft ?? current?.draft ?? ''
      return {
        state: scopedState(state, projectId), project: project(), thread: current, ready, busy: busy(), disconnected,
        forking: outstanding().find(task => (task?.type === 'forkThread' || task?.type === 'correctMessage') && task.body.threadId === threadId)?.body.messageId,
        git: { ...repositories.get(projectId), busy: outstanding().some(task => changingCheckout(task) && task.body.threadId === threadId) },
        localDrafts: [...local.values()], drafts: listedDrafts(), persisted: !!stored(threadId),
        error: error || errors.get(threadId) || '', draft, dirty: Boolean(edit), saving, sending: Boolean(sending),
        canChooseModel: ready && !busy() && !!current && !project()?.unavailable,
        running: running(current),
        editing,
        canRetry: ready && !busy() && !!current?.canRetry && available(current),
        canSend: ready && !busy() && Boolean((editing || available(current) || canFollow(current)) && draft.trim()),
        canRemove: ready && !busy() && (current ? !locked(current) : !state.threads.some(t => t.projectId === projectId && locked(t))),
        saveError: edit?.error || '', failed: [...edits].filter(([, value]) => value.error).map(([key]) => key),
      }
    },
  }
}
