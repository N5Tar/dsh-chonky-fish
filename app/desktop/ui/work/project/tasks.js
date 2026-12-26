import { connectionEnvironment } from './environment.js'
import { currentLocale, t } from '../../i18n.js'
import { mountMessage } from '../markdown/message.jsx'
import { driverOf } from '../../../work/algorithms/provider-settings.js'
import { drivers } from '../../../work/drivers.js'
import { effortLabel } from '../model-options.js'

const DEFAULT_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh']
const ALERT_STATUSES = new Set(['in_review', 'needs_human', 'failed'])
const PREPARING_TIMEOUT_MS = 45000
const TOAST_DURATION_MS = 8000
const TOAST_FADE_MS = 220
const statusKey = { inbox: 'tasks.status.inbox', running: 'tasks.status.running', needs_human: 'tasks.status.needsHuman', in_review: 'tasks.status.review', done: 'tasks.status.done', failed: 'tasks.status.failed' }
const toastSummaryKey = { in_review: 'tasks.toast.inReview', needs_human: 'tasks.toast.needsHuman', failed: 'tasks.toast.failed' }
const providerDisplayName = (id, info) => {
  const driver = info?.driver || driverOf(id)
  return info?.name || drivers[driver]?.name || id
}
const isProviderAvailable = (info, projectId) => {
  if (!info?.available) return false
  if (projectId && info.overrides && Object.hasOwn(info.overrides, projectId)) return info.overrides[projectId] === true
  return info.enabled !== false && !info.disabled
}
function normalizeExecutionDraft(raw) {
  const provider = typeof raw?.provider === 'string' ? raw.provider : ''
  const model = provider && typeof raw?.model === 'string' ? raw.model : ''
  const effort = provider && driverOf(provider) === 'codex' && model && typeof raw?.effort === 'string' ? raw.effort : ''
  return { provider, model, effort }
}
function executionOverridePayload(draft) {
  if (!draft?.provider) return {}
  const payload = { provider: draft.provider }
  if (draft.model) {
    payload.model = draft.model
    if (driverOf(draft.provider) === 'codex' && draft.effort) payload.effort = draft.effort
  }
  return payload
}
const node = (tag, text = '', className = '') => { const el = document.createElement(tag); if (text) el.textContent = text; if (className) el.className = className; return el }
const button = (label, action, className = 'cf-btn is-sm') => { const el = node('button', label, className); el.type = 'button'; el.addEventListener('click', action); return el }
const icon = id => document.getElementById(id).content.firstElementChild.cloneNode(true)
const iconButton = (iconId, label, action, className = 'tool-icon') => {
  const el = button('', action, className)
  el.title = label
  el.setAttribute('aria-label', label)
  el.append(icon(iconId))
  return el
}
const spinner = () => {
  const el = node('span', '', 'task-btn-spinner')
  el.setAttribute('aria-hidden', 'true')
  return el
}
const actionButton = (label, action, className = 'cf-btn is-sm', { loading = false, loadingLabel = '', disabled = false } = {}) => {
  const el = button(loading ? (loadingLabel || label) : label, action, className + (loading ? ' is-loading' : ''))
  if (loading) {
    el.prepend(spinner())
    el.setAttribute('aria-busy', 'true')
  }
  el.disabled = Boolean(disabled || loading)
  return el
}
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
const formatNum = value => {
  if (!value) return ''
  const text = String(value)
  return text.startsWith('#') ? text : `#${text}`
}

