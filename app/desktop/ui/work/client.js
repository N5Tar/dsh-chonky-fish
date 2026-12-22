import '../components.js'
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
  select.parentElement.title = project.scratch ? '首条消息发送时创建独立目录' : project.path
  select.disabled = !ready || busy
  const signature = JSON.stringify([!!project.scratch, state.projects])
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
    select.replaceChildren(...choices, new Option('添加项目…', 'add'))
  }
  select.value = project.id
}

function renderHealth({ state, ready, busy, thread, project, running }) {
  const provider = thread?.provider || 'codex'
  const health = state.providers?.[provider]
  const displayName = health?.name || providerLabel[provider] || provider
  const available = health?.available === true
  for (const [id, label] of Object.entries(providerLabel)) {
    const info = state.providers?.[id]
    const detail = !ready ? '未连接' : info?.checking ? '验证中…' : info?.available ? info.model || '已安装' : '不可用'
    const row = get(id + 'Health')
    const title = info?.reason || detail
    if (row.title !== title || row.textContent !== label + detail) {
      row.title = title
      row.replaceChildren(element('span', '', 'dot ' + (info?.available && ready ? 'is-ok' : '')),
        element('strong', label), element('span', detail, 'truncate'))
    }
  }
  get('directory').textContent = project?.name || ''
  get('directory').title = workspacePath(project, thread) || ''
  const handoff = !running && thread?.lastProvider && thread.lastProvider !== provider
  const hints = []
  if (!running && thread?.worktreeCleaned) hints.push('工作树已清理，下次发送时将从原分支恢复。')
  if (handoff) hints.push('切换到 ' + displayName + ' 后，下次发送将附上它未收到的近期对话。')
  get('handoff').hidden = !hints.length
  get('handoff').textContent = hints.join(' ')
  const ownPermissions = provider.split('.')[0] === 'dsh'
  get('permission').textContent = (available || health?.checking) && ready
    ? ownPermissions ? '本机 CLI · DSH 授权设置' : '本机 CLI · 默认全权限'
    : '仅保存本机草稿'
  get('permission').title = ownPermissions ? '使用本机 DeepSeek Harness 的 ACP 配置和工具授权。'
    : '使用本机 CLI 登录状态。默认可执行命令、联网和读写项目外的文件，无需逐次确认。'
  let reason = ''
  if (project?.scratch && (project.unavailable || thread?.worktreeUnavailable)) reason = '无项目会话目录不可用。请恢复原目录后重试。'
  else if (project?.unavailable) reason = '项目文件夹已变化。请重新选择文件夹以恢复会话。'
  else if (thread?.worktreeUnavailable) reason = '工作树不可用。请恢复原工作树，或选择其他已检出的分支。'
  else if (health?.checking) reason = '正在验证本机 ' + displayName + '，可以先写草稿。'
  else if (!available) reason = health?.reason || '请在「插件」中启用 ' + displayName + ' 执行器。'
  get('readiness').hidden = !reason || !ready
  get('reason').textContent = reason
  get('retry').disabled = busy
  get('retry').textContent = project?.unavailable && !project.scratch ? '重新选择文件夹' : '重试'
  get('retry').hidden = !!health?.checking && !project?.unavailable
  get('refresh').disabled = busy || !bridge
  get('reminder').hidden = !state.noticeEnabled
  get('notice').disabled = !ready || busy
  get('notice').value = state.noticeLevel || 'off'
  get('reminder').title = '鱼鱼提醒 · ' + get('notice').selectedOptions[0]?.textContent + '（只分享工作状态）'
  get('reminder').classList.toggle('muted', get('notice').value === 'off')
}

