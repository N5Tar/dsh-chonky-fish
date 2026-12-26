import '../components.js'
import { currentLocale, onLocaleChange, syncLocale, t } from '../i18n.js'
import { shortcutLabel } from './algorithms/shortcut.js'
import { createBackgroundView } from './background.js'
import { pruneQuestions, questionCard } from './questions.js'
import { createThreadDetails } from './details/panel.jsx'
import { createIssues } from './issues.jsx'
import { createComposer } from './composer.js'
import { createNewThreadPicker } from './new-thread.js'
import { workspacePath } from './workspace-path.js'
import { createSidebar } from './sidebar.js'
import { createModelPicker } from './model-picker.js'
import { createBranchToolbar } from './branch-toolbar.js'
import { createUsage } from './usage.jsx'
import { createWorkSettings } from './settings.js'
import { createFollowUpControls } from './follow-ups.js'
import { createWorkspace } from './workspace.js'
import { createTasks } from './project/tasks.js'
import { createInspector } from './inspector.jsx'
import { installLinkTooltip } from './link-tooltip.js'
import { createTimeline, element, get, patch, providerLabel, statusLabel } from './timeline.js'

const bridge = window.webkit?.messageHandlers?.work
installLinkTooltip()
document.addEventListener('pointerdown', () => document.documentElement.classList.remove('tab-navigation'), true)
document.addEventListener('keydown', event => {
  if (event.key === 'Tab') document.documentElement.classList.add('tab-navigation')
}, true)
const inspector = createInspector()
const tones = { starting: 'is-accent', running: 'is-accent', waiting: 'is-warn', completed: 'is-ok', failed: 'is-danger', unknown: 'is-warn' }
let lastSelection = window.initialWorkSelection
let lastThread = null, lastApprovals = '', composing = false
const workspace = createWorkspace({
  post: message => bridge.postMessage(message),
  initialSelection: lastSelection,
  prefix: Array.from(crypto.getRandomValues(new Uint32Array(2))).join('-'),
  maxDraftChars: get('draft').maxLength,
  maxTitleChars: __WORK_TITLE_CHARS__,
  changed: render,
})
const timeline = createTimeline(render, workspace.readStep, workspace.readAgent, inspector.close, workspace.history, {
  fork: id => workspace.action('forkThread', id),
  correct: id => workspace.action('correctMessage', id),
  retry(turnId) {
    const { thread, canRetry } = workspace.view()
    if (canRetry && thread.turnId === turnId) workspace.action('retryTurn', { threadId: thread.id, turnId })
  },
  openThread: workspace.openRelatedThread,
  reply: (message, body) => composer.reply(message, body),
  cite: (citation, anchor) => composer.cite(citation, anchor),
  publish: (...args) => issues.publish(...args),
})

const background = createBackgroundView(workspace, timeline)
const followUps = createFollowUpControls(workspace, () => composing, renderControls, () => composer.selection())
const composer = createComposer(workspace, {
  refresh: () => renderControls(workspace.view()), fit: fitDraft, submit: followUps.submit, newSession, reveal: timeline.reveal,
})
const modelPicker = createModelPicker(workspace)
const branchToolbar = createBranchToolbar(workspace, modelPicker)
const details = createThreadDetails(workspace, branchToolbar, timeline)
const sidebar = createSidebar(workspace, { select, newSession, drawer })
const taskRequest = async (action, input = {}) => {
  const reply = await workspace.data({ action, ...input })
  if (!reply) throw new Error(t('tasks.hostClosed'))
  if (reply.ok !== true) {
    const error = new Error(typeof reply.error === 'string' ? reply.error : t('tasks.actionFailed'))
    error.code = reply.code
    throw error
  }
  return reply.data
}
const tasks = createTasks(workspace, taskRequest)
const beforePanel = () => {
  sidebar.close()
  modelPicker.close()
  branchToolbar.close()
  if (document.body.classList.contains('show-nav')) drawer(false)
}
const newThreadPicker = createNewThreadPicker(workspace, beforePanel, newSession)
const settings = createWorkSettings(workspace, beforePanel)
const usage = createUsage(workspace, beforePanel)
const issues = createIssues(workspace, {
  render, drawer, jump: sidebar.reveal,
  beforePage() {
    beforePanel()
    workspace.save()
    timeline.dismissSelection()
  },
})

window.ChonkyFishUI.enhanceAllSelects(document)
// Keep the bell and project heading as the visible, focusable menu buttons.
for (const host of [get('reminder'), document.querySelector('.project-picker')]) {
  host.querySelector('.cf-dropdown-trigger').replaceChildren(...host.querySelectorAll(':scope > span, :scope > svg'))
}