export function createTasks(workspace, request) {
  const nav = document.getElementById('tasksNav'), sidebar = document.getElementById('taskSidebar')
  const sessionsNav = document.getElementById('sessionsNav')
  const groups = document.getElementById('taskGroups'), page = document.getElementById('tasksPage')
  const syncBtn = document.getElementById('taskSync')
  const openScope = document.getElementById('taskOpenScope'), doneScope = document.getElementById('taskDoneScope')
  const linkBar = document.getElementById('taskLinkBar'), toastEl = document.getElementById('taskToast')
  let enabled = false, active = false, scope = 'open', data = { projects: [], tasks: [] }, selected = null
  let error = '', errorCode = '', lastRevision, loadedRevision = -1, listLoadedRevision = -1, syncGeneration = 0, lastLocale = currentLocale()
  let environment
  let form = '', configProject = '', detail = null, commitsOpenFor = ''
  let newDraft = { projectId: '', title: '', body: '', dispatch: true, provider: '', model: '', effort: '' }
  let configDraft = { adapter: '', repositoryUrl: '', assignee: '', defaultBranch: '', autoDispatch: false, defaultProvider: '', defaultModel: '', defaultEffort: '', editingRepository: false, connected: null }
  let approvingFormFor = ''
  const approveDrafts = new Map()
  let dispatchDrafts = new Map()
  let messageRoots = []
  let refreshing = null, refreshAgain = false, refreshFailed = false
  let creating = false, syncing = false, readingDetail = false, detailLoadingFor = '', detailLoadingSerial = 0, staleDetailKey = '', detailDeliveryStale = false
  const dispatchingTaskIds = new Set(), retryingTaskIds = new Set(), cancellingTaskIds = new Set(), approvingTaskIds = new Set(), postingCommentTaskIds = new Set()
  const retryingComments = new Map()
  let configuring = false, loggingIn = false
  let pendingOpen = null
  let listReadSerial = 0, appliedListSerial = 0, detailReadSerial = 0, configReadSerial = 0, olderReadSerial = 0, olderReadCursor = ''
  let replyDraft = '', replyDraftFor = ''
  let linkBarSignature = ''
  const preparingDispatchFor = new Map()
  const knownStatuses = new Map()
  let hasLoadedStatuses = false
  let toastItem = null, toastTimer = null, toastFadeTimer = null, toastPaused = false
  const isRetryingComment = (taskId, commentId) => Boolean(taskId && commentId && retryingComments.get(taskId)?.has(commentId))
  const isTaskRetryingComment = taskId => Boolean(taskId && (retryingComments.get(taskId)?.size || 0) > 0)
  const isCommentWriteActive = () => postingCommentTaskIds.size > 0 || retryingComments.size > 0
  const isTaskCommentWriteActive = taskId => Boolean(taskId && (postingCommentTaskIds.has(taskId) || isTaskRetryingComment(taskId)))
  const setRetryingComment = (taskId, commentId, value) => {
    if (!taskId || !commentId) return
    if (value) {
      let ids = retryingComments.get(taskId)
      if (!ids) {
        ids = new Set()
        retryingComments.set(taskId, ids)
      }
      ids.add(commentId)
    } else {
      const ids = retryingComments.get(taskId)
      if (!ids) return
      ids.delete(commentId)
      if (!ids.size) retryingComments.delete(taskId)
    }
  }
  const isPreparing = task => Boolean(task?.id && task.status === 'inbox' && (preparingDispatchFor.has(task.id) || task.queued === true))
  const isApproveLockedForDetail = () => detailDeliveryStale || (refreshFailed && lastRevision !== undefined && lastRevision !== loadedRevision)
  const setMember = (set, id, value) => {
    if (!id) return
    if (value) set.add(id)
    else set.delete(id)
  }
  const replyKey = selection => selection ? `${selection.projectId}\0${selection.id}` : ''
  const done = status => ['done'].includes(status)
  const taskList = () => (data.tasks || []).filter(task => scope === 'done' ? done(task.status) : !done(task.status))
  const taskProject = id => workspace.view().state.projects.find(project => project.id === id)
  const taskConfig = id => (data.projects || []).find(project => project.projectId === id)?.config || {}
  const closeDrawer = () => {
    if (document.body.classList.contains('show-nav')) document.getElementById('menu')?.click()
  }
  function clearPreparing(taskId) {
    const entry = preparingDispatchFor.get(taskId)
    if (!entry) return
    clearTimeout(entry.timer)
    preparingDispatchFor.delete(taskId)
  }
  function clearAllPreparing() {
    for (const entry of preparingDispatchFor.values()) clearTimeout(entry.timer)
    preparingDispatchFor.clear()
  }
  function markPreparingDispatch(taskId) {
    if (!taskId) return
    const prev = preparingDispatchFor.get(taskId)
    if (prev) clearTimeout(prev.timer)
    const timer = setTimeout(() => {
      if (preparingDispatchFor.has(taskId)) {
        preparingDispatchFor.delete(taskId)
        renderAll()
      }
    }, PREPARING_TIMEOUT_MS)
    preparingDispatchFor.set(taskId, { startedAt: Date.now(), timer })
  }
  function clearPreparingIfSettled(task) {
    if (task?.id && task.status !== 'inbox') clearPreparing(task.id)
  }
  function syncPreparingStates(tasks = []) {
    for (const item of tasks) clearPreparingIfSettled(item)
  }
  function clearToastTimers() {
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null }
    if (toastFadeTimer) { clearTimeout(toastFadeTimer); toastFadeTimer = null }
  }
  function scheduleToastDismiss() {
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => dismissToast(false), TOAST_DURATION_MS)
  }
  function dismissToast(immediate = false) {
    clearToastTimers()
    toastPaused = false
    if (!toastEl) { toastItem = null; return }
    if (immediate || toastEl.hidden || reducedMotion()) {
      toastItem = null
      toastEl.hidden = true
      toastEl.classList.remove('is-visible', 'is-leaving')
      toastEl.replaceChildren()
      return
    }
    toastEl.classList.remove('is-visible')
    toastEl.classList.add('is-leaving')
    toastFadeTimer = setTimeout(() => {
      toastFadeTimer = null
      toastItem = null
      toastEl.hidden = true
      toastEl.classList.remove('is-leaving')
      toastEl.replaceChildren()
    }, TOAST_FADE_MS)
  }
  function renderToastBody() {
    if (!toastEl || !toastItem) return
    const dot = node('span', '', 'task-dot ' + toastItem.status)
    dot.setAttribute('aria-hidden', 'true')
    const body = node('div', '', 'task-toast-body')
    const titleParts = [formatNum(toastItem.number), toastItem.title].filter(Boolean)
    const titleText = titleParts.join(' · ')
    const titleLine = node('strong', titleText, 'task-toast-title')
    titleLine.title = titleText
    const summaryText = t(toastSummaryKey[toastItem.status] || statusKey[toastItem.status] || 'tasks.status.inbox')
    body.append(titleLine, node('span', summaryText, 'task-toast-summary'))
    const actions = node('div', '', 'task-toast-actions')
    const viewBtn = button(t('tasks.toast.view'), () => {
      const target = toastItem
      dismissToast(true)
      if (!target) return
      setActive(true)
      void read(target.projectId, target.taskId, { openApprove: target.status === 'in_review' })
    }, 'cf-btn is-sm is-primary')
    const closeBtn = button('×', () => dismissToast(true), 'tool-icon task-toast-close')
    closeBtn.setAttribute('aria-label', t('tasks.toast.dismiss'))
    closeBtn.title = t('tasks.toast.dismiss')
    actions.append(viewBtn, closeBtn)
    toastEl.replaceChildren(dot, body, actions)
  }
  function showToast(task) {
    if (!toastEl || !enabled || !task) return
    clearToastTimers()
    toastPaused = false
    toastItem = { taskId: task.id, projectId: task.projectId, number: task.number, title: task.title, status: task.status }
    renderToastBody()
    toastEl.classList.remove('is-leaving')
    toastEl.hidden = false
    if (reducedMotion()) {
      toastEl.classList.add('is-visible')
    } else {
      toastEl.classList.remove('is-visible')
      const activate = () => {
        if (toastItem?.taskId === task.id && !toastEl.hidden) toastEl.classList.add('is-visible')
      }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(activate)
      else activate()
    }
    scheduleToastDismiss()
  }
  if (toastEl) {
    toastEl.addEventListener('mouseenter', () => {
      if (!toastItem || !toastTimer) return
      toastPaused = true
      clearTimeout(toastTimer)
      toastTimer = null
    })
    toastEl.addEventListener('mouseleave', () => {
      if (!toastItem || !toastPaused) return
      toastPaused = false
      scheduleToastDismiss()
    })
  }
  function trackStatusTransitions(tasks = []) {
    if (!hasLoadedStatuses) {
      knownStatuses.clear()
      for (const item of tasks) knownStatuses.set(item.id, item.status)
      hasLoadedStatuses = true
      return
    }
    let candidate = null
    const activeThreadId = workspace.view()?.thread?.id
    for (const item of tasks) {
      const prev = knownStatuses.get(item.id)
      knownStatuses.set(item.id, item.status)
      if (prev === item.status || !ALERT_STATUSES.has(item.status)) continue
      const viewingSameTask = active && !form && !pendingOpen && selected?.id === item.id && selected?.projectId === item.projectId
      const viewingLinkedThread = !active && Boolean(item.threadId) && activeThreadId === item.threadId
      if (viewingSameTask || viewingLinkedThread) continue
      candidate = item
    }
    if (candidate) showToast(candidate)
  }
  function linkedTaskFor(view = workspace.view()) {
    if (!enabled || !view?.thread?.id) return null
    const threadId = view.thread.id
    const projectId = view.project?.id || view.thread.projectId
    return (data.tasks || []).find(task => task.threadId === threadId && task.projectId === projectId)
      || (data.tasks || []).find(task => task.threadId === threadId)
      || null
  }
  function renderLinkBar(view = workspace.view()) {
    if (!linkBar) return
    const task = linkedTaskFor(view)
    if (!task) {
      if (!linkBar.hidden) linkBar.hidden = true
      if (linkBarSignature) {
        linkBarSignature = ''
        linkBar.replaceChildren()
      }
      return
    }
    const sig = JSON.stringify([currentLocale(), task.projectId, task.id, task.number, task.title, task.status, task.branch, task.prUrl])
    if (sig === linkBarSignature && !linkBar.hidden) return
    linkBarSignature = sig
    linkBar.setAttribute('aria-label', t('tasks.linkBar.label'))
    const main = node('div', '', 'task-link-bar-main')
    const dot = node('span', '', 'task-dot ' + task.status)
    dot.setAttribute('aria-hidden', 'true')
    main.append(dot)
    if (task.number) main.append(node('span', formatNum(task.number), 'task-number'))
    const titleEl = node('span', task.title, 'task-link-bar-title truncate')
    titleEl.title = task.title || ''
    const statusPill = node('span', t(statusKey[task.status] || 'tasks.status.inbox'), 'task-status ' + task.status)
    main.append(titleEl, statusPill)
    const actions = node('div', '', 'task-link-bar-actions')
    const openBtn = button(t('tasks.linkBar.open'), () => {
      setActive(true)
      void read(task.projectId, task.id)
    }, 'cf-btn is-sm is-ghost')
    openBtn.dataset.action = 'open-task'
    actions.append(openBtn)
    if (task.status === 'in_review') {
      const reviewBtn = button(t('tasks.linkBar.review'), () => {
        setActive(true)
        void read(task.projectId, task.id, { openApprove: true })
      }, 'cf-btn is-sm is-primary')
      reviewBtn.dataset.action = 'review-task'
      actions.append(reviewBtn)
    }
    linkBar.replaceChildren(main, actions)
    linkBar.hidden = false
  }
  const menuButton = () => {
    const el = iconButton('task-menu-icon', t('nav.projectsAndThreads'), () => {
      document.getElementById('menu')?.click()
      el.setAttribute('aria-expanded', String(document.body.classList.contains('show-nav')))
    }, 'tool-icon task-menu-btn')
    el.setAttribute('aria-controls', 'sidebar')
    el.setAttribute('aria-expanded', String(document.body.classList.contains('show-nav')))
    return el
  }
  function setActive(value) {
    closeDrawer()
    if (!value) environment?.close()
    active = value
    nav.classList.toggle('is-active', value)
    nav.setAttribute('aria-pressed', String(value))
    sessionsNav.classList.toggle('is-active', !value)
    if (value) sessionsNav.removeAttribute('aria-current')
    else sessionsNav.setAttribute('aria-current', 'page')
    sidebar.hidden = !value
    document.getElementById('projects').hidden = value
    page.hidden = !value
    document.body.classList.toggle('task-mode', value)
    if (value) {
      document.getElementById('issuePage').hidden = true
      renderAll()
      void refresh()
    } else {
      pendingOpen = null
      renderLinkBar()
    }
  }

  function resetSyncState() {
    syncGeneration++
    loadedRevision = -1
    listLoadedRevision = -1
    refreshFailed = false
    refreshAgain = false
    staleDetailKey = ''
    detailDeliveryStale = false
    readingDetail = false
    detailLoadingFor = ''
    ++detailReadSerial
    ++listReadSerial
    appliedListSerial = listReadSerial
    refreshing = null
  }

  async function loadList(generation = syncGeneration) {
    const revision = lastRevision
    const selection = selected
    const serial = ++listReadSerial
    const result = await request('list')
    if (generation !== syncGeneration || !result) return
    if (serial >= appliedListSerial) {
      appliedListSerial = serial
      data = result
      if (detail?.task) {
        const latestSummary = (result.tasks || []).find(item => item.id === detail.task.id && item.projectId === detail.task.projectId)
        if (latestSummary) {
          const currentTask = detail.task
          const deliveryChanged = latestSummary.status !== currentTask.status
            || latestSummary.updatedAt !== currentTask.updatedAt
            || (latestSummary.branch || '') !== (currentTask.branch || '')
            || (latestSummary.prUrl || '') !== (currentTask.prUrl || '')
          if (deliveryChanged) detailDeliveryStale = true
          const nextQueued = latestSummary.queued === true
          if (nextQueued !== (currentTask.queued === true)) {
            const nextTask = { ...currentTask }
            if (nextQueued) nextTask.queued = true
            else delete nextTask.queued
            detail = { ...detail, task: nextTask }
          }
        }
      }
      if (revision !== undefined && revision >= listLoadedRevision) listLoadedRevision = revision
      syncPreparingStates(result.tasks)
      trackStatusTransitions(result.tasks)
      refreshFailed = false
    }
    let detailSynced = true
    if (selection && selected === selection && form !== 'new' && form !== 'config') {
      detailSynced = await readSelectedDetail(selection, generation)
    }
    if (generation !== syncGeneration) return
    if (detailSynced) {
      if (revision !== undefined && revision >= loadedRevision) loadedRevision = revision
      if (lastRevision !== loadedRevision) refreshAgain = true
    }
  }

  function scheduleQueuedRefresh() {
    if (!refreshAgain || !enabled) return
    refreshAgain = false
    void refresh()
  }

  function canStartAction(action, input = {}) {
    if (action === 'sync') return !syncing
    if (action === 'create') return !creating
    if (action === 'configure') return !configuring && !loggingIn
    if (action === 'login') return !loggingIn && !configuring
    if (action === 'comment') return !isTaskCommentWriteActive(input.taskId)
    if (action === 'retryComment') return !isTaskCommentWriteActive(input.taskId) && !isRetryingComment(input.taskId, input.commentId)
    if (action === 'dispatch') {
      if (dispatchingTaskIds.has(input.taskId)) return false
      const match = (detail?.task?.id === input.taskId && (!input.projectId || detail.task.projectId === input.projectId) ? detail.task : null)
        || (data.tasks || []).find(item => item.id === input.taskId && (!input.projectId || item.projectId === input.projectId))
      return !isPreparing(match)
    }
    if (action === 'retry') return !retryingTaskIds.has(input.taskId)
    if (action === 'cancel') return !cancellingTaskIds.has(input.taskId)
    if (action === 'approve') {
      if (approvingTaskIds.has(input.taskId)) return false
      if (detail?.task?.id === input.taskId && (!input.projectId || detail.task.projectId === input.projectId) && isApproveLockedForDetail()) return false
      return true
    }
    return true
  }

  function setActionFlag(action, input, value) {
    if (action === 'sync') syncing = value
    else if (action === 'create') creating = value
    else if (action === 'configure') configuring = value
    else if (action === 'login') loggingIn = value
    else if (action === 'comment') setMember(postingCommentTaskIds, input.taskId, value)
    else if (action === 'retryComment') setRetryingComment(input.taskId, input.commentId, value)
    else if (action === 'dispatch') setMember(dispatchingTaskIds, input.taskId, value)
    else if (action === 'retry') setMember(retryingTaskIds, input.taskId, value)
    else if (action === 'cancel') setMember(cancellingTaskIds, input.taskId, value)
    else if (action === 'approve') setMember(approvingTaskIds, input.taskId, value)
  }

  async function invoke(action, input = {}) {
    if (!canStartAction(action, input)) return null
    const generation = syncGeneration
    setActionFlag(action, input, true)
    error = ''
    errorCode = ''
    renderAll()
    let listed = false
    let createResult = null
    try {
      const result = await request(action, input)
      if (action === 'create' && result?.task) {
        createResult = result
        newDraft.title = ''
        newDraft.body = ''
        newDraft.provider = ''
        newDraft.model = ''
        newDraft.effort = ''
        if (input.dispatch === true && result.task.status === 'inbox') markPreparingDispatch(result.task.id)
        if (active && form === 'new') pendingOpen = { projectId: input.projectId, taskId: result.task.id }
        try {
          await loadList(generation)
          listed = true
        } catch { /* still navigate directly if user remained on the new task form */ }
        return result
      }
      if (action === 'dispatch') {
        if (result?.task?.status === 'inbox') markPreparingDispatch(input.taskId)
        else if (result?.task) clearPreparingIfSettled(result.task)
      }
      if (action === 'cancel' && result?.task) {
        clearPreparing(input.taskId)
      }
      if (action === 'approve' && input.taskId) {
        if (approvingFormFor === input.taskId) approvingFormFor = ''
        approveDrafts.delete(input.taskId)
      }
      if (['sync', 'dispatch', 'retry', 'cancel', 'comment', 'retryComment', 'approve', 'configure'].includes(action)) {
        await loadList(generation)
        listed = true
      }
      return result
    } catch (cause) {
      if (createResult) return createResult
      errorCode = cause?.code || ''
      const connectionErrors = { GH_NOT_INSTALLED: 'tasks.errorGhMissing', AUTH_REQUIRED: 'tasks.errorAuth', NOT_FOUND: 'tasks.errorNotFound', TIMEOUT: 'tasks.errorTimeout', INVALID_REPOSITORY_URL: 'tasks.errorRepositoryUrl', INVALID_ASSIGNEE: 'tasks.errorAssignee', REMOTE_ERROR: 'tasks.errorRemote' }
      const loginErrors = { GH_NOT_INSTALLED: 'tasks.errorGhMissing', TERMINAL_UNAVAILABLE: 'tasks.errorTerminal' }
      error = action === 'configure' && connectionErrors[errorCode] ? t(connectionErrors[errorCode])
        : action === 'login' && loginErrors[errorCode] ? t(loginErrors[errorCode])
          : cause?.message || String(cause)
      if (action === 'comment' || action === 'retryComment') {
        try { await loadList(generation); listed = true } catch { /* keep the original action error */ }
      }
      return null
    } finally {
      setActionFlag(action, input, false)
      renderAll()
      if (generation === syncGeneration && listed && lastRevision === loadedRevision) refreshAgain = false
      scheduleQueuedRefresh()
    }
  }
  async function refresh() {
    if (!enabled) return
    if (refreshing) { refreshAgain = true; return refreshing }
    const generation = syncGeneration
    if (!form && !creating && !configuring && !loggingIn && !isCommentWriteActive()) error = ''
    renderSidebar()
    const promise = (async () => {
      try {
        await loadList(generation)
      } catch (cause) {
        if (generation === syncGeneration) {
          refreshFailed = true
          if (!error) error = cause?.message || String(cause)
        }
      } finally {
        if (generation === syncGeneration) {
          refreshing = null
          if (enabled && (form === 'new' || form === 'config') && !pendingOpen && !creating && !configuring) {
            railBadge()
            renderSidebar()
            renderLinkBar()
            nav.hidden = !enabled
          } else {
            renderAll()
          }
          scheduleQueuedRefresh()
        }
      }
    })()
    refreshing = promise
    return promise
  }
  async function read(projectId, taskId, { openApprove = false } = {}) {
    closeDrawer()
    const generation = syncGeneration
    const selection = { projectId, id: taskId }
    const key = replyKey(selection)
    if (toastItem?.taskId === taskId && toastItem?.projectId === projectId) dismissToast(true)
    if (replyDraftFor !== key) {
      replyDraft = ''
      replyDraftFor = key
    }
    selected = selection
    pendingOpen = null
    const serial = ++detailReadSerial
    form = ''
    configProject = ''
    if (approvingFormFor !== taskId) approvingFormFor = ''
    detail = null
    detailDeliveryStale = false
    readingDetail = true
    detailLoadingFor = key
    detailLoadingSerial = serial
    staleDetailKey = ''
    error = ''
    errorCode = ''
    renderAll()
    let shouldReread = false
    try {
      const result = await request('read', { projectId, taskId })
      if (generation !== syncGeneration) return
      if (selected === selection && serial === detailReadSerial && result) {
        if (staleDetailKey === key) {
          shouldReread = true
        } else {
          detail = result
          detailDeliveryStale = false
          if (result.task) clearPreparingIfSettled(result.task)
          if (openApprove && result.task?.status === 'in_review' && result.task?.branch && !result.task?.prUrl) {
            approvingFormFor = result.task.id
            if (!approveDrafts.has(result.task.id)) {
              approveDrafts.set(result.task.id, { title: result.task.title || '', base: result.delivery?.defaultBase || '' })
            }
          }
        }
      }
    } catch (cause) {
      if (generation !== syncGeneration) return
      if (selected === selection && serial === detailReadSerial) {
        if (staleDetailKey === key) {
          shouldReread = true
        } else {
          errorCode = cause?.code || ''
          error = cause?.message || String(cause)
        }
      }
    } finally {
      if (generation === syncGeneration && detailLoadingSerial === serial) {
        readingDetail = false
        detailLoadingFor = ''
      }
      if (generation === syncGeneration && selected === selection && serial === detailReadSerial) {
        if (shouldReread || staleDetailKey === key) {
          staleDetailKey = ''
          if (form !== 'new' && form !== 'config') {
            void readSelectedDetail(selection, generation, {
              showLoading: !detail?.task,
              openApprove,
              settleRevision: listLoadedRevision,
            })
            return
          }
        }
        renderAll()
      }
    }
  }
  async function refreshSelectedDetail() {
    return readSelectedDetail(selected, syncGeneration)
  }
  async function readSelectedDetail(selection, generation = syncGeneration, { showLoading = false, openApprove = false, settleRevision } = {}) {
    if (!selection || form === 'new' || form === 'config') return true
    const key = replyKey(selection)
    if (readingDetail && detailLoadingFor === key) {
      staleDetailKey = key
      return false
    }
    if (staleDetailKey === key) staleDetailKey = ''
    const serial = ++detailReadSerial
    if (showLoading) {
      readingDetail = true
      detailLoadingFor = key
      detailLoadingSerial = serial
    }
    let shouldReread = false
    try {
      const latest = await request('read', { projectId: selection.projectId, taskId: selection.id })
      if (generation !== syncGeneration) return false
      if (selected === selection && serial === detailReadSerial && form !== 'new' && form !== 'config' && latest?.task?.id === selection.id) {
        if (staleDetailKey === key) {
          shouldReread = true
        } else {
          detail = latest
          detailDeliveryStale = false
          clearPreparingIfSettled(latest.task)
          if (openApprove && latest.task?.status === 'in_review' && latest.task?.branch && !latest.task?.prUrl) {
            approvingFormFor = latest.task.id
            if (!approveDrafts.has(latest.task.id)) {
              approveDrafts.set(latest.task.id, { title: latest.task.title || '', base: latest.delivery?.defaultBase || '' })
            }
          }
          if (settleRevision !== undefined && settleRevision === listLoadedRevision && settleRevision > loadedRevision) {
            loadedRevision = settleRevision
          }
          renderAll()
        }
      }
      return !shouldReread
    } catch (cause) {
      if (generation !== syncGeneration) return false
      if (selected === selection && serial === detailReadSerial && staleDetailKey === key) {
        shouldReread = true
        return false
      }
      refreshFailed = true
      if (selected === selection && serial === detailReadSerial) {
        if (!detail?.task || !error) {
          errorCode = cause?.code || ''
          error = cause?.message || String(cause)
        }
        renderAll()
      }
      return false
    } finally {
      if (generation === syncGeneration && showLoading && detailLoadingSerial === serial) {
        readingDetail = false
        detailLoadingFor = ''
      }
      if (generation === syncGeneration && selected === selection && serial === detailReadSerial) {
        if (shouldReread || staleDetailKey === key) {
          staleDetailKey = ''
          if (form !== 'new' && form !== 'config') {
            void readSelectedDetail(selection, generation, {
              showLoading: !detail?.task,
              openApprove,
              settleRevision: listLoadedRevision,
            })
            return
          }
        }
        if (showLoading) renderAll()
      }
    }
  }
  function updateScopeCounts() {
    const allTasks = data.tasks || []
    const openCount = allTasks.filter(task => !done(task.status)).length
    const doneCount = allTasks.filter(task => done(task.status)).length
    const openBadge = openScope.querySelector('.task-scope-count')
    const doneBadge = doneScope.querySelector('.task-scope-count')
    if (openBadge) openBadge.textContent = String(openCount)
    if (doneBadge) doneBadge.textContent = String(doneCount)
  }
  function railBadge() { nav.querySelector('i').hidden = !(data.tasks || []).some(task => ['needs_human', 'in_review'].includes(task.status)) }
  function renderSidebar() {
    if (!active) return
    updateScopeCounts()
    syncBtn.classList.toggle('is-syncing', syncing)
    syncBtn.disabled = syncing
    const fragment = document.createDocumentFragment(), projects = workspace.view().state.projects
    for (const project of projects) {
      if (project.scratch) continue
      const tasks = taskList().filter(task => task.projectId === project.id)
      const header = node('div', '', 'task-project-row')
      const autoOn = !!taskConfig(project.id)?.autoDispatch
      const autoDot = node('span', '', 'task-auto-dot' + (autoOn ? ' is-on' : ' is-off'))
      autoDot.setAttribute('aria-hidden', 'true')
      autoDot.title = autoOn ? t('tasks.autoDispatch') : t('tasks.connectionHeading')
      const name = node('strong', project.name, 'truncate')
      const actions = node('div', '', 'task-project-actions')
      actions.append(
        iconButton('task-plus-icon', t('tasks.new'), () => {
          closeDrawer()
          ++detailReadSerial
          ++configReadSerial
          pendingOpen = null
          readingDetail = false
          detailLoadingFor = ''
          staleDetailKey = ''
          approvingFormFor = ''
          form = 'new'
          selected = null
          configProject = project.id
          error = ''
          errorCode = ''
          renderAll()
        }, 'tool-icon task-row-action'),
        iconButton('task-sliders-icon', t('tasks.connectionHeading'), () => openConfig(project.id), 'tool-icon task-row-action')
      )
      header.append(autoDot, name, actions)
      fragment.append(header)
      if (!tasks.length) { fragment.append(node('p', t('tasks.projectEmpty'), 'task-empty-small')); continue }
      for (const task of tasks) {
        const row = button('', () => read(task.projectId, task.id), 'task-list-row' + (selected?.id === task.id ? ' is-selected' : ''))
        const body = node('span', '', 'task-row-body')
        const title = node('span', task.title, 'task-row-title')
        const meta = node('span', '', 'task-row-meta')
        meta.append(node('span', formatNum(task.number), 'task-number'), node('small', t(statusKey[task.status] || 'tasks.status.inbox'), 'task-row-status'))
        body.append(title, meta)
        row.append(node('span', '', 'task-dot ' + task.status), body)
        row.setAttribute('role', 'listitem')
        fragment.append(row)
      }
    }
    if (!fragment.childElementCount) fragment.append(node('p', t('tasks.empty'), 'task-empty'))
    groups.replaceChildren(fragment); railBadge()
  }
  const field = (label, control, extraClass = '') => {
    const wrap = node('label', '', 'task-field' + (extraClass ? ' ' + extraClass : ''))
    wrap.append(node('span', label), control)
    return wrap
  }
  function sheetHeader(crumbNodes, actionNodes = [], extraClass = '') {
    const top = node('header', '', 'task-sheet-head' + (extraClass ? ' ' + extraClass : ''))
    const crumb = node('div', '', 'task-sheet-crumb')
    crumb.append(...crumbNodes)
    top.append(menuButton(), crumb)
    if (actionNodes.length) {
      const actions = node('div', '', 'task-sheet-actions')
      actions.append(...actionNodes)
      top.append(actions)
    }
    return top
  }
  function renderEmptyState(message, showNew = true) {
    const wrap = node('div', '', 'task-content')
    wrap.append(sheetHeader([node('span', t('tasks.nav'), 'task-crumb-project')], [], 'task-empty-bar'))
    const box = node('div', '', 'task-empty-state')
    const tile = node('div', '', 'task-empty-icon')
    tile.append(icon('task-empty-icon'))
    box.append(tile, node('strong', message || t('tasks.chooseTask')), node('p', t('tasks.empty')))
    if (showNew) {
      const cta = button(t('tasks.new'), () => { form = 'new'; selected = null; configProject = workspace.view().project?.id || ''; renderAll() }, 'cf-btn is-sm is-primary')
      box.append(cta)
    }
    wrap.append(box)
    return wrap
  }
  function defaultHintText(projectId) {
    const cfg = taskConfig(projectId)
    if (cfg?.defaultProvider) {
      const info = workspace.view().state.providers?.[cfg.defaultProvider]
      const parts = [providerDisplayName(cfg.defaultProvider, info)]
      if (cfg.defaultModel) {
        const model = info?.models?.find(item => item.id === cfg.defaultModel)
        parts.push(model?.name || cfg.defaultModel)
      }
      if (driverOf(cfg.defaultProvider) === 'codex' && cfg.defaultModel && cfg.defaultEffort) {
        parts.push(effortLabel(cfg.defaultEffort))
      }
      return t('tasks.defaultHintConfigured', { value: parts.join(' · ') })
    }
    return t('tasks.defaultHintRecent')
  }
  function createExecutionModelPicker({
    projectId = '',
    value = {},
    providerEmptyLabel,
    layout = 'inline',
    role = '',
    preserveSaved = false,
    disabled = false,
    onChange = () => {},
  }) {
    let currentProjectId = projectId
    let current = normalizeExecutionDraft(value)
    const root = node('div', '', layout === 'grid' ? 'task-model-grid' : 'task-model-controls')
    if (role) root.dataset.taskModelPicker = role

    const selectClass = layout === 'grid' ? '' : 'task-model-select'
    const providerSelect = node('select', '', selectClass)
    const modelSelect = node('select', '', selectClass)
    const effortSelect = node('select', '', selectClass)
    providerSelect.dataset.field = 'provider'
    modelSelect.dataset.field = 'model'
    effortSelect.dataset.field = 'effort'
    const providerAria = layout === 'grid' ? t('tasks.defaultProvider') : t('tasks.executionModel')
    providerSelect.setAttribute('aria-label', providerAria)
    modelSelect.setAttribute('aria-label', t('tasks.defaultModel'))
    effortSelect.setAttribute('aria-label', t('tasks.defaultEffortLabel'))

    const wrapSlot = (labelText, control, fieldName) => {
      if (layout === 'grid') {
        const wrap = field(labelText, control, 'task-model-slot')
        wrap.dataset.slot = fieldName
        return wrap
      }
      const wrap = node('span', '', 'task-model-slot')
      wrap.dataset.slot = fieldName
      wrap.append(control)
      return wrap
    }
    const providerSlot = wrapSlot(t('tasks.defaultProvider'), providerSelect, 'provider')
    const modelSlot = wrapSlot(t('tasks.defaultModel'), modelSelect, 'model')
    const effortSlot = wrapSlot(t('tasks.defaultEffortLabel'), effortSelect, 'effort')
    root.append(providerSlot, modelSlot, effortSlot)

    function sync(notify = false) {
      const providersMap = workspace.view().state.providers || {}
      const availableIds = Object.keys(providersMap).filter(id => isProviderAvailable(providersMap[id], currentProjectId))
      let changed = false

      if (current.provider && !availableIds.includes(current.provider) && !preserveSaved) {
        current = { provider: '', model: '', effort: '' }
        changed = true
      }

      providerSelect.replaceChildren(new Option(providerEmptyLabel, ''))
      for (const id of availableIds) {
        providerSelect.append(new Option(providerDisplayName(id, providersMap[id]), id))
      }
      if (preserveSaved && current.provider && !availableIds.includes(current.provider)) {
        const info = providersMap[current.provider]
        providerSelect.append(new Option(`${providerDisplayName(current.provider, info)} · ${t('tasks.modelUnavailable')}`, current.provider))
      }
      providerSelect.value = current.provider
      providerSelect.disabled = disabled
      providerSelect.title = current.provider ? providerDisplayName(current.provider, providersMap[current.provider]) : defaultHintText(currentProjectId)

      const info = current.provider ? providersMap[current.provider] : null
      const models = Array.isArray(info?.models) ? info.models.filter(item => item && item.id && !item.hidden) : []
      if (current.model && !models.some(item => item.id === current.model) && !preserveSaved) {
        current.model = ''
        current.effort = ''
        changed = true
      }
      const showModel = Boolean(current.provider)
      modelSelect.replaceChildren(new Option(t('tasks.providerDefaultModel'), ''))
      if (showModel) {
        for (const item of models) modelSelect.append(new Option(item.name || item.id, item.id))
        if (preserveSaved && current.model && !models.some(item => item.id === current.model)) {
          const label = models.length ? `${current.model} · ${t('tasks.modelUnavailable')}` : current.model
          modelSelect.append(new Option(label, current.model))
        }
      }
      modelSelect.value = showModel ? current.model : ''
      modelSelect.disabled = disabled || !showModel
      modelSlot.hidden = !showModel

      const driver = current.provider ? (info?.driver || driverOf(current.provider)) : ''
      const showEffort = Boolean(showModel && driver === 'codex' && current.model)
      const modelItem = models.find(item => item.id === current.model)
      const declared = Array.isArray(modelItem?.efforts) ? modelItem.efforts.filter(item => typeof item === 'string' && item) : []
      const efforts = declared.length ? [...declared] : [...DEFAULT_EFFORTS]
      if (modelItem?.defaultEffort && !efforts.includes(modelItem.defaultEffort)) efforts.push(modelItem.defaultEffort)
      if ((!showEffort && current.effort) || (showEffort && current.effort && !efforts.includes(current.effort) && !preserveSaved)) {
        current.effort = ''
        changed = true
      }
      effortSelect.replaceChildren(new Option(t('tasks.defaultEffort'), ''))
      if (showEffort) {
        for (const level of efforts) effortSelect.append(new Option(effortLabel(level), level))
        if (preserveSaved && current.effort && !efforts.includes(current.effort)) {
          effortSelect.append(new Option(`${effortLabel(current.effort)} · ${t('tasks.modelUnavailable')}`, current.effort))
        }
      }
      effortSelect.value = showEffort ? current.effort : ''
      effortSelect.disabled = disabled || !showEffort
      effortSlot.hidden = !showEffort

      if (notify && changed) onChange({ ...current })
    }

    providerSelect.addEventListener('change', () => {
      current = { provider: providerSelect.value, model: '', effort: '' }
      sync(false)
      onChange({ ...current })
    })
    modelSelect.addEventListener('change', () => {
      current = { provider: current.provider, model: modelSelect.value, effort: '' }
      sync(false)
      onChange({ ...current })
    })
    effortSelect.addEventListener('change', () => {
      current = { provider: current.provider, model: current.model, effort: effortSelect.value }
      onChange({ ...current })
    })

    sync(true)
    return {
      element: root,
      setProject(nextProjectId) {
        currentProjectId = nextProjectId || ''
        sync(true)
      },
    }
  }
  function selectProject(value = '') { const select = node('select'); select.required = true; select.append(new Option(t('tasks.chooseProject'), '')); for (const project of workspace.view().state.projects.filter(p => !p.scratch)) select.append(new Option(project.name, project.id)); select.value = value; return select }
  function renderNew() {
    const effectiveProjectId = newDraft.projectId || configProject
    const project = taskProject(effectiveProjectId), wrap = node('div', '', 'task-content task-form')
    const top = sheetHeader(
      [node('span', t('tasks.newTitle'), 'task-crumb-project')],
      detail?.task ? [button(t('tasks.cancel'), () => { form = ''; renderAll() }, 'cf-btn is-sm is-ghost')] : []
    )
    const bodyWrap = node('div', '', 'task-form-body')
    const header = node('div', '', 'task-form-header')
    header.append(node('div', t('tasks.newTitle'), 'task-eyebrow'), node('h1', t('tasks.createHeading')))
    const card = node('div', '', 'task-form-card')
    const p = selectProject(effectiveProjectId), title = node('input'), body = node('textarea'); title.maxLength = 200; body.rows = 8; body.placeholder = t('tasks.bodyHint'); title.value = newDraft.title; body.value = newDraft.body
    p.disabled = creating
    title.disabled = creating
    body.disabled = creating
    title.addEventListener('input', () => { newDraft.title = title.value }); body.addEventListener('input', () => { newDraft.body = body.value })
    card.append(field(t('tasks.project'), p), field(t('tasks.title'), title), field(t('tasks.description'), body))
    const dispatch = node('input'); dispatch.type = 'checkbox'; dispatch.checked = newDraft.dispatch; dispatch.disabled = creating
    const check = node('label', '', 'task-check'); check.append(dispatch, node('span', t('tasks.createAndDispatch')))
    const modelSection = node('div', '', 'task-new-model')
    modelSection.dataset.taskModelBar = 'new'
    modelSection.hidden = !newDraft.dispatch
    const modelRow = node('div', '', 'task-model-inline')
    const modelHint = node('p', defaultHintText(effectiveProjectId), 'task-model-hint')
    const modelPicker = createExecutionModelPicker({
      projectId: effectiveProjectId,
      value: { provider: newDraft.provider, model: newDraft.model, effort: newDraft.effort },
      providerEmptyLabel: t('tasks.followProjectDefault'),
      layout: 'inline',
      role: 'new',
      disabled: creating,
      onChange: next => {
        newDraft.provider = next.provider
        newDraft.model = next.model
        newDraft.effort = next.effort
      },
    })
    modelRow.append(node('span', t('tasks.executionModel'), 'task-model-label'), modelPicker.element)
    modelSection.append(modelRow, modelHint)
    dispatch.addEventListener('change', () => {
      newDraft.dispatch = dispatch.checked
      modelSection.hidden = !dispatch.checked
    })
    p.addEventListener('change', () => {
      newDraft.projectId = p.value
      modelHint.textContent = defaultHintText(p.value)
      modelPicker.setProject(p.value)
    })
    card.append(check, modelSection)
    const actions = node('div', '', 'task-form-actions')
    actions.append(actionButton(t('tasks.create'), async () => {
      if (creating || !p.value || !title.value.trim()) return
      const projectId = p.value
      const shouldDispatch = dispatch.checked
      const payload = {
        projectId,
        title: title.value.trim(),
        body: body.value,
        dispatch: shouldDispatch,
        ...(shouldDispatch ? executionOverridePayload(newDraft) : {}),
      }
      const result = await invoke('create', payload)
      if (result?.task && active && form === 'new') {
        void read(projectId, result.task.id)
      } else if (pendingOpen?.taskId === result?.task?.id) {
        pendingOpen = null
      }
    }, 'cf-btn is-primary', { loading: creating, loadingLabel: t('tasks.creating') }))
    bodyWrap.append(header, card)
    if (project?.unavailable) bodyWrap.append(node('p', t('tasks.projectUnavailable'), 'task-error'))
    if (error) bodyWrap.append(node('p', error, 'task-error'))
    bodyWrap.append(actions)
    wrap.append(top, bodyWrap)
    return wrap
  }
  const repositoryUrl = config => {
    if (typeof config?.repositoryUrl === 'string' && config.repositoryUrl) return config.repositoryUrl
    if (!config?.remoteRef) return ''
    const host = config.remoteHost || (config.adapter === 'github' ? 'github.com' : '')
    return host ? `https://${host}/${String(config.remoteRef).replace(/^\/+/, '').replace(/\.git$/, '')}` : ''
  }
  const adapterLabel = value => value === 'github' ? 'GitHub' : value
  async function openConfig(projectId) {
    environment?.close()
    environment = null
    closeDrawer()
    ++detailReadSerial
    pendingOpen = null
    readingDetail = false
    detailLoadingFor = ''
    staleDetailKey = ''
    approvingFormFor = ''
    const serial = ++configReadSerial
    configProject = projectId
    selected = null
    detail = null
    error = ''
    errorCode = ''
    configDraft = { adapter: '', repositoryUrl: '', assignee: '', defaultBranch: '', autoDispatch: false, defaultProvider: '', defaultModel: '', defaultEffort: '', editingRepository: false, connected: null, detecting: true, detections: [] }
    form = 'config'
    renderAll()
    try {
      const detected = await request('detect', { projectId })
      if (serial !== configReadSerial || form !== 'config' || configProject !== projectId) return
      const saved = taskConfig(projectId)
      const detections = Array.isArray(detected?.detections) ? detected.detections : []
      const detectedMatch = (saved.adapter && detections.find(item => item.adapter === saved.adapter && item.remoteRef)) || detections.find(item => item.remoteRef) || detections[0] || {}
      const match = saved.adapter ? { ...detectedMatch, ...saved, adapter: saved.adapter } : detectedMatch
      const options = [...new Set([...detections.map(item => item.adapter), saved.adapter].filter(value => typeof value === 'string' && value))]
      const adapter = match.adapter || options[0] || ''
      const savedUrl = repositoryUrl(saved)
      const detectedUrl = repositoryUrl(match)
      const url = savedUrl || detectedUrl
      const config = { ...match, ...saved, adapter, repositoryUrl: url, autoDispatch: saved.autoDispatch ?? false }
      detail = { config }
      const savedExec = normalizeExecutionDraft({ provider: saved.defaultProvider, model: saved.defaultModel, effort: saved.defaultEffort })
      configDraft = {
        adapter, repositoryUrl: url, assignee: saved.assignee || '', defaultBranch: saved.defaultBranch || '',
        autoDispatch: !!saved.autoDispatch, defaultProvider: savedExec.provider, defaultModel: savedExec.model, defaultEffort: savedExec.effort,
        editingRepository: !url, detecting: false, detections: options,
        existing: !!savedUrl || !!saved.remoteRef, connected: saved.authenticatedUser ? saved : null,
      }
      if (detected.environment) environment = connectionEnvironment({
        request, projectId, initial: detected.environment, draft: configDraft,
        current: () => active && enabled && serial === configReadSerial && form === 'config' && configProject === projectId,
        login: loginGitHub,
        verified(result) {
          configDraft.connected = result
          errorCode = ''
          error = ''
          renderAll()
        },
      })
    } catch (cause) {
      if (serial !== configReadSerial || form !== 'config' || configProject !== projectId) return
      configDraft.detecting = false
      errorCode = cause?.code || ''
      error = cause?.message || String(cause)
    }
    renderAll()
  }
  async function loginGitHub() {
    const serial = configReadSerial, url = configDraft.repositoryUrl.trim()
    if (!url || loggingIn || configuring) return
    const result = await invoke('login', { projectId: configProject, adapter: configDraft.adapter, repositoryUrl: url })
    if (serial !== configReadSerial || form !== 'config' || url !== configDraft.repositoryUrl.trim()) return
    if (result?.started) {
      if (environment) environment.loginStarted()
      else { error = t('tasks.loginStarted'); errorCode = ''; renderAll() }
    }
  }
  function renderConfig() {
    const project = taskProject(configProject), config = detail?.config || {}, wrap = node('div', '', 'task-content task-form')
    const top = sheetHeader(
      [node('span', project?.name || '', 'task-crumb-project'), node('span', '/', 'task-crumb-sep'), node('span', t('tasks.connectionHeading'), 'task-crumb-num')],
      [button(t('tasks.cancel'), () => { ++configReadSerial; form = ''; error = ''; renderAll() }, 'cf-btn is-sm is-ghost')]
    )
    const bodyWrap = node('div', '', 'task-form-body')
    const card = node('div', '', 'task-form-card task-connection-card')
    let submitControl
    const options = configDraft.detections || []
    const adapter = node('select')
    adapter.append(new Option(t('tasks.chooseAdapter'), ''))
    for (const value of options) adapter.append(new Option(adapterLabel(value), value))
    adapter.value = configDraft.adapter || ''
    adapter.disabled = configDraft.detecting || configuring || options.length <= 1
    adapter.addEventListener('change', () => {
      if (adapter.value !== configDraft.adapter) {
        configDraft.adapter = adapter.value
        environment?.reset()
        configDraft.assignee = ''
        configDraft.defaultBranch = ''
        configDraft.repositoryUrl = ''
        configDraft.existing = false
        configDraft.editingRepository = true
        configDraft.connected = null
        error = ''
        renderAll()
      }
    })
    card.append(field(t('tasks.taskPlatform'), adapter))
    if (configDraft.detecting) card.append(node('p', t('tasks.detectingRepository'), 'task-muted'))
    else if (!options.length) {
      const retry = button(t('tasks.retryDetect'), () => { void openConfig(configProject) }, 'cf-btn is-sm is-ghost')
      retry.disabled = configuring || loggingIn
      card.append(node('p', t('tasks.noAdapterFound'), 'task-muted'), retry)
    }
    if (!configDraft.detecting && options.length && configDraft.repositoryUrl && !configDraft.editingRepository) {
      const summary = node('div', '', 'task-repository-summary')
      summary.append(node('strong', adapterLabel(configDraft.adapter)), node('span', configDraft.repositoryUrl, 'truncate'))
      const changeBtn = button(t('tasks.changeRepository'), () => {
        environment?.reset()
        configDraft.editingRepository = true
        configDraft.repositoryUrl = ''
        configDraft.assignee = ''
        configDraft.defaultBranch = ''
        configDraft.connected = null
        error = ''
        renderAll()
      }, 'cf-btn is-sm is-ghost')
      changeBtn.disabled = configuring || loggingIn
      summary.append(changeBtn)
      card.append(summary)
    } else if (!configDraft.detecting && options.length) {
      const url = node('input')
      url.type = 'url'; url.inputMode = 'url'; url.autocomplete = 'url'; url.value = configDraft.repositoryUrl; url.className = 'task-repository-url'
      url.disabled = configuring
      if (errorCode === 'INVALID_REPOSITORY_URL') url.setAttribute('aria-invalid', 'true')
      url.placeholder = configDraft.adapter === 'github' ? t('tasks.repositoryUrlExample') : t('tasks.repositoryUrlPlaceholder')
      url.addEventListener('input', () => {
        configDraft.repositoryUrl = url.value
        configDraft.connected = null
        environment?.reset()
        if (errorCode === 'INVALID_REPOSITORY_URL') { errorCode = ''; error = '' }
        if (submitControl) submitControl.disabled = configuring || loggingIn || !adapter.value || !url.value.trim()
      })
      card.append(field(t('tasks.repositoryUrl'), url))
    }
    if (environment && configDraft.adapter === 'github') {
      const region = node('section', '', 'task-env')
      region.setAttribute('aria-live', 'polite')
      environment.mount(region, errorCode, wrap)
      card.append(region)
    }
    const advanced = node('details', '', 'task-connection-advanced')
    advanced.append(node('summary', t('tasks.advancedSettings')))
    const assignee = node('input'); assignee.value = configDraft.assignee; assignee.autocomplete = 'username'; assignee.className = 'task-assignee-input'; assignee.placeholder = t('tasks.assigneePlaceholder'); assignee.disabled = configuring
    if (errorCode === 'INVALID_ASSIGNEE') assignee.setAttribute('aria-invalid', 'true')
    const defaultBranch = node('input'); defaultBranch.value = configDraft.defaultBranch; defaultBranch.disabled = configuring
    assignee.addEventListener('input', () => {
      configDraft.assignee = assignee.value
      if (errorCode === 'INVALID_ASSIGNEE') { errorCode = ''; error = ''; assignee.removeAttribute('aria-invalid') }
    })
    defaultBranch.addEventListener('input', () => { configDraft.defaultBranch = defaultBranch.value })
    const configModelPicker = createExecutionModelPicker({
      projectId: configProject,
      value: { provider: configDraft.defaultProvider, model: configDraft.defaultModel, effort: configDraft.defaultEffort },
      providerEmptyLabel: t('tasks.followRecentSession'),
      layout: 'grid',
      role: 'config',
      preserveSaved: true,
      disabled: configDraft.detecting || configuring,
      onChange: next => {
        configDraft.defaultProvider = next.provider
        configDraft.defaultModel = next.model
        configDraft.defaultEffort = next.effort
      },
    })
    advanced.append(field(t('tasks.assignee'), assignee), field(t('tasks.defaultBranch'), defaultBranch), configModelPicker.element)
    card.append(advanced)
    const auto = node('input'); auto.type = 'checkbox'; auto.checked = !!configDraft.autoDispatch; auto.disabled = configDraft.detecting || configuring
    auto.addEventListener('change', () => { configDraft.autoDispatch = auto.checked })
    const check = node('label', '', 'task-check'); check.append(auto, node('span', t('tasks.autoDispatch'))); card.append(check)
    const connected = configDraft.editingRepository ? configDraft.connected : configDraft.connected || config
    if (connected?.authenticatedUser) card.append(node('p', t('tasks.connectedAs', { user: connected.authenticatedUser }), 'task-muted'))
    if (connected?.defaultBranch) card.append(node('p', t('tasks.connectedBranch', { branch: connected.defaultBranch }), 'task-muted'))
    const actions = node('div', '', 'task-form-actions')
    const isSavingExisting = Boolean(configDraft.existing && !configDraft.editingRepository)
    const saveLabel = isSavingExisting ? t('tasks.saveChanges') : t('tasks.connect')
    submitControl = actionButton(saveLabel, async () => {
      const input = { adapter: adapter.value, autoDispatch: auto.checked }
      const savedExec = normalizeExecutionDraft({ provider: configDraft.defaultProvider, model: configDraft.defaultModel, effort: configDraft.defaultEffort })
      input.defaultProvider = savedExec.provider
      input.defaultModel = savedExec.model
      input.defaultEffort = savedExec.effort
      if (configDraft.repositoryUrl.trim()) input.repositoryUrl = configDraft.repositoryUrl.trim()
      const authenticatedUser = config.authenticatedUser || configDraft.connected?.authenticatedUser
      if (assignee.value.trim() && assignee.value.trim() !== authenticatedUser) input.assignee = assignee.value.trim()
      if (defaultBranch.value.trim()) input.defaultBranch = defaultBranch.value.trim()
      if (!input.adapter || (configDraft.editingRepository && !input.repositoryUrl)) return
      const owner = configProject, currentSerial = configReadSerial
      const result = await invoke('configure', { projectId: owner, config: input })
      if (!result) {
        if (currentSerial !== configReadSerial || configProject !== owner || form !== 'config') return
        if (errorCode === 'INVALID_REPOSITORY_URL') document.querySelector('.task-repository-url')?.focus()
        if (errorCode === 'INVALID_ASSIGNEE') {
          const settings = document.querySelector('.task-connection-advanced')
          if (settings) {
            settings.open = true
            const account = settings.querySelector('.task-assignee-input')
            account?.setAttribute('aria-invalid', 'true')
            account?.focus()
          }
        }
        return
      }
      if (currentSerial !== configReadSerial || configProject !== owner || form !== 'config') return
      const confirmed = result.config || result
      const confirmedExec = normalizeExecutionDraft({ provider: confirmed.defaultProvider, model: confirmed.defaultModel, effort: confirmed.defaultEffort })
      detail = { config: confirmed }
      environment?.reset()
      Object.assign(configDraft, { adapter: confirmed.adapter || input.adapter, repositoryUrl: repositoryUrl(confirmed) || input.repositoryUrl || configDraft.repositoryUrl,
        assignee: confirmed.assignee || '', defaultBranch: confirmed.defaultBranch || '', autoDispatch: !!confirmed.autoDispatch,
        defaultProvider: confirmedExec.provider, defaultModel: confirmedExec.model, defaultEffort: confirmedExec.effort,
        existing: true, editingRepository: false, connected: confirmed })
      error = ''
      errorCode = ''
      renderAll()
    }, 'cf-btn is-primary', {
      loading: configuring,
      loadingLabel: isSavingExisting ? t('tasks.savingChanges') : t('tasks.connecting'),
      disabled: configDraft.detecting || configuring || loggingIn || !adapter.value || (configDraft.editingRepository && !configDraft.repositoryUrl.trim()),
    })
    actions.append(submitControl)
    bodyWrap.append(card)
    if (error && !(environment && errorCode === 'GH_NOT_INSTALLED')) {
      const errorBox = node('div', '', 'task-error')
      errorBox.append(node('p', error))
      if (errorCode === 'AUTH_REQUIRED' && configDraft.adapter === 'github' && configDraft.repositoryUrl.trim()) {
        const login = actionButton(t('tasks.loginGitHub'), loginGitHub, 'cf-btn is-sm is-ghost', { loading: loggingIn, loadingLabel: t('tasks.openingLogin'), disabled: configuring })
        errorBox.append(login)
      }
      bodyWrap.append(errorBox)
    }
    bodyWrap.append(actions)
    wrap.append(top, bodyWrap)
    return wrap
  }
  function renderDelivery(task) {
    const commits = detail.delivery?.commits || []
    const commitCount = detail.delivery?.commitCount ?? commits.length
    const isOpen = commitsOpenFor === task.id
    const delivery = node('section', '', 'task-delivery')
    const topRow = node('div', '', 'task-delivery-row')
    const left = node('div', '', 'task-delivery-left')
    const branch = node('span', '', 'task-branch')
    branch.append(icon('task-branch-icon'), node('span', task.branch || t('tasks.delivery')))
    left.append(branch, node('span', '·', 'task-delivery-sep'), node('span', `${commitCount} ${t('tasks.commits')}`, 'task-delivery-meta'))
    if (detail.delivery?.testSummary) left.append(node('span', detail.delivery.testSummary, 'task-test-summary'))
    topRow.append(left)
    const actions = node('div', '', 'task-delivery-actions')
    if (task.prUrl) {
      const link = node('a', t('tasks.viewPr'), 'task-link')
      link.href = task.prUrl
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      link.append(icon('task-external-icon'))
      actions.append(link)
    }
    if (commits.length) {
      const toggleLabel = t('tasks.commitsToggle')
      const toggle = button(toggleLabel, () => {
        commitsOpenFor = isOpen ? '' : task.id
        renderAll()
      }, 'task-commits-toggle')
      toggle.setAttribute('aria-expanded', String(isOpen))
      toggle.append(icon('task-chevron-icon'))
      actions.append(toggle)
    }
    if (actions.childElementCount) topRow.append(actions)
    delivery.append(topRow)
    if (commits.length) {
      const list = node('div', '', 'task-commits')
      list.hidden = !isOpen
      for (const commit of commits) {
        const row = node('div', '', 'task-commit')
        const rawSha = commit.sha || ''
        const sha = node('code', rawSha.length > 10 ? rawSha.slice(0, 7) : rawSha)
        if (rawSha) sha.title = rawSha
        row.append(sha, node('span', commit.message || commit.title || ''))
        list.append(row)
      }
      delivery.append(list)
    }
    return delivery
  }
  function renderLoadingDetail(selection) {
    const listItem = selection ? (data.tasks || []).find(item => item.id === selection.id && item.projectId === selection.projectId) : null
    const project = taskProject(selection?.projectId || listItem?.projectId || '')
    const wrap = node('div', '', 'task-content task-work-sheet task-detail-loading')
    wrap.setAttribute('aria-busy', 'true')
    const crumbNodes = [node('span', project?.name || t('tasks.nav'), 'task-crumb-project')]
    if (listItem?.number) crumbNodes.push(node('span', '/', 'task-crumb-sep'), node('span', formatNum(listItem.number), 'task-crumb-num'))
    if (listItem?.status) crumbNodes.push(node('span', t(statusKey[listItem.status] || 'tasks.status.inbox'), 'task-status ' + listItem.status))
    const top = sheetHeader(crumbNodes, [])
    const sheetBody = node('div', '', 'task-sheet-body')
    const loadingRow = node('div', '', 'task-loading-status')
    loadingRow.setAttribute('role', 'status')
    loadingRow.append(spinner(), node('span', t('tasks.loadingDetail')))
    sheetBody.append(loadingRow)
    if (listItem?.title) sheetBody.append(node('h1', listItem.title, 'task-sheet-h1'))
    else sheetBody.append(node('div', '', 'task-skeleton task-skeleton-title'))
    const skeletonGroup = node('div', '', 'task-skeleton-group')
    skeletonGroup.append(
      node('div', '', 'task-skeleton task-skeleton-bar'),
      node('div', '', 'task-skeleton task-skeleton-line'),
      node('div', '', 'task-skeleton task-skeleton-line is-med'),
      node('div', '', 'task-skeleton task-skeleton-line is-short')
    )
    sheetBody.append(skeletonGroup)
    wrap.append(top, sheetBody)
    return wrap
  }
  function renderDetail() {
    if (pendingOpen) return renderLoadingDetail({ projectId: pendingOpen.projectId, id: pendingOpen.taskId })
    if (readingDetail && (!detail?.task || detail.task.id !== selected?.id || detail.task.projectId !== selected?.projectId)) {
      return renderLoadingDetail(selected)
    }
    const task = detail?.task; if (!task) return renderEmptyState(error || t('tasks.chooseTask'))
    const project = taskProject(task.projectId), wrap = node('div', '', 'task-content task-work-sheet')
    const crumbNodes = [
      node('span', project?.name || '', 'task-crumb-project'),
      node('span', '/', 'task-crumb-sep'),
      node('span', formatNum(task.number), 'task-crumb-num'),
      node('span', t(statusKey[task.status] || 'tasks.status.inbox'), 'task-status ' + task.status),
    ]
    const taskDispatchKey = replyKey({ projectId: task.projectId, id: task.id })
    const preparing = isPreparing(task)
    const isDispatching = dispatchingTaskIds.has(task.id)
    const isDispatchLocked = isDispatching || preparing
    const isRetrying = retryingTaskIds.has(task.id)
    const isCancelling = cancellingTaskIds.has(task.id)
    const isApproving = approvingTaskIds.has(task.id)
    const approveBlocked = isApproveLockedForDetail()
    const gitMissingBranch = task.status === 'in_review' && !task.prUrl && !task.branch && detail.delivery?.isGit === true
    const actionNodes = []
    const openThread = () => { if (task.threadId) { setActive(false); workspace.select(task.projectId, task.threadId) } }
    const isActiveTurn = task.status === 'running' || (task.status === 'needs_human' && task.activeTurnId)
    if (isActiveTurn) {
      if (task.threadId) actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-primary'))
      actionNodes.push(actionButton(t('tasks.cancel'), () => invoke('cancel', { projectId: task.projectId, taskId: task.id }), 'cf-btn is-sm is-ghost is-danger-hover', {
        loading: isCancelling,
        loadingLabel: t('tasks.cancelling'),
      }))
    } else if (task.status === 'in_review') {
      if (task.threadId) actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-ghost'))
      if (!gitMissingBranch) {
        actionNodes.push(actionButton(task.prUrl ? t('tasks.done') : (task.branch ? t('tasks.approvePr') : t('tasks.closeTask')), async () => {
          if (approveBlocked) return
          if (task.branch) {
            approvingFormFor = task.id
            if (!approveDrafts.has(task.id)) {
              approveDrafts.set(task.id, { title: task.title || '', base: detail.delivery?.defaultBase || '' })
            }
            renderAll()
          } else {
            await invoke('approve', { projectId: task.projectId, taskId: task.id })
          }
        }, 'cf-btn is-sm is-primary', {
          loading: isApproving && !task.branch,
          loadingLabel: t('tasks.closingTask'),
          disabled: isApproving || approveBlocked,
        }))
      }
    } else if (task.status === 'inbox') {
      if (task.threadId) actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-ghost'))
      if (preparing) {
        actionNodes.push(actionButton(t('tasks.cancel'), () => invoke('cancel', { projectId: task.projectId, taskId: task.id }), 'cf-btn is-sm is-ghost is-danger-hover', {
          loading: isCancelling,
          loadingLabel: t('tasks.cancelling'),
        }))
      }
      actionNodes.push(actionButton(t('tasks.dispatch'), async () => {
        if (isDispatchLocked) return
        const result = await invoke('dispatch', {
          projectId: task.projectId,
          taskId: task.id,
          ...executionOverridePayload(dispatchDrafts.get(taskDispatchKey)),
        })
        if (result) dispatchDrafts.delete(taskDispatchKey)
      }, 'cf-btn is-sm is-primary', {
        loading: isDispatchLocked,
        loadingLabel: t('tasks.dispatching'),
        disabled: isDispatchLocked || isCancelling,
      }))
    } else if (task.status === 'failed') {
      if (task.threadId) actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-ghost'))
      actionNodes.push(actionButton(t('tasks.retry'), () => invoke('retry', { projectId: task.projectId, taskId: task.id }), 'cf-btn is-sm is-primary', {
        loading: isRetrying,
        loadingLabel: t('tasks.retrying'),
      }))
    } else if (task.threadId) {
      actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-ghost'))
    }
    const top = sheetHeader(crumbNodes, actionNodes)
    const sheetBody = node('div', '', 'task-sheet-body')
    if (preparing) {
      const banner = node('div', '', 'task-preparing-banner')
      banner.setAttribute('role', 'status')
      banner.append(spinner(), node('span', t('tasks.preparingDispatch')))
      sheetBody.append(banner)
    }
    const lastError = typeof task.lastError === 'string' ? task.lastError.trim() : ''
    if (lastError) {
      const errBanner = node('div', '', 'task-last-error')
      errBanner.setAttribute('role', 'alert')
      errBanner.append(node('strong', t('tasks.lastErrorLabel')), node('span', lastError))
      sheetBody.append(errBanner)
    }
    sheetBody.append(node('h1', task.title, 'task-sheet-h1'))
    if (task.status === 'inbox') {
      const dispatchDraft = dispatchDrafts.get(taskDispatchKey) || { provider: '', model: '', effort: '' }
      const bar = node('div', '', 'task-delivery task-model-bar')
      bar.dataset.taskModelBar = 'dispatch'
      const labelWrap = node('div', '', 'task-model-bar-label')
      const hintText = defaultHintText(task.projectId)
      const hint = node('span', hintText, 'task-model-bar-hint truncate')
      hint.title = hintText
      hint.hidden = Boolean(dispatchDraft.provider)
      labelWrap.append(node('span', t('tasks.executionModel'), 'task-model-label'), hint)
      const dispatchPicker = createExecutionModelPicker({
        projectId: task.projectId,
        value: dispatchDraft,
        providerEmptyLabel: t('tasks.followProjectDefault'),
        layout: 'inline',
        role: 'dispatch',
        disabled: isDispatchLocked || isCancelling,
        onChange: next => {
          hint.hidden = Boolean(next.provider)
          if (!next.provider) dispatchDrafts.delete(taskDispatchKey)
          else dispatchDrafts.set(taskDispatchKey, next)
        },
      })
      bar.append(labelWrap, dispatchPicker.element)
      sheetBody.append(bar)
    }
    if (approveBlocked && (detailDeliveryStale || task.status === 'in_review')) {
      const staleWarn = node('p', currentLocale() === 'en'
        ? 'Task status has changed. Refresh to load the latest delivery details before approving.'
        : '任务状态已更新，请刷新最新交付记录后再验收', 'task-notice is-warn')
      staleWarn.setAttribute('role', 'status')
      staleWarn.dataset.notice = 'stale-delivery'
      sheetBody.append(staleWarn)
    }
    if (gitMissingBranch) {
      const warn = node('p', t('tasks.branchRequiredForPr'), 'task-notice is-warn')
      warn.setAttribute('role', 'status')
      sheetBody.append(warn)
    }
    if ((approvingFormFor === task.id || isApproving) && task.status === 'in_review' && task.branch && !task.prUrl) {
      let currentApproveDraft = approveDrafts.get(task.id)
      if (!currentApproveDraft) {
        currentApproveDraft = { title: task.title || '', base: detail.delivery?.defaultBase || '' }
        approveDrafts.set(task.id, currentApproveDraft)
      }
      const bar = node('div', '', 'task-confirm')
      const titleInput = node('input'); titleInput.value = currentApproveDraft.title; titleInput.disabled = isApproving
      const base = node('input'); base.value = currentApproveDraft.base; base.disabled = isApproving
      titleInput.addEventListener('input', () => { currentApproveDraft.title = titleInput.value })
      base.addEventListener('input', () => { currentApproveDraft.base = base.value })
      const confirmActions = node('div', '', 'task-confirm-actions')
      const cancelApprove = button(t('tasks.cancel'), () => {
        if (approvingFormFor === task.id) approvingFormFor = ''
        approveDrafts.delete(task.id)
        renderAll()
      }, 'cf-btn is-sm is-ghost')
      cancelApprove.disabled = isApproving
      confirmActions.append(
        actionButton(t('tasks.confirm'), () => {
          if (approveBlocked) return
          return invoke('approve', { projectId: task.projectId, taskId: task.id, delivery: { title: titleInput.value, base: base.value } })
        }, 'cf-btn is-sm is-primary', {
          loading: isApproving,
          loadingLabel: t('tasks.approvingPr'),
          disabled: isApproving || approveBlocked,
        }),
        cancelApprove
      )
      bar.append(field(t('tasks.prTitle'), titleInput), field(t('tasks.prBase'), base, 'is-base'), confirmActions)
      sheetBody.append(bar)
    }
    if (task.branch || detail.delivery) sheetBody.append(renderDelivery(task))
    const isPostingComment = postingCommentTaskIds.has(task.id)
    const isTaskCommentBusy = isTaskCommentWriteActive(task.id)
    const messages = node('section', '', 'task-messages')
    const addMessage = (role, author, text, cwd, badge, badgeKind, comment = null) => {
      const item = node('article', '', 'task-message')
      const head = node('header', '', 'task-message-head')
      const authorGroup = node('div', '', 'task-author-group')
      authorGroup.append(
        node('span', author || t(role === 'agent' ? 'tasks.agent' : 'tasks.human'), 'task-author'),
        node('span', t(badge), 'task-role-badge is-' + badgeKind)
      )
      head.append(authorGroup)
      if (comment?.local && ['pending', 'synced', 'failed'].includes(comment.syncState)) {
        const meta = node('div', '', 'task-message-meta')
        const state = node('span', t(`tasks.commentSync.${comment.syncState}`), 'task-comment-sync is-' + comment.syncState)
        state.setAttribute('role', comment.syncState === 'failed' ? 'alert' : 'status')
        meta.append(state)
        if (comment.canRetry === true) {
          const isThisCommentRetrying = isRetryingComment(task.id, comment.id)
          const retry = actionButton(t('tasks.retryComment'), () => invoke('retryComment', {
            projectId: task.projectId, taskId: task.id, commentId: comment.id,
          }), 'cf-btn is-sm is-ghost', {
            loading: isThisCommentRetrying,
            loadingLabel: t('tasks.retrying'),
            disabled: isTaskCommentBusy && !isThisCommentRetrying,
          })
          retry.dataset.action = 'retry-comment'
          retry.dataset.commentId = comment.id
          meta.append(retry)
        }
        head.append(meta)
      }
      const body = node('div', '', 'task-message-body')
      item.append(head, body)
      messages.append(item)
      const renderer = mountMessage(body)
      messageRoots.push(renderer)
      renderer.update({ role: 'user', text: text || '' }, false, cwd)
    }
    const cwd = task.worktreePath || detail.cwd || detail.delivery?.cwd || project?.path
    if (task.body) addMessage('human', task.author, task.body, cwd, 'tasks.issueBody', 'body')
    for (const comment of detail.comments || []) addMessage(comment.role, comment.author, comment.body, cwd, comment.role === 'agent' ? 'tasks.agentBadge' : 'tasks.humanBadge', comment.role === 'agent' ? 'agent' : 'human', comment)
    sheetBody.append(messages)
    if (detail.nextBefore) {
      const generation = syncGeneration, selection = selected, detailSerial = detailReadSerial, cursor = detail.nextBefore
      const olderWrap = node('div', '', 'task-older-wrap')
      const older = button(t('tasks.olderComments'), async () => {
        if (!selection || selected !== selection || detailReadSerial !== detailSerial || olderReadCursor === cursor) return
        const serial = ++olderReadSerial
        olderReadCursor = cursor
        older.disabled = true
        try {
          const prior = await request('read', { projectId: task.projectId, taskId: task.id, before: cursor })
          if (generation === syncGeneration && olderReadSerial === serial && selected === selection && detailReadSerial === detailSerial && prior?.task?.id === task.id && detail?.task?.id === task.id && detail.nextBefore === cursor) {
            detail = { ...prior, comments: [...(prior.comments || []), ...(detail.comments || [])] }
            renderAll()
          }
        } finally {
          if (olderReadSerial === serial) olderReadCursor = ''
        }
      }, 'cf-btn is-sm is-ghost')
      olderWrap.append(older)
      sheetBody.append(olderWrap)
    }
    const taskReplyKey = replyKey({ projectId: task.projectId, id: task.id })
    const replyCard = node('div', '', 'task-reply-card')
    const reply = node('textarea', '', 'task-reply-input'); reply.rows = 3; reply.placeholder = t('tasks.replyHint'); reply.value = replyDraftFor === taskReplyKey ? replyDraft : ''; reply.setAttribute('aria-label', t('tasks.reply')); reply.disabled = isPostingComment
    const submitReply = async () => {
      if (!reply.value.trim() || isTaskCommentBusy) return
      const body = reply.value
      const priorCommentIds = new Set((detail?.comments || []).map(comment => comment.id))
      reply.value = ''
      replyDraft = ''
      const result = await invoke('comment', { projectId: task.projectId, taskId: task.id, body })
      if (!result && replyKey(selected) === taskReplyKey && !detail?.comments?.some(comment => comment.local && !priorCommentIds.has(comment.id) && comment.role === 'human' && comment.body === body) && !replyDraft) {
        replyDraft = body
        replyDraftFor = taskReplyKey
        renderAll()
      }
    }
    const send = actionButton(t('tasks.sendReply'), submitReply, 'cf-btn is-sm is-primary', {
      loading: isPostingComment,
      loadingLabel: t('tasks.sendingReply'),
      disabled: isTaskCommentBusy && !isPostingComment,
    })
    if (!isPostingComment) send.append(icon('task-send-icon'))
    reply.addEventListener('input', () => {
      if (replyKey(selected) === taskReplyKey) {
        replyDraft = reply.value
        replyDraftFor = taskReplyKey
      }
    })
    reply.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        void submitReply()
      }
    })
    const replyFoot = node('div', '', 'task-reply-foot')
    replyFoot.append(node('span', `${t('tasks.reply')} · ${t('tasks.human')}`, 'task-reply-hint'), send)
    replyCard.append(reply, replyFoot)
    sheetBody.append(replyCard)
    if (error) sheetBody.append(node('p', error, 'task-error'))
    wrap.append(top, sheetBody)
    return wrap
  }
  function renderPage() {
    if (!active) return
    for (const root of messageRoots) root.dispose()
    messageRoots = []
    page.replaceChildren()
    if (!enabled) { page.append(renderEmptyState(t('tasks.disabled'), false)); return }
    page.append(pendingOpen ? renderLoadingDetail({ projectId: pendingOpen.projectId, id: pendingOpen.taskId }) : form === 'new' ? renderNew() : form === 'config' ? renderConfig() : renderDetail())
  }
  function renderAll(view) { railBadge(); renderSidebar(); renderPage(); renderLinkBar(view); nav.hidden = !enabled }
  nav.addEventListener('click', () => { if (!nav.hidden) setActive(!active) })
  sessionsNav.addEventListener('click', () => { if (active) setActive(false) })
  document.getElementById('taskNew').addEventListener('click', () => {
    closeDrawer()
    ++detailReadSerial
    ++configReadSerial
    pendingOpen = null
    readingDetail = false
    detailLoadingFor = ''
    staleDetailKey = ''
    approvingFormFor = ''
    form = 'new'
    selected = null
    configProject = workspace.view().project?.id || ''
    error = ''
    errorCode = ''
    renderAll()
  })
  syncBtn.addEventListener('click', () => invoke('sync', { projectId: selected?.projectId || configProject || workspace.view().project?.id }))
  const setScope = value => {
    scope = value
    openScope.classList.toggle('is-active', value === 'open')
    doneScope.classList.toggle('is-active', value === 'done')
    openScope.setAttribute('aria-selected', String(value === 'open'))
    doneScope.setAttribute('aria-selected', String(value === 'done'))
    renderAll()
  }
  openScope.addEventListener('click', () => setScope('open'))
  doneScope.addEventListener('click', () => setScope('done'))
  const refreshIfStale = () => {
    if (!enabled || refreshing || isCommentWriteActive()) return
    if (refreshFailed || (lastRevision !== undefined && lastRevision !== loadedRevision)) {
      void refresh()
    }
  }
  window.addEventListener('focus', refreshIfStale)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') refreshIfStale()
  })
  function sync(view) {
    const next = !!view.state.tasksEnabled
    const revision = view.state.taskRevision ?? view.state.revision
    const hostRestarted = lastRevision !== undefined && revision !== undefined && revision < lastRevision
    const changed = lastRevision !== undefined && revision !== lastRevision
    const localeNow = currentLocale()
    const localeChanged = localeNow !== lastLocale
    lastLocale = localeNow
    lastRevision = revision
    if (enabled !== next) {
      enabled = next
      nav.hidden = !enabled
      resetSyncState()
      if (!enabled) {
        knownStatuses.clear()
        hasLoadedStatuses = false
        clearAllPreparing()
        dismissToast(true)
        pendingOpen = null
        setActive(false)
      } else {
        void refresh()
      }
    } else if (enabled && hostRestarted) {
      resetSyncState()
      void refresh()
    } else if (enabled && changed) {
      if (isCommentWriteActive()) void refreshSelectedDetail()
      else void refresh()
    }
    renderLinkBar(view)
    if (localeChanged && toastItem) renderToastBody()
    if (active) {
      if (localeChanged) renderAll(view)
      else renderSidebar()
    }
  }

  return { sync }
}