function renderAttention({ state, thread, project, ready, busy, canRetry }) {
  pruneQuestions(state.threads)
  const approvals = ready && thread?.status === 'waiting' ? thread.approvals || [] : []
  const identity = { threadId: thread?.id, turnId: thread?.turnId }
  const error = thread?.error || (thread?.canRetry ? (thread.retrySuggested ? 'agy 未能启动所选模型。重试会重新发送上一条消息，保留当前草稿。' : '本轮未完成。') : '')
  get('attention').hidden = !approvals.length && !error
  get('turnFailure').hidden = !error
  const retry = get('retryTurn')
  retry.hidden = !thread?.canRetry
  retry.disabled = !canRetry
  retry.onclick = () => workspace.action('retryTurn', identity)
  if (get('turnError').textContent !== error) get('turnError').textContent = error
  const cwd = workspacePath(project, thread)
  const key = JSON.stringify([identity, approvals, cwd])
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
      card.append(element('strong', request.title || '等待你的确认'))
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
  const status = saveError || (composer.invalid ? '批注未保存' :
    sending ? '正在发送…' : saving ? '正在保存…' : dirty ? '' : draft ? '草稿已保存' : '')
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
  newThreadPicker.sync(view)
  settings.sync(view)
  usage.sync(view)
  get('feedback').hidden = !view.error && !disconnected
  get('error').textContent = view.error || (disconnected ? '正在重新连接…' : '')
  get('reconnect').hidden = !disconnected || !bridge
  get('reconnect').disabled = busy
  get('earlier').hidden = !thread?.historyTruncated
  get('earlier').disabled = !ready || busy
  get('title').textContent = thread?.isDraft ? '新会话' : thread?.title || project?.name || '工作台'
  get('location').textContent = project?.unavailable ? '文件夹不可用' : ''
  const cwd = workspacePath(project, thread)
  get('title').title = [get('title').textContent, cwd].filter(Boolean).join(' · ')
  get('location').title = cwd || ''
  get('location').classList.toggle('unavailable', !!project?.unavailable)
  const status = thread?.status
  get('status').hidden = !status || status === 'idle'
  get('status').className = 'cf-pill ' + (tones[status] || '')
  const statusText = thread?.backgroundStopping ? '停止中' :
    thread?.backgroundWaiting && (!view.running || thread.backgroundHolding && status === 'running') ? '等待中' :
    thread?.preparingWorktree ? '正在准备工作树' : statusLabel[status] || ''
  get('status').title = statusText
  if (get('status').textContent !== statusText) get('status').textContent = statusText
  get('quickNew').hidden = !project
  get('quickNew').disabled = get('new').disabled
  get('remove').hidden = !view.persisted
  get('remove').disabled = !view.canRemove
  const removal = thread?.isDraft ? '丢弃草稿' : '删除会话'
  get('remove').title = view.canRemove ? removal : '请先结束正在运行的任务'
  get('remove').setAttribute('aria-label', removal)
  get('start').hidden = !!project || busy || !bridge || disconnected
  get('start').textContent = ready ? '添加项目' : '重新读取'
  get('startScratch').hidden = !ready || get('start').hidden
  if (!ready && !project) {
    get('heading').textContent = view.error ? '无法读取工作记录' : '正在读取本机记录…'
    get('hint').textContent = bridge ? '' : '请从大肥鱼应用打开工作台。'
  } else if (!project) {
    get('heading').textContent = '想从哪里开始？'
    get('hint').textContent = '添加项目文件夹，或直接开始无项目会话。'
  } else if (!thread && project.unavailable) {
    get('heading').textContent = '项目文件夹不可用'
    get('hint').textContent = '仍可查看已有会话和编辑草稿。重新连接文件夹后才能新建会话。'
  } else {
    get('heading').textContent = view.running ? statusText : '想在这里完成什么？'
    get('hint').textContent = view.running ? '工作记录会显示在这里。' : '在下方输入任务。'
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
for (const id of ['refresh', 'reconnect']) get(id).addEventListener('click', () => workspace.action('snapshot'))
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
  get('error').textContent = '粘贴后会超出草稿长度上限（' + input.maxLength + '），请缩短内容后重试。'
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