function syncShortcutLabels() {
  const newTip = t('sidebar.newThreadTooltip', {
    newKey: shortcutLabel('⌘N'),
    currentKey: shortcutLabel('⇧⌘N'),
    scratchKey: shortcutLabel('⌥⌘N'),
  })
  get('new').title = newTip
  get('quickNew').title = newTip
  get('toggleDetails').title = t('header.detailsTitle', { key: shortcutLabel('⌘⇧B') })
  get('draftScratch').title = t('draft.startWithoutProjectTitle', { key: shortcutLabel('⌥⌘N') })
  const hint = get('followUpHint')
  if (hint) hint.textContent = t('settings.chat.enterHint', { mod: shortcutLabel('⌘Enter').replace('Enter', '') })
}
onLocaleChange(syncShortcutLabels)

// 定位只交给原生面板，无需工作进程回执。空白草稿落盘后才有可恢复的会话 ID。
function rememberSelection({ ready, project, thread, persisted }) {
  if (!ready || !bridge) return
  const projectId = project?.id ?? null
  const threadId = persisted ? thread.id : null
  if (lastSelection?.projectId === projectId && lastSelection?.threadId === threadId) return
  try {
    bridge.postMessage({ type: 'rememberSelection', projectId, threadId })
    lastSelection = { projectId, threadId }
  } catch { /* 原生面板已关闭时，不影响当前工作记录的显示和保存。 */ }
}

function markVisibleRead() {
  if (document.hidden || !document.hasFocus() || !get('issuePage').hidden ||
      get('conversation').hidden || document.body.classList.contains('show-nav')) return
  workspace.markRead()
}
window.addEventListener('focus', markVisibleRead)
document.addEventListener('visibilitychange', markVisibleRead)

function drawer(open) {
  sidebar.close()
  if (open) { modelPicker.close(); branchToolbar.close() }
  document.body.classList.toggle('show-nav', open)
  get('menu').setAttribute('aria-expanded', String(open))
  document.querySelector('main').inert = open
  if (open) get('findThread').focus()
  else if (get('menu').offsetWidth) get('menu').focus()
  if (!open) queueMicrotask(markVisibleRead)
}

function select(projectId, threadId) {
  issues.close()
  if (document.body.classList.contains('show-nav')) drawer(false)
  workspace.select(projectId, threadId)
}

function requestNew(event, fromSidebar = false) {
  const view = workspace.view()
  if (!view.ready || document.querySelector('dialog:modal')) return
  if (event.altKey) return newSession('scratch')
  const scoped = fromSidebar && sidebar.singleScope && !event.shiftKey
  const target = scoped ? sidebar.target(view) : view.project
  if (target && !target.unavailable && (scoped || event.shiftKey || view.state.projects.length === 1)) {
    return newSession(target.id)
  }
  newThreadPicker.show()
}

function newSession(id) {
  issues.close()
  sidebar.close()
  sidebar.resetSearch()
  if (document.body.classList.contains('show-nav')) drawer(false)
  if (id === 'scratch') workspace.action('openScratch')
  else if (id === 'add') workspace.action('chooseProject')
  else workspace.action('newSession', id)
}

function renderDraft(view) {
  const { thread, project, state, ready, busy } = view
  const draft = !!thread?.isDraft
  document.body.classList.toggle('draft-mode', draft)
  get('draftHeading').hidden = !draft
  get('draftScratch').hidden = !draft || !!project?.scratch
  if (!draft) return
  get('draftScratch').disabled = busy || !ready || !!state.projects.find(p => p.scratch)?.unavailable
  get('scratchHeading').hidden = !project.scratch
  const select = get('draftProject')
  get('projectName').textContent = project.name
  get('draftHeading').classList.toggle('scratch-draft', !!project.scratch)
  select.parentElement.title = project.scratch ? t('draft.scratchTooltip') : project.path
  select.disabled = !ready || busy
  const signature = JSON.stringify([currentLocale(), !!project.scratch, state.projects])
  if (select.dataset.projects !== signature) {
    select.dataset.projects = signature
    const names = new Set(), repeated = new Set()
    for (const item of state.projects) {
      if (names.has(item.name)) repeated.add(item.name)
      names.add(item.name)
    }
    const choices = state.projects.filter(item => !item.scratch || project.scratch).map(item => {
      const option = new Option(repeated.has(item.name) ? item.path : item.name, item.id)
      option.disabled = !!item.unavailable
      option.title = item.path
      return option
    })
    select.replaceChildren(...choices, new Option(t('draft.addProjectOption'), 'add'))
  }
  select.value = project.id
}

