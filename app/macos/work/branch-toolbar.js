import { element, get } from './timeline.js'

const icons = { local: 'folder-icon', current: 'worktree-icon', worktree: 'new-worktree-icon' }
const labels = { local: '当前工作副本', current: '当前工作树', worktree: '新工作树' }
const icon = mode => get(icons[mode]).content.cloneNode(true)
const tail = path => path.split('/').filter(Boolean).at(-1)
const fold = text => text.normalize('NFD').toLowerCase().replace(/ς/g, 'σ')

// Match T3's context strip: workspace controls which checkout is used,
// whereas a branch choice in a new-worktree draft selects only the base.
function context({ thread, project, state, git }) {
  const path = thread.worktreePath
  const base = thread.envMode === 'worktree' && !path
  const current = path ? 'current' : 'local'
  const refs = thread.worktreeUnavailable || thread.worktreeCleaned
    ? (git.refs || []).filter(ref => ref.worktreePath && ref.worktreePath !== path)
    : git.refs || []
  const checkout = path ? git.worktrees?.find(tree => tree.path === path)?.branch : git.currentBranch
  const branch = base ? thread.branch || git.defaultBranch || git.currentBranch : checkout === undefined ? thread.branch : checkout
  const mode = base ? 'worktree' : current
  const remote = thread.startFromOrigin !== false
  const selected = refs.find(ref => ref.name === branch)
  const previous = thread.isDraft && state.threads.find(item => item.projectId === project.id &&
    !item.isDraft && item.worktreePath && item.worktreePath !== path && !item.worktreeUnavailable && !item.worktreeCleaned)
  return { base, current, refs, branch, checkout, mode, remote, previous,
    workspaceLabel: thread.isDraft || base ? labels[mode] : path ? tail(path) : '本地工作副本',
    branchLabel: !branch ? '选择引用' : base
      ? '基于 ' + branch + (remote && selected && !selected.isRemote ? '（远程）' : '') : branch }
}

