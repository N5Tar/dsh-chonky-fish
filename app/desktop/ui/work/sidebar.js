import { currentLocale, t } from '../i18n.js'
import { element, get } from './timeline.js'
import { projectMark, threadItem, updateClock } from './thread-item.js'
import { threadRename } from './thread-rename.js'
import { sidebarFilter, sidebarSections } from './algorithms/sidebar.js'

const headingKeys = {
  attention: 'sidebar.group.attention',
  running: 'sidebar.group.running',
  active: 'sidebar.group.active',
  settled: 'sidebar.group.settled',
}

function projectAction(className, title, icon, disabled, click) {
  const button = element('button', '', className + ' tool-icon')
  button.title = title
  button.setAttribute('aria-label', title)
  button.append(get(icon).querySelector('svg').cloneNode(true))
  button.disabled = disabled
  button.addEventListener('click', click)
  return button
}

export function createSidebar(workspace, { select, newSession, drawer }) {
  const list = get('projects'), search = get('findThread')
  const rows = document.createElement('div')
  list.append(rows)
  const rename = threadRename(list, workspace)
  const menu = get('projectScope'), filter = get('findProject')
  const scope = new Set(), collapsed = new Set()
  const restore = get('restoreIssueFilters')
  let priorFilters
  let limit = Number(list.dataset.page), last = '', selected, timer

  function close() {
    menu.hidden = get('health').hidden = true
    get('choose').setAttribute('aria-expanded', 'false')
    get('showHealth').setAttribute('aria-expanded', 'false')
  }

  function target(view = workspace.view()) {
    if (!scope.size || scope.has(view.project?.id)) return view.project
    const scoped = view.state.projects.filter(p => scope.has(p.id))
    return scoped.find(p => !p.unavailable) || scoped[0]
  }

  function resetSearch() {
    last = ''
    search.value = ''
    limit = Number(list.dataset.page)
  }

  // A link in an issue is a shortcut to the original thread. Only lift
  // filters if needed, and keep a one-click way back to the previous view.
  function reveal(thread) {
    const view = workspace.view()
    const sectionFor = groups => Object.keys(groups).find(key => groups[key].some(row => row.item.id === thread.id))
    let section = sectionFor(sidebarSections(view, scope, search.value))
    if (!section) {
      priorFilters = { scope: [...scope], search: search.value }
      restore.hidden = false
      scope.clear()
      resetSearch()
      section = sectionFor(sidebarSections(view, scope, ''))
    }
    collapsed.delete(section)
    last = ''
    select(thread.projectId, thread.id)
    list.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }
  restore.addEventListener('click', () => {
    scope.clear()
    for (const id of priorFilters.scope) scope.add(id)
    search.value = priorFilters.search
    restore.hidden = true
    priorFilters = null
    redraw()
  })

  function open(projectId, threadId) {
    close()
    resetSearch()
    select(projectId, threadId)
  }

  function settle(threadId, settled) {
    workspace.action('setSettled', { threadId, settled })
  }

  function heading(section, count) {
    const button = element('button', t(headingKeys[section]), 'inbox-heading')
    button.dataset.group = section
    button.setAttribute('aria-expanded', String(!collapsed.has(section)))
    button.append(element('span', count), get('sidebar-chevron').content.cloneNode(true))
    button.addEventListener('click', () => {
      if (collapsed.has(section)) collapsed.delete(section)
      else collapsed.add(section)
      redraw()
    })
    return button
  }

  function tick() {
    clearTimeout(timer)
    if (document.hidden) return
    const now = Date.now()
    const clocks = list.querySelectorAll('time')
    let seconds = false
    for (const node of clocks) {
      updateClock(node, now)
      if (node.hasAttribute('data-duration') && now - Date.parse(node.dateTime) < 60000) seconds = true
    }
    if (clocks.length) timer = setTimeout(tick, seconds ? 1000 : 15000)
  }
  document.addEventListener('visibilitychange', tick)

  function renderList(view) {
    const groups = sidebarSections(view, scope, search.value)
    const searching = !!search.value.trim()
    const fragment = document.createDocumentFragment()
    const owners = new Map()
    for (const issue of view.state.issues || []) {
      for (const id of issue.threadIds) owners.set(id, issue)
    }
    for (const [section, entries] of Object.entries(groups)) {
      if (!entries.length) continue
      if (!searching && headingKeys[section]) fragment.append(heading(section, entries.length))
      const folded = !searching && collapsed.has(section)
      const paged = !searching && section === 'settled'
      for (const [index, entry] of entries.entries()) {
        if ((folded || (paged && index >= limit)) && entry.item.id !== view.thread?.id && entry.item.id !== rename.threadId) continue
        fragment.append(threadItem(entry, view, open, settle, owners.get(entry.item.id)))
      }
      if (paged && !folded && entries.slice(limit).some(entry => entry.item.id !== view.thread?.id)) {
        const more = element('button', t('sidebar.showMoreButton'), 'inbox-more')
        more.addEventListener('click', () => {
          limit += Number(list.dataset.more)
          redraw()
        })
        fragment.append(more)
      }
    }
    if (!fragment.childElementCount && view.ready) {
      fragment.append(element('p', !view.state.projects.length ? t('sidebar.emptyNoProjects') : search.value ? t('sidebar.emptyNoMatch') : t('sidebar.emptyNoThreads')))
    }
    const scroll = list.scrollTop
    const previous = list.querySelector('[aria-current]')
    const follow = previous && previous.parentElement.offsetTop + previous.offsetHeight >= scroll &&
      previous.parentElement.offsetTop < scroll + list.clientHeight
    const { group, threadId } = document.activeElement.dataset
    rows.replaceChildren(fragment)
    list.scrollTop = scroll
    rename.position()
    if (group || threadId) {
      Array.from(list.querySelectorAll('button')).find(b => group
        ? b.dataset.group === group : b.dataset.threadId === threadId)?.focus({ preventScroll: true })
    }
    const current = list.querySelector('[aria-current]')
    if (selected !== view.thread?.id || (follow && previous.parentElement.dataset.section !== current?.parentElement.dataset.section)) {
      current?.scrollIntoView({ block: 'nearest' })
    }
    selected = view.thread?.id
    tick()
  }

  function chooseScope(id, multiple) {
    if (!id || !multiple) scope.clear()
    if (id && scope.has(id)) scope.delete(id)
    else if (id) scope.add(id)
    if (!multiple) {
      close()
      get('choose').focus()
    }
    redraw()
    list.scrollTop = 0
  }

  function projectOption(project, checked) {
    const button = element('button', '', 'scope-option')
    button.setAttribute('aria-pressed', String(checked))
    if (project) {
      button.title = project.path + (project.unavailable ? t('sidebar.folderUnavailableSuffix') : '') + '\n' + t('sidebar.shiftMultiSelect')
      button.append(projectMark(project), element('span', project.name, 'truncate'))
    } else button.append(get('folder-icon').content.cloneNode(true), element('span', t('sidebar.allProjects'), 'truncate'))
    if (checked) button.append(get('sidebar-settle').content.cloneNode(true))
    button.addEventListener('click', event => chooseScope(project?.id, event.shiftKey))
    return button
  }

  function renderOptions(view) {
    const match = sidebarFilter(filter.value)
    const options = get('scopeOptions')
    const rows = document.createDocumentFragment()
    if (!filter.value.trim()) rows.append(projectOption(null, !scope.size))
    for (const project of view.state.projects) {
      if (!match([project.name, project.path])) continue
      const { id, name } = project
      const row = element('div', '', 'scope-row')
      const locked = view.state.threads.some(t => t.projectId === id &&
        (!!t.background || ['starting', 'running', 'waiting', 'cancelling'].includes(t.status)))
      const disabled = !view.ready || view.busy
      row.append(projectOption(project, scope.has(id)),
        projectAction('project-new', t('sidebar.newThreadInProject', { name }), 'new', disabled || !!project.unavailable, () => {
          if (scope.size && !scope.has(id)) scope.clear()
          newSession(id)
        }))
      if (!project.scratch) row.append(
        projectAction('project-remove', t('sidebar.removeNamedProject', { name }), 'remove', disabled || locked, () => {
          close()
          workspace.action('removeProject', id)
        }))
      rows.append(row)
    }
    if (!rows.childElementCount) rows.append(element('p', t('sidebar.projectNotFound')))
    options.replaceChildren(rows)
    get('addProject').disabled = !view.ready || view.busy
  }

  function sync(view) {
    const { state, thread, ready, busy } = view
    if (!state.issues) restore.hidden = true
    get('sidebarBranch').hidden = get('branchToolbar').hidden
    get('sidebarBranch').disabled = get('branchPicker').disabled
    for (const id of scope) if (!state.projects.some(p => p.id === id)) scope.delete(id)
    if (selected !== thread?.id && scope.size && !scope.has(view.project?.id)) scope.clear()
    get('choose').classList.toggle('filtered', !!scope.size)
    get('choose').disabled = !ready || busy
    get('new').disabled = !ready
    // Streaming output changes messages constantly, but rarely changes a row.
    const key = JSON.stringify([currentLocale(), ready, busy, thread?.id, view.failed, view.drafts, state.deviceName, get('issuePage').hidden,
      state.supportsSettlement, state.issues, state.projects, state.threads.filter(t => !t.isDraft).map(t => [
        t.id, t.projectId, t.title, t.provider, t.lastProvider, t.usedProviders, t.status, t.unread, t.approvals?.length,
        !!t.background, t.backgroundWaiting, t.backgroundHolding, t.backgroundStopping,
        t.worktreePath, t.branch, t.preparingWorktree, t.worktreeCleaned, t.updatedAt, t.startedAt, t.settledAt, !!t.draft?.trim(),
      ])])
    if (last === key) return
    last = key
    if (!menu.hidden) renderOptions(view)
    renderList(view)
  }

  function redraw() {
    last = ''
    sync(workspace.view())
  }

  function addProject() {
    close()
    drawer(false)
    workspace.action('chooseProject')
  }
  get('addProject').addEventListener('click', addProject)
  get('choose').addEventListener('click', () => {
    const view = workspace.view()
    if (!view.state.projects.length) return addProject()
    const show = menu.hidden
    close()
    if (!show) return
    filter.value = ''
    renderOptions(view)
    menu.hidden = false
    get('choose').setAttribute('aria-expanded', 'true')
    filter.focus()
  })
  get('showHealth').addEventListener('click', () => {
    const show = get('health').hidden
    close()
    get('health').hidden = !show
    get('showHealth').setAttribute('aria-expanded', String(show))
  })
  get('sidebarBranch').addEventListener('click', () => {
    drawer(false)
    get('branchPicker').click()
  })
  function dismiss(event) {
    if ((!menu.hidden || !get('health').hidden) && !event.target.closest('.sidebar-popup, #choose, #showHealth')) close()
  }
  document.addEventListener('pointerdown', dismiss)
  document.addEventListener('focusin', dismiss)
  filter.addEventListener('input', () => renderOptions(workspace.view()))
  search.addEventListener('input', () => {
    limit = Number(list.dataset.page)
    redraw()
    list.scrollTop = 0
  })
  get('sidebar').addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      if (!menu.hidden || !get('health').hidden) {
        const trigger = menu.hidden ? 'showHealth' : 'choose'
        close()
        get(trigger).focus()
      } else if (search.value) {
        resetSearch()
        redraw()
        search.focus()
      } else return
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (![search, filter].includes(event.target) || !['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) return
    event.preventDefault()
    const root = event.target === filter ? get('scopeOptions') : list
    const rows = Array.from(root.querySelectorAll('.scope-option, [data-thread-id]'))
    if (!rows.length) return
    const index = rows.findIndex(row => row.classList.contains('highlighted'))
    if (event.key === 'Enter') {
      const row = rows[Math.max(0, index)]
      row.dispatchEvent(new MouseEvent('click', { shiftKey: event.shiftKey }))
      return
    }
    const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? rows.length - 1 : index - 1
    rows[index]?.classList.remove('highlighted')
    const row = rows[(next + rows.length) % rows.length]
    row.classList.add('highlighted')
    row.scrollIntoView({ block: 'nearest' })
  })
  return { sync, close, target, resetSearch, reveal, get singleScope() { return scope.size === 1 } }
}