function renderHealth({ state, ready, busy, thread, project, running }) {
  const provider = thread?.provider || 'codex'
  const health = state.providers?.[provider]
  const displayName = health?.name || providerLabel[provider] || provider
  const available = health?.available === true
  get('directory').textContent = project?.name || ''
  get('directory').title = workspacePath(project, thread) || ''
  const handoff = !running && thread?.lastProvider && thread.lastProvider !== provider
  const hints = []
  if (!running && thread?.worktreeCleaned) hints.push(t('health.worktreeCleaned'))
  if (handoff) hints.push(t('health.handoff', { provider: displayName }))
  get('handoff').hidden = !hints.length
  get('handoff').textContent = hints.join(' ')
  const picker = get('agyPermission')
  picker.hidden = !thread || provider.split('.')[0] !== 'agy'
  picker.disabled = !ready || busy || running || thread?.status === 'background'
  picker.value = thread?.agyPermission ?? 'full'
  picker.onchange = () => workspace.action('setAgyPermission', picker.value)
  const ask = !picker.hidden && picker.value === 'ask'
  picker.title = t(ask ? 'health.permAskTitle' : 'health.permFullTitle')
  const ownPermissions = provider.split('.')[0] === 'dsh'
  get('permission').textContent = (available || health?.checking) && ready
    ? ownPermissions ? t('health.permDsh') : t(ask ? 'health.permAsk' : 'health.permFull')
    : t('health.permDraftOnly')
  get('permission').title = ownPermissions ? t('health.permDshTitle') : picker.title
  let reason = ''
  if (project?.scratch && (project.unavailable || thread?.worktreeUnavailable)) reason = t('health.scratchUnavailable')
  else if (project?.unavailable) reason = t('health.projectUnavailable')
  else if (thread?.worktreeUnavailable) reason = t('health.worktreeUnavailable')
  else if (health?.checking) reason = t('health.verifying', { provider: displayName })
  else if (!available) reason = health?.reason || t('health.enableExecutor', { provider: displayName })
  get('readiness').hidden = !reason || !ready
  get('reason').textContent = reason
  get('retry').disabled = busy
  get('retry').textContent = project?.unavailable && !project.scratch ? t('composer.rechooseFolder') : t('composer.retry')
  get('retry').hidden = !!health?.checking && !project?.unavailable
  get('reminder').hidden = !state.noticeEnabled
  get('notice').disabled = !ready || busy
  get('notice').value = state.noticeLevel || 'off'
  get('reminder').title = t('notice.tooltip', { label: get('notice').selectedOptions[0]?.textContent || '' })
  get('reminder').classList.toggle('muted', get('notice').value === 'off')
}

function renderAttention({ state, thread, project, ready, busy, canRetry }) {
  pruneQuestions(state.threads)
  const approvals = ready && thread?.status === 'waiting' ? thread.approvals || [] : []
  const identity = { threadId: thread?.id, turnId: thread?.turnId }
  const error = thread?.error || (thread?.canRetry ? (thread.retrySuggested ? t('composer.retrySuggested') : t('composer.turnFailed')) : '')
  get('attention').hidden = !approvals.length && !error
  get('turnFailure').hidden = !error
  const retry = get('retryTurn')
  retry.hidden = !thread?.canRetry
  retry.disabled = !canRetry
  retry.onclick = () => workspace.action('retryTurn', identity)
  if (get('turnError').textContent !== error) get('turnError').textContent = error
  const cwd = workspacePath(project, thread)
  const key = JSON.stringify([currentLocale(), identity, approvals, cwd])
  const list = get('approvals')
  if (key !== lastApprovals) {
    lastApprovals = key
    list.replaceChildren()
    for (const request of approvals) {
      if (request.questions?.length) {
        list.append(questionCard(request, get('draft').maxLength, answers => workspace.action('answerQuestions', {
          ...identity, approvalId: request.id, answers,
        })))
        continue
      }
      const card = element('section', '', 'approval')
      card.append(element('strong', request.title || t('composer.waitingApproval')))
      if (request.detail) card.append(request.detail.startsWith('--- ') ? patch(request.detail, cwd) : element('pre', request.detail))
      const actions = element('div', '', 'options')
      for (const option of request.options) {
        const button = element('button', option.label, 'cf-btn is-ghost is-sm')
        button.addEventListener('click', () => workspace.action('answer', {
          ...identity, approvalId: request.id, optionId: option.id,
        }))
        actions.append(button)
      }
      card.append(actions)
      list.append(card)
    }
  }
  for (const control of list.querySelectorAll('button, input')) control.disabled = busy
}

