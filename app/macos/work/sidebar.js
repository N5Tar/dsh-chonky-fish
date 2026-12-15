import { element, get } from './timeline.js'
import { projectMark, threadItem, updateClock } from './thread-item.js'
import { sidebarFilter, sidebarSections } from './algorithms/sidebar.js'

const headings = { running: '运行中', settled: '已收尾' }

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
  const menu = get('projectScope'), filter = get('findProject')
  const scope = new Set(), collapsed = new Set()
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

  function open(projectId, threadId) {
    close()
    resetSearch()
    select(projectId, threadId)
  }

  function settle(threadId, settled) {
    workspace.action('setSettled', { threadId, settled })
  }

  function heading(section, count) {
    const button = element('button', headings[section], 'inbox-heading')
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
    for (const [section, entries] of Object.entries(groups)) {
      if (!entries.length) continue
      if (!searching && headings[section]) fragment.append(heading(section, entries.length))
      const folded = !searching && collapsed.has(section)
      const paged = !searching && section === 'settled'
      for (const [index, entry] of entries.entries()) {
        if ((folded || (paged && index >= limit)) && entry.item.id !== view.thread?.id) continue
        fragment.append(threadItem(entry, view, open, settle))
      }
      if (paged && !folded && entries.slice(limit).some(entry => entry.item.id !== view.thread?.id)) {
        const more = element('button', '显示更多', 'inbox-more')
        more.addEventListener('click', () => {
          limit += Number(list.dataset.more)
          redraw()
        })
        fragment.append(more)
      }
    }
    if (!fragment.childElementCount && view.ready) {
      fragment.append(element('p', !view.state.projects.length ? '尚未添加项目' : search.value ? '未找到会话' : '暂无会话'))
    }
    const scroll = list.scrollTop
    const previous = list.querySelector('[aria-current]')
    const follow = previous && previous.parentElement.offsetTop + previous.offsetHeight >= scroll &&
      previous.parentElement.offsetTop < scroll + list.clientHeight
    const { group, threadId } = document.activeElement.dataset
    list.replaceChildren(fragment)
    list.scrollTop = scroll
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
      button.title = project.path + (project.unavailable ? '（文件夹不可用）' : '') + '\n按住 Shift 多选'
      button.append(projectMark(project), element('span', project.name, 'truncate'))
    } else button.append(get('folder-icon').content.cloneNode(true), element('span', '全部项目', 'truncate'))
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
        (!!t.background || ['starting', 'running', 'waiting', 'cancelling', 'unknown'].includes(t.status)))
      const disabled = !view.ready || view.busy
      row.append(projectOption(project, scope.has(id)),
        projectAction('project-new', '在「' + name + '」新建会话', 'new', disabled || !!project.unavailable, () => {
          if (scope.size && !scope.has(id)) scope.clear()
          newSession(id)
        }),
        projectAction('project-remove', '移除项目「' + name + '」', 'remove', disabled || locked, () => {
          close()
          workspace.action('removeProject', id)
        }))
      rows.append(row)
    }
    if (!rows.childElementCount) rows.append(element('p', '未找到项目'))
    options.replaceChildren(rows)
    get('addProject').disabled = !view.ready || view.busy
  }

  function sync(view) {
    const { state, thread, ready, busy } = view
    get('sidebarBranch').hidden = get('branchToolbar').hidden
    get('sidebarBranch').disabled = get('branchPicker').disabled
    for (const id of scope) if (!state.projects.some(p => p.id === id)) scope.delete(id)
    if (selected !== thread?.id && scope.size && !scope.has(view.project?.id)) scope.clear()
    get('choose').classList.toggle('filtered', !!scope.size)
    get('choose').disabled = !ready || busy
    get('new').disabled = !ready || busy || !!target(view)?.unavailable
    // Streaming output changes messages constantly, but rarely changes a row.
    const key = JSON.stringify([ready, busy, thread?.id, view.failed, view.drafts, state.deviceName,
      state.supportsSettlement, state.projects, state.threads.filter(t => !t.isDraft).map(t => [
        t.id, t.projectId, t.title, t.provider, t.lastProvider, t.usedProviders, t.status, t.approvals?.length,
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
  return { sync, close, target, resetSearch }
}
