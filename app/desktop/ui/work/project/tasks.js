import { currentLocale, t } from '../../i18n.js'
import { mountMessage } from '../markdown/message.jsx'

const statusKey = { inbox: 'tasks.status.inbox', running: 'tasks.status.running', needs_human: 'tasks.status.needsHuman', in_review: 'tasks.status.review', done: 'tasks.status.done', failed: 'tasks.status.failed' }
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
  let enabled = false, active = false, scope = 'open', data = { projects: [], tasks: [] }, selected = null, busy = false, syncing = false, error = '', errorCode = '', lastRevision, loadedRevision = -1
  let form = '', configProject = '', detail = null, commitsOpenFor = ''
  let newDraft = { projectId: '', title: '', body: '', dispatch: true }, configDraft = { adapter: '', repositoryUrl: '', assignee: '', defaultBranch: '', autoDispatch: false, editingRepository: false, connected: null }
  let messageRoots = []
  let refreshing = null, refreshAgain = false, commentWriteActive = false, detailReadSerial = 0, configReadSerial = 0, olderReadSerial = 0, olderReadCursor = '', replyDraft = '', replyDraftFor = ''
  const replyKey = selection => selection ? `${selection.projectId}\0${selection.id}` : ''
  const done = status => ['done'].includes(status)
  const taskList = () => (data.tasks || []).filter(task => scope === 'done' ? done(task.status) : !done(task.status))
  const taskProject = id => workspace.view().state.projects.find(project => project.id === id)
  const taskConfig = id => (data.projects || []).find(project => project.projectId === id)?.config || {}
  const closeDrawer = () => {
    if (document.body.classList.contains('show-nav')) document.getElementById('menu')?.click()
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
      void refresh()
    }
  }

  async function loadList() {
    const revision = lastRevision
    const selection = selected
    const result = await request('list')
    if (!result) return
    data = result
    if (selection) await readSelectedDetail(selection)
    loadedRevision = revision
    if (lastRevision !== loadedRevision) refreshAgain = true
  }

  function scheduleQueuedRefresh() {
    if (!refreshAgain || !enabled) return
    refreshAgain = false
    void refresh()
  }

  async function invoke(action, input = {}) {
    if (busy) return null
    busy = true
    syncing = action === 'sync'
    commentWriteActive = action === 'comment' || action === 'retryComment'
    error = ''
    errorCode = ''
    renderAll()
    let listed = false
    try {
      const result = await request(action, input)
      if (['sync', 'create', 'dispatch', 'retry', 'cancel', 'comment', 'retryComment', 'approve', 'configure'].includes(action)) {
        await loadList()
        listed = true
      }
      return result
    } catch (cause) {
      errorCode = cause?.code || ''
      const connectionErrors = { AUTH_REQUIRED: 'tasks.errorAuth', NOT_FOUND: 'tasks.errorNotFound', TIMEOUT: 'tasks.errorTimeout', INVALID_REPOSITORY_URL: 'tasks.errorRepositoryUrl', INVALID_ASSIGNEE: 'tasks.errorAssignee', REMOTE_ERROR: 'tasks.errorRemote' }
      const loginErrors = { GH_NOT_INSTALLED: 'tasks.errorGhMissing', TERMINAL_UNAVAILABLE: 'tasks.errorTerminal' }
      error = action === 'configure' && connectionErrors[errorCode] ? t(connectionErrors[errorCode])
        : action === 'login' && loginErrors[errorCode] ? t(loginErrors[errorCode])
          : cause?.message || String(cause)
      if (action === 'comment' || action === 'retryComment') {
        try { await loadList(); listed = true } catch { /* keep the original action error */ }
      }
      return null
    } finally {
      busy = false
      syncing = false
      commentWriteActive = false
      renderAll()
      if (listed && lastRevision === loadedRevision) refreshAgain = false
      scheduleQueuedRefresh()
    }
  }
  async function refresh() {
    if (!enabled) return
    if (refreshing) { refreshAgain = true; return refreshing }
    if (busy) { refreshAgain = true; return }
    busy = true
    error = ''
    renderSidebar()
    refreshing = (async () => {
      try {
        await loadList()
      } catch (cause) { error = cause?.message || String(cause) }
      finally {
        busy = false
        refreshing = null
        renderAll()
        scheduleQueuedRefresh()
      }
    })()
    return refreshing
  }
  async function read(projectId, taskId) {
    if (busy) return
    closeDrawer()
    const selection = { projectId, id: taskId }
    if (replyDraftFor !== replyKey(selection)) {
      replyDraft = ''
      replyDraftFor = replyKey(selection)
    }
    selected = selection
    const serial = ++detailReadSerial
    form = ''
    configProject = ''
    detail = null
    const result = await invoke('read', { projectId, taskId })
    if (selected === selection && serial === detailReadSerial && result) detail = result
    renderAll()
  }
  async function refreshSelectedDetail() {
    return readSelectedDetail(selected)
  }
  async function readSelectedDetail(selection) {
    if (!selection) return
    const serial = ++detailReadSerial
    try {
      const latest = await request('read', { projectId: selection.projectId, taskId: selection.id })
      if (selected === selection && serial === detailReadSerial && latest?.task?.id === selection.id) {
        detail = latest
        renderAll()
      }
    } catch {}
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
        iconButton('task-plus-icon', t('tasks.new'), () => { closeDrawer(); form = 'new'; selected = null; configProject = project.id; renderAll() }, 'tool-icon task-row-action'),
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
  function selectProject(value = '') { const select = node('select'); select.required = true; select.append(new Option(t('tasks.chooseProject'), '')); for (const project of workspace.view().state.projects.filter(p => !p.scratch)) select.append(new Option(project.name, project.id)); select.value = value; return select }
  function renderNew() {
    const project = taskProject(newDraft.projectId || configProject), wrap = node('div', '', 'task-content task-form')
    const top = sheetHeader(
      [node('span', t('tasks.newTitle'), 'task-crumb-project')],
      detail?.task ? [button(t('tasks.cancel'), () => { form = ''; renderAll() }, 'cf-btn is-sm is-ghost')] : []
    )
    const bodyWrap = node('div', '', 'task-form-body')
    const header = node('div', '', 'task-form-header')
    header.append(node('div', t('tasks.newTitle'), 'task-eyebrow'), node('h1', t('tasks.createHeading')))
    const card = node('div', '', 'task-form-card')
    const p = selectProject(newDraft.projectId || configProject), title = node('input'), body = node('textarea'); title.maxLength = 200; body.rows = 8; body.placeholder = t('tasks.bodyHint'); title.value = newDraft.title; body.value = newDraft.body
    p.addEventListener('change', () => { newDraft.projectId = p.value }); title.addEventListener('input', () => { newDraft.title = title.value }); body.addEventListener('input', () => { newDraft.body = body.value })
    card.append(field(t('tasks.project'), p), field(t('tasks.title'), title), field(t('tasks.description'), body))
    const dispatch = node('input'); dispatch.type = 'checkbox'; dispatch.checked = newDraft.dispatch; dispatch.addEventListener('change', () => { newDraft.dispatch = dispatch.checked })
    const check = node('label', '', 'task-check'); check.append(dispatch, node('span', t('tasks.createAndDispatch'))); card.append(check)
    const actions = node('div', '', 'task-form-actions')
    actions.append(button(t('tasks.create'), async () => { if (!p.value || !title.value.trim()) return; const result = await invoke('create', { projectId: p.value, title: title.value.trim(), body: body.value, dispatch: dispatch.checked }); if (result?.task) read(p.value, result.task.id) }, 'cf-btn is-primary'))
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
    if (busy) return
    closeDrawer()
    const serial = ++configReadSerial
    configProject = projectId
    selected = null
    detail = null
    error = ''
    errorCode = ''
    configDraft = { adapter: '', repositoryUrl: '', assignee: '', defaultBranch: '', autoDispatch: false, editingRepository: false, connected: null, detecting: true, detections: [] }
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
      configDraft = {
        adapter, repositoryUrl: url, assignee: saved.assignee || '', defaultBranch: saved.defaultBranch || '',
        autoDispatch: !!saved.autoDispatch, editingRepository: !url, connected: null, detecting: false, detections: options,
        existing: !!savedUrl || !!saved.remoteRef,
      }
    } catch (cause) {
      if (serial !== configReadSerial || form !== 'config' || configProject !== projectId) return
      configDraft.detecting = false
      errorCode = cause?.code || ''
      error = cause?.message || String(cause)
    }
    renderAll()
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
    adapter.disabled = configDraft.detecting || busy || options.length <= 1
    adapter.addEventListener('change', () => {
      if (adapter.value !== configDraft.adapter) {
        configDraft.adapter = adapter.value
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
      card.append(node('p', t('tasks.noAdapterFound'), 'task-muted'), retry)
    }
    if (!configDraft.detecting && options.length && configDraft.repositoryUrl && !configDraft.editingRepository) {
      const summary = node('div', '', 'task-repository-summary')
      summary.append(node('strong', adapterLabel(configDraft.adapter)), node('span', configDraft.repositoryUrl, 'truncate'))
      summary.append(button(t('tasks.changeRepository'), () => {
        configDraft.editingRepository = true
        configDraft.repositoryUrl = ''
        configDraft.assignee = ''
        configDraft.defaultBranch = ''
        configDraft.connected = null
        error = ''
        renderAll()
      }, 'cf-btn is-sm is-ghost'))
      card.append(summary)
    } else if (!configDraft.detecting && options.length) {
      const url = node('input')
      url.type = 'url'; url.inputMode = 'url'; url.autocomplete = 'url'; url.value = configDraft.repositoryUrl; url.className = 'task-repository-url'
      if (errorCode === 'INVALID_REPOSITORY_URL') url.setAttribute('aria-invalid', 'true')
      url.placeholder = configDraft.adapter === 'github' ? t('tasks.repositoryUrlExample') : t('tasks.repositoryUrlPlaceholder')
      url.addEventListener('input', () => {
        configDraft.repositoryUrl = url.value
        configDraft.connected = null
        if (errorCode === 'INVALID_REPOSITORY_URL') { errorCode = ''; error = '' }
        if (submitControl) submitControl.disabled = busy || !adapter.value || !url.value.trim()
      })
      card.append(field(t('tasks.repositoryUrl'), url))
    }
    const advanced = node('details', '', 'task-connection-advanced')
    advanced.append(node('summary', t('tasks.advancedSettings')))
    const assignee = node('input'); assignee.value = configDraft.assignee; assignee.autocomplete = 'username'; assignee.className = 'task-assignee-input'; assignee.placeholder = t('tasks.assigneePlaceholder')
    if (errorCode === 'INVALID_ASSIGNEE') assignee.setAttribute('aria-invalid', 'true')
    const defaultBranch = node('input'); defaultBranch.value = configDraft.defaultBranch
    assignee.addEventListener('input', () => {
      configDraft.assignee = assignee.value
      if (errorCode === 'INVALID_ASSIGNEE') { errorCode = ''; error = ''; assignee.removeAttribute('aria-invalid') }
    })
    defaultBranch.addEventListener('input', () => { configDraft.defaultBranch = defaultBranch.value })
    advanced.append(field(t('tasks.assignee'), assignee), field(t('tasks.defaultBranch'), defaultBranch))
    card.append(advanced)
    const auto = node('input'); auto.type = 'checkbox'; auto.checked = !!configDraft.autoDispatch
    auto.addEventListener('change', () => { configDraft.autoDispatch = auto.checked })
    const check = node('label', '', 'task-check'); check.append(auto, node('span', t('tasks.autoDispatch'))); card.append(check)
    const connected = configDraft.editingRepository ? configDraft.connected : configDraft.connected || config
    if (connected?.authenticatedUser) card.append(node('p', t('tasks.connectedAs', { user: connected.authenticatedUser }), 'task-muted'))
    if (connected?.defaultBranch) card.append(node('p', t('tasks.connectedBranch', { branch: connected.defaultBranch }), 'task-muted'))
    const actions = node('div', '', 'task-form-actions')
    const saveLabel = configDraft.existing && !configDraft.editingRepository ? t('tasks.saveChanges') : t('tasks.connect')
    submitControl = button(saveLabel, async () => {
      const input = { adapter: adapter.value, autoDispatch: auto.checked }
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
      detail = { config: confirmed }
      configDraft = { ...configDraft, adapter: confirmed.adapter || input.adapter, repositoryUrl: repositoryUrl(confirmed) || input.repositoryUrl || configDraft.repositoryUrl,
        assignee: confirmed.assignee || '', defaultBranch: confirmed.defaultBranch || '', autoDispatch: !!confirmed.autoDispatch,
        existing: true, editingRepository: false, connected: confirmed }
      error = ''
      errorCode = ''
      renderAll()
    }, 'cf-btn is-primary')
    submitControl.disabled = configDraft.detecting || busy || !adapter.value || (configDraft.editingRepository && !configDraft.repositoryUrl.trim())
    actions.append(submitControl)
    bodyWrap.append(card)
    if (error) {
      const errorBox = node('div', '', 'task-error')
      errorBox.append(node('p', error))
      if (errorCode === 'AUTH_REQUIRED' && configDraft.adapter === 'github' && configDraft.repositoryUrl.trim()) {
        const login = button(t('tasks.loginGitHub'), async () => {
          const result = await invoke('login', { projectId: configProject, adapter: configDraft.adapter,
            repositoryUrl: configDraft.repositoryUrl.trim() })
          if (result?.started) {
            error = t('tasks.loginStarted')
            errorCode = ''
            renderAll()
          }
        }, 'cf-btn is-sm is-ghost')
        login.disabled = busy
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
      const toggleLabel = currentLocale() === 'en' ? 'Commits' : '提交'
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
  function renderDetail() {
    const task = detail?.task; if (!task) return renderEmptyState(error || t('tasks.chooseTask'))
    const project = taskProject(task.projectId), wrap = node('div', '', 'task-content task-work-sheet')
    const crumbNodes = [
      node('span', project?.name || '', 'task-crumb-project'),
      node('span', '/', 'task-crumb-sep'),
      node('span', formatNum(task.number), 'task-crumb-num'),
      node('span', t(statusKey[task.status] || 'tasks.status.inbox'), 'task-status ' + task.status),
    ]
    const actionNodes = []
    const openThread = () => { if (task.threadId) { setActive(false); workspace.select(task.projectId, task.threadId) } }
    const isActiveTurn = task.status === 'running' || (task.status === 'needs_human' && task.activeTurnId)
    if (isActiveTurn) {
      if (task.threadId) actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-primary'))
      actionNodes.push(button(t('tasks.cancel'), () => invoke('cancel', { projectId: task.projectId, taskId: task.id }), 'cf-btn is-sm is-ghost is-danger-hover'))
    } else if (task.status === 'in_review') {
      if (task.threadId) actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-ghost'))
      actionNodes.push(button(task.prUrl ? t('tasks.done') : (task.branch ? t('tasks.approvePr') : t('tasks.closeTask')), async () => { if (task.branch) { form = 'approve'; renderAll() } else await invoke('approve', { projectId: task.projectId, taskId: task.id }) }, 'cf-btn is-sm is-primary'))
    } else if (task.status === 'inbox') {
      if (task.threadId) actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-ghost'))
      actionNodes.push(button(t('tasks.dispatch'), () => invoke('dispatch', { projectId: task.projectId, taskId: task.id }), 'cf-btn is-sm is-primary'))
    } else if (task.status === 'failed') {
      if (task.threadId) actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-ghost'))
      actionNodes.push(button(t('tasks.retry'), () => invoke('retry', { projectId: task.projectId, taskId: task.id }), 'cf-btn is-sm is-primary'))
    } else if (task.threadId) {
      actionNodes.push(button(t('tasks.openThread'), openThread, 'cf-btn is-sm is-ghost'))
    }
    const top = sheetHeader(crumbNodes, actionNodes)
    const sheetBody = node('div', '', 'task-sheet-body')
    sheetBody.append(node('h1', task.title, 'task-sheet-h1'))
    if (form === 'approve') {
      const bar = node('div', '', 'task-confirm')
      const titleInput = node('input'); titleInput.value = task.title
      const base = node('input'); base.value = detail.delivery?.defaultBase || ''
      const confirmActions = node('div', '', 'task-confirm-actions')
      confirmActions.append(
        button(t('tasks.confirm'), () => invoke('approve', { projectId: task.projectId, taskId: task.id, delivery: { title: titleInput.value, base: base.value } }), 'cf-btn is-sm is-primary'),
        button(t('tasks.cancel'), () => { form = ''; renderAll() }, 'cf-btn is-sm is-ghost')
      )
      bar.append(field(t('tasks.prTitle'), titleInput), field(t('tasks.prBase'), base, 'is-base'), confirmActions)
      sheetBody.append(bar)
    }
    if (task.branch || detail.delivery) sheetBody.append(renderDelivery(task))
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
          const retry = button(t('tasks.retryComment'), () => invoke('retryComment', {
            projectId: task.projectId, taskId: task.id, commentId: comment.id,
          }), 'cf-btn is-sm is-ghost')
          retry.dataset.action = 'retry-comment'
          retry.dataset.commentId = comment.id
          retry.disabled = busy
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
      const selection = selected, detailSerial = detailReadSerial, cursor = detail.nextBefore
      const olderWrap = node('div', '', 'task-older-wrap')
      const older = button(t('tasks.olderComments'), async () => {
        if (!selection || selected !== selection || detailReadSerial !== detailSerial || olderReadCursor === cursor) return
        const serial = ++olderReadSerial
        olderReadCursor = cursor
        older.disabled = true
        try {
          const prior = await request('read', { projectId: task.projectId, taskId: task.id, before: cursor })
          if (olderReadSerial === serial && selected === selection && detailReadSerial === detailSerial && prior?.task?.id === task.id && detail?.task?.id === task.id && detail.nextBefore === cursor) {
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
    const reply = node('textarea', '', 'task-reply-input'); reply.rows = 3; reply.placeholder = t('tasks.replyHint'); reply.value = replyDraftFor === taskReplyKey ? replyDraft : ''; reply.setAttribute('aria-label', t('tasks.reply'))
    const submitReply = async () => {
      if (!reply.value.trim() || busy) return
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
    const send = button(t('tasks.sendReply'), submitReply, 'cf-btn is-sm is-primary')
    send.append(icon('task-send-icon'))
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
    send.disabled = busy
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
    page.append(form === 'new' ? renderNew() : form === 'config' ? renderConfig() : renderDetail())
  }
  function renderAll() { renderSidebar(); renderPage(); nav.hidden = !enabled }
  nav.addEventListener('click', () => { if (!nav.hidden) setActive(!active) })
  sessionsNav.addEventListener('click', () => { if (active) setActive(false) })
  document.getElementById('taskNew').addEventListener('click', () => { closeDrawer(); form = 'new'; selected = null; configProject = workspace.view().project?.id || ''; renderAll() })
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
  function sync(view) {
    const next = !!view.state.tasksEnabled
    const revision = view.state.taskRevision ?? view.state.revision
    const changed = lastRevision !== undefined && revision !== lastRevision
    if (enabled !== next) {
      enabled = next
      nav.hidden = !enabled
      if (!enabled) setActive(false)
      else void refresh()
    } else if (enabled && changed) {
      if (busy && commentWriteActive) void refreshSelectedDetail()
      else void refresh()
    }
    lastRevision = revision
    if (active) renderSidebar()
  }

  return { sync }
}