function renderControls(view) {
  const { ready, busy, thread, draft, dirty, saving, saveError, running, sending } = view
  const status = saveError || (composer.invalid ? t('composer.commentUnsaved') :
    sending ? t('composer.sending') : saving ? t('composer.saving') : dirty ? '' : draft ? t('composer.draftSaved') : '')
  if (get('saveStatus').textContent !== status) get('saveStatus').textContent = status
  get('saveStatus').classList.toggle('problem', !!saveError || composer.invalid)
  get('save').hidden = !saveError
  get('save').disabled = !ready || !dirty || saving
  get('privacy').hidden = !!saveError
  get('projectPath').hidden = !!saveError
  followUps.render(view)
  composer.render(view)
  get('cancel').hidden = !running || !get('send').hidden
  get('cancel').disabled = !ready || busy || thread?.status === 'cancelling'
  get('cancel').onclick = () => workspace.action('cancel', { threadId: thread?.id, turnId: thread?.turnId })
}

function render(reason) {
  const view = workspace.view()
  syncLocale(view.state)
  const { ready, busy, project, thread, draft, disconnected } = view
  if (reason === 'status') { renderControls(view); return }
  rememberSelection(view)
  timeline.capture()
  renderDraft(view)
  renderAttention(view)
  renderHealth(view)
  renderControls(view)
  modelPicker.sync(view)
  branchToolbar.sync(view)
  issues.sync(view)
  sidebar.sync(view)
  tasks.sync(view)
  newThreadPicker.sync(view)
  settings.sync(view)
  usage.sync(view)
  get('feedback').hidden = !view.error && !disconnected
  get('error').textContent = view.error || (disconnected ? t('composer.reconnecting') : '')
  get('reconnect').hidden = !disconnected || !bridge
  get('reconnect').disabled = busy
  get('earlier').hidden = !thread?.historyTruncated
  get('earlier').disabled = !ready || busy
  get('title').textContent = thread?.isDraft ? t('header.newSession') : thread?.title || project?.name || t('header.work')
  get('location').textContent = project?.unavailable ? t('header.folderUnavailable') : ''
  const cwd = workspacePath(project, thread)
  get('title').title = [get('title').textContent, cwd].filter(Boolean).join(' · ')
  get('location').title = cwd || ''
  get('location').classList.toggle('unavailable', !!project?.unavailable)
  const status = thread?.status
  get('status').hidden = !status || status === 'idle'
  get('status').className = 'cf-pill ' + (tones[status] || '')
  const statusText = thread?.backgroundStopping ? t('status.stopping') :
    thread?.backgroundWaiting && (!view.running || thread.backgroundHolding && status === 'running') ? t('status.waitingBg') :
    thread?.preparingWorktree ? t('status.preparingWorktree') : statusLabel[status] || ''
  get('status').title = statusText
  if (get('status').textContent !== statusText) get('status').textContent = statusText
  get('quickNew').hidden = !project
  get('quickNew').disabled = get('new').disabled
  get('remove').hidden = !view.persisted
  get('remove').disabled = !view.canRemove
  const removal = thread?.isDraft ? t('header.discardDraft') : t('header.deleteThread')
  get('remove').title = view.canRemove ? removal : t('header.cannotRemoveRunning')
  get('remove').setAttribute('aria-label', removal)
  get('start').hidden = !!project || busy || !bridge || disconnected
  get('start').textContent = ready ? t('empty.addProject') : t('empty.reload')
  get('startScratch').hidden = !ready || get('start').hidden
  if (!ready && !project) {
    get('heading').textContent = view.error ? t('empty.readFailed') : t('empty.reading')
    get('hint').textContent = bridge ? '' : t('empty.openFromApp')
  } else if (!project) {
    get('heading').textContent = t('empty.whereToStart')
    get('hint').textContent = t('empty.whereToStartHint')
  } else if (!thread && project.unavailable) {
    get('heading').textContent = t('empty.projectUnavailable')
    get('hint').textContent = t('empty.projectUnavailableHint')
  } else {
    get('heading').textContent = view.running ? statusText : t('empty.whatToDo')
    get('hint').textContent = view.running ? t('empty.runningHint') : t('empty.idleHint')
  }
  get('composer').hidden = !thread
  get('draftBox').hidden = !thread
  const editor = get('draft')
  const text = composer.text(draft)
  if (lastThread !== thread?.id || (!composing && editor.value !== text)) {
    lastThread = thread?.id
    editor.value = text
    editor.scrollTop = 0
    fitDraft()
  }
  // Restore the thread's panel width before measuring wrapped messages.
  inspector.sync(view, cwd, issues.pageId)
  background.sync(view)
  timeline.show(thread, view.state, cwd, view.forking, view.canRetry)
  if (thread?.unread) markVisibleRead()
  const inIssue = !get('issuePage').hidden
  details.sync(inIssue ? { ...view, ready: false } : view)
  if (!inIssue && reason === 'focus' && thread && !get('conversation').hidden && !composing) composer.focus()
}