export function createBranchToolbar(workspace, modelPicker) {
  const strip = get('branchToolbar'), scope = get('workspacePicker'), branch = get('branchPicker')
  const modes = get('workspaceMenu'), picker = get('branchMenu')
  const search = get('branchSearch'), list = get('branchList'), origin = get('startFromOrigin')
  const previous = modes.querySelector('[data-mode="previous"]')
  let current, menu, trigger, active, signature
  let rows = []

  function place() {
    if (!menu) return
    const rect = trigger.getBoundingClientRect()
    const left = trigger === scope ? rect.left : rect.right - menu.offsetWidth
    menu.style.left = Math.max(8, Math.min(left, innerWidth - menu.offsetWidth - 8)) + 'px'
    const anchored = trigger.closest('#threadDetails') && rect.bottom + menu.offsetHeight + 8 < innerHeight
    menu.style.top = (anchored ? rect.bottom + 4 : Math.max(8, rect.top - menu.offsetHeight - 5)) + 'px'
  }

  function close(focus = false) {
    if (!menu) return
    trigger.setAttribute('aria-expanded', 'false')
    menu.hidden = true
    menu = null
    signature = ''
    if (focus) trigger.focus({ preventScroll: true })
  }

  function chooseMode(value) {
    if (scope.disabled || strip.hidden) return
    const { thread, project, git, state } = workspace.view()
    const { previous, base } = context({ thread, project, git, state })
    if (value === 'previous' && !previous) return
    if ((value === 'worktree' && base) || (value === 'local' && !base)) return close(true)
    close()
    if (value === 'previous') workspace.action('setWorkspace', {
      envMode: 'local', branch: previous.branch || '', worktreePath: previous.worktreePath,
    })
    else if (value === 'worktree') workspace.action('setWorkspace', { envMode: 'worktree', startFromOrigin: true })
    else workspace.action('setWorkspace', { envMode: 'local', worktreePath: thread.worktreePath || '' })
    get('draft').focus({ preventScroll: true })
  }

  function populateModes(view, ctx) {
    for (const button of modes.querySelectorAll('[role="menuitemradio"]')) {
      const mode = button.dataset.mode === 'local' ? ctx.current : 'worktree'
      const selected = mode === ctx.mode
      button.disabled = mode === 'worktree' && !ctx.refs.length
      button.setAttribute('aria-checked', String(selected))
      button.classList.toggle('is-selected', selected)
      button.replaceChildren(icon(mode), element('span', labels[mode], 'truncate'), get('check-icon').content.cloneNode(true))
      button.title = mode === 'worktree' ? labels.worktree : view.thread.worktreePath || view.project.path
    }
    previous.hidden = !ctx.previous
    previous.title = ctx.previous ? ctx.previous.worktreePath + ' · ⌘⇧L' : ''
    get('previousBranch').textContent = ctx.previous?.branch || ''
    place()
  }

  function highlight(button, scroll = false) {
    active?.classList.remove('highlight')
    active = button
    if (!button) return search.removeAttribute('aria-activedescendant')
    button.classList.add('highlight')
    search.setAttribute('aria-activedescendant', button.id)
    if (scroll) button.scrollIntoView({ block: 'nearest' })
  }

  function populateBranches(view, ctx) {
    const { git, project } = view
    const { base, refs, checkout, branch, remote } = ctx
    const key = JSON.stringify([search.value, base, branch, checkout, remote, refs, git.busy, git.loading, git.error])
    if (key === signature) return
    signature = key
    const selectedBefore = active?.dataset.ref
    const query = search.value.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '').replace(/[ \t\n\r\f\v]+/g, '-')
    const needle = fold(query)
    const fragment = document.createDocumentFragment()
    rows = []
    const add = (ref, create = false) => {
      const button = element('button', '', 'cf-dropdown-option')
      button.type = 'button'
      button.tabIndex = -1
      button.id = 'git-ref-' + rows.length
      button.dataset.ref = ref.name
      button.setAttribute('role', 'option')
      button.setAttribute('aria-selected', String(!create && ref.name === branch))
      button.title = [ref.name, ref.worktreePath].filter(Boolean).join('\n')
      if (create) button.dataset.create = 'true'
      const name = create ? '创建新引用“' + ref.name + '”' : ref.name
      button.append(element('span', name, 'truncate'))
      const badge = create ? '' : ref.name === checkout && !ref.isRemote ? '当前' :
        ref.worktreePath && ref.worktreePath !== project.path ? '工作树' : ref.isRemote ? '远端' : ref.isDefault ? '默认' : ''
      if (badge) button.append(element('small', badge))
      rows.push(button)
      fragment.append(button)
    }
    for (const ref of refs) if (fold(ref.name).includes(needle)) add(ref)
    if (query && !base && !view.thread.worktreeUnavailable && !view.thread.worktreeCleaned &&
        !git.loading && !git.error && !refs.some(ref => ref.name === query)) add({ name: query }, true)
    list.replaceChildren(fragment)
    list.hidden = !rows.length
    const note = get('branchNotice')
    note.textContent = git.error || (git.loading ? '正在加载引用…' : rows.length ? '' : '未找到引用。')
    note.hidden = !note.textContent
    get('originOption').hidden = !base || !view.thread.isDraft
    origin.checked = remote
    if (git.busy && document.activeElement === origin) search.focus({ preventScroll: true })
    origin.disabled = !!git.busy
    place()
    const selected = rows.find(row => row.dataset.ref === selectedBefore) || rows.find(row => row.dataset.ref === branch)
    highlight(selected || rows[0], true)
  }

  function chooseBranch(row) {
    if (!row || !rows.includes(row) || menu !== picker || branch.disabled) return
    const ctx = context(workspace.view())
    const name = row.dataset.ref
    const ref = ctx.refs.find(item => item.name === name)
    const create = !!row.dataset.create
    if (!ref && !create) return
    close()
    if (ctx.base && workspace.view().thread.isDraft) workspace.action('setWorkspace', { envMode: 'worktree', branch: name, startFromOrigin: ctx.remote, isRemote: !!ref?.isRemote })
    else if (ctx.base || name !== ctx.checkout || ref?.isRemote) workspace.action('switchBranch', { branch: name, create, isRemote: !!ref?.isRemote })
    get('draft').focus({ preventScroll: true })
  }

  function toggle(button, anchor = button) {
    if (strip.hidden || button.disabled) return
    if (menu && trigger === anchor) return close(true)
    close()
    modelPicker.close()
    trigger = anchor
    menu = button === scope ? modes : picker
    trigger.setAttribute('aria-expanded', 'true')
    menu.hidden = false
    active = null
    search.value = ''
    const view = workspace.view()
    if (menu === modes) {
      populateModes(view, context(view))
      const selected = modes.querySelector('[aria-checked="true"]:enabled') || modes.querySelector('button:enabled')
      selected.focus({ preventScroll: true })
    } else {
      populateBranches(view, context(view))
      search.focus({ preventScroll: true })
    }
    workspace.loadRefs(true)
  }

  function sync(view) {
    const { project, thread, state, ready, running, git = {} } = view
    const owner = ready && state.supportsWorktrees && thread && !project.unavailable ? project.id + '/' + thread.id : null
    if (current !== owner) {
      close()
      current = owner
      if (owner) queueMicrotask(() => { if (current === owner) workspace.loadRefs() })
    }
    strip.hidden = !owner || !(git.isRepo || thread.worktreePath || thread.envMode === 'worktree')
    if (strip.hidden) return close()
    const ctx = context(view)
    const locked = !ready || running || thread.status === 'unknown' || !!thread.preparingWorktree
    scope.disabled = !thread.isDraft || locked || view.busy || !!git.busy
    branch.disabled = locked || view.busy || !!git.busy || !git.isRepo
    scope.classList.toggle('locked', !thread.isDraft)
    if (scope.dataset.mode !== ctx.mode) {
      scope.dataset.mode = ctx.mode
      get('workspaceIcon').replaceChildren(icon(ctx.mode))
    }
    get('workspaceLabel').textContent = ctx.workspaceLabel
    get('branchLabel').textContent = ctx.branchLabel
    scope.title = [ctx.workspaceLabel, !ctx.base && (thread.worktreePath || project.path), thread.isDraft && '⌘⇧X'].filter(Boolean).join(' · ')
    scope.setAttribute('aria-label', '工作区 ' + ctx.workspaceLabel)
    branch.title = [ctx.branchLabel, thread.worktreeUnavailable ? '工作树不可用' :
      locked ? '停止当前轮次后才能切换工作树。' : '⌘⇧G'].join(' · ')
    branch.setAttribute('aria-label', '分支 ' + ctx.branchLabel)
    if (locked || (menu === modes && scope.disabled)) return close()
    if (menu === modes) populateModes(view, ctx)
    if (menu === picker) populateBranches(view, ctx)
  }

  scope.addEventListener('click', () => toggle(scope))
  branch.addEventListener('click', () => toggle(branch))
  modes.addEventListener('click', event => {
    const target = event.target.closest('button')
    if (target && !target.disabled && !modes.hidden && !target.hidden) chooseMode(target.dataset.mode)
  })
  origin.addEventListener('change', () => {
    if (menu !== picker || branch.disabled) return
    const ctx = context(workspace.view())
    if (ctx.base) workspace.action('setWorkspace', { envMode: 'worktree', branch: ctx.branch,
      startFromOrigin: origin.checked, isRemote: ctx.refs.some(r => r.name === ctx.branch && r.isRemote) })
  })
  search.addEventListener('input', () => { active = null; populateBranches(workspace.view(), context(workspace.view())) })
  list.addEventListener('click', event => chooseBranch(event.target.closest('button')))
  list.addEventListener('pointermove', event => {
    const row = event.target.closest('button')
    if (row && row !== active) highlight(row)
  })
  const outside = event => {
    if (menu && !menu.contains(event.target) && !trigger.contains(event.target)) close()
  }
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('focusin', outside)
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || strip.hidden || document.body.classList.contains('show-nav')) return
    const key = event.key
    if (event.metaKey && event.shiftKey && !event.altKey && !event.ctrlKey && !event.repeat) {
      const action = { x: () => toggle(scope), g: () => toggle(branch), l: () => chooseMode('previous') }[key.toLowerCase()]
      if (action) { event.preventDefault(); action() }
    }
  })
  for (const popup of [modes, picker]) popup.addEventListener('keydown', event => {
    event.stopPropagation()
    if (event.isComposing || event.keyCode === 229 || menu !== popup) return
    const key = event.key
    if (key === 'Escape') { event.preventDefault(); close(true); return }
    if (key === 'Enter' && event.target === search) {
      event.preventDefault()
      if (!event.repeat) chooseBranch(active)
      return
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return
    event.preventDefault()
    const options = menu === modes ? [...modes.querySelectorAll('button:enabled:not([hidden])')] : rows
    if (!options.length) return
    const index = options.indexOf(menu === modes ? event.target : active)
    const next = options[(index + (key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]
    if (menu === modes) next?.focus()
    else highlight(next, true)
  })
  window.addEventListener('resize', place)
  window.addEventListener('blur', () => close())
  get('conversation').addEventListener('scroll', place)
  new ResizeObserver(place).observe(strip)
  return { sync, close, openBranch: anchor => toggle(branch, anchor), openWorkspace: anchor => toggle(scope, anchor) }
}