get('menu').addEventListener('click', () => drawer(!document.body.classList.contains('show-nav')))
get('scrim').addEventListener('click', () => drawer(false))
document.addEventListener('keydown', event => {
  if (event.metaKey && !event.ctrlKey && (event.code === 'KeyN' || event.key.toLowerCase() === 'n') &&
      !event.defaultPrevented && !event.repeat && !event.isComposing && !composing && !document.querySelector('dialog:modal')) {
    event.preventDefault()
    requestNew(event)
  }
  if (event.key === 'Escape' && document.body.classList.contains('show-nav')) drawer(false)
})
window.matchMedia('(max-width: 720px)').addEventListener('change', () => drawer(false))
get('start').addEventListener('click', () => workspace.action(workspace.view().ready ? 'chooseProject' : 'snapshot'))
get('draftScratch').addEventListener('click', () => workspace.action('openScratch', 'move'))
get('startScratch').addEventListener('click', () => newSession('scratch'))
for (const id of ['new', 'quickNew']) get(id).addEventListener('click', event => requestNew(event, true))
get('remove').addEventListener('click', () => workspace.action('deleteThread'))
get('draftProject').addEventListener('change', event => {
  const target = event.target.value
  event.target.value = workspace.view().project.id
  if (target === 'add') workspace.action('chooseProject', 'move')
  else workspace.action('moveSessionDraft', target)
})
get('companion').addEventListener('click', () => workspace.action('openCompanion'))
get('earlier').addEventListener('click', () => workspace.action('history'))
get('notice').addEventListener('change', event => workspace.action('setNotice', event.currentTarget.value))
get('reconnect').addEventListener('click', () => workspace.action('snapshot'))
get('retry').addEventListener('click', () => {
  const { project } = workspace.view()
  workspace.action(project?.unavailable && !project.scratch ? 'chooseProject' : 'snapshot')
})
function fitDraft() {
  const editor = get('draft')
  if (!editor.offsetWidth) return
  const top = editor.scrollTop
  editor.style.height = 'auto'
  editor.style.height = editor.scrollHeight + 'px'
  editor.scrollTop = top
}
let editorWidth
new ResizeObserver(([entry]) => {
  if (entry.contentRect.width === editorWidth) return
  editorWidth = entry.contentRect.width
  fitDraft()
}).observe(get('draftBox'))
get('draft').addEventListener('input', event => {
  fitDraft()
  composer.input(event)
})
get('draft').addEventListener('compositionstart', () => { composing = true; renderControls(workspace.view()) })
get('draft').addEventListener('compositionend', () => { composing = false; renderControls(workspace.view()) })
get('draft').addEventListener('blur', event => {
  if (!event.relatedTarget) workspace.save()
})
get('draft').addEventListener('paste', event => {
  if (event.defaultPrevented) return
  const input = event.currentTarget
  const text = event.clipboardData?.getData('text/plain') || ''
  if (input.value.length + text.length - (input.selectionEnd - input.selectionStart) <= input.maxLength) return
  event.preventDefault()
  get('feedback').hidden = false
  get('error').textContent = t('composer.pasteOverflow', { max: input.maxLength })
})
get('draft').addEventListener('keydown', event => {
  if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.shiftKey) return
  if (event.metaKey && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (!event.repeat) workspace.save()
  } else if (event.key === 'Enter') {
    const view = workspace.view()
    if (event.repeat || view.sending || view.canSend || view.editing || event.currentTarget.readOnly) event.preventDefault()
    if (!event.repeat) composer.submit(event.metaKey)
  }
})
get('save').addEventListener('click', () => workspace.save())
get('send').addEventListener('click', event => composer.submit(event.metaKey))
window.addEventListener('pagehide', event => {
  composer.flush()
  if (!event.persisted) inspector.dispose()
})
window.receiveWork = reply => workspace.receive(reply)
window.flushWorkDrafts = composer.flush
workspace.action('snapshot')
