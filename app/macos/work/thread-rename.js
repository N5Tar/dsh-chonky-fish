// SidebarThreadRow / ThreadRenameInput, T3 Code (MIT, see T3-LICENSE.txt).
export function threadRename(list, workspace) {
  let editing, lastClick
  const buttonFor = id => [...list.querySelectorAll('.thread')].find(el => el.dataset.threadId === id)

  function finish(commit) {
    if (!editing) return
    const { field, threadId, original } = editing
    editing = null // Removing a focused field can synchronously fire blur.
    const title = field.value.trim()
    field.remove()
    const button = buttonFor(threadId)
    button?.classList.remove('renaming')
    // An automatic title may have arrived during editing. Only explicit edits win.
    if (commit && title !== original) workspace.action('renameThread', { threadId, title })
  }

  // Keep the field outside the rows replaced by streaming snapshots so that
  // the current selection, IME composition and undo stack survive a refresh.
  function position() {
    if (!editing) return
    const { threadId, field } = editing
    const button = buttonFor(threadId)
    if (!button || !workspace.view().ready) return finish(false)
    button.classList.add('renaming')
    const label = button.querySelector('.thread-title').getBoundingClientRect()
    const bounds = list.getBoundingClientRect()
    field.style.left = label.left - bounds.left - 4 + 'px'
    field.style.top = label.top - bounds.top + list.scrollTop - 2 + 'px'
    field.style.width = label.width + 8 + 'px'
    field.style.height = label.height + 4 + 'px'
  }
  new ResizeObserver(position).observe(list)

  function start(threadId) {
    const view = workspace.view()
    const thread = view.state.threads.find(row => row.id === threadId)
    const button = buttonFor(threadId)
    if (!view.ready || !thread || thread.isDraft || !button || editing?.threadId === threadId) return
    finish(true)
    const field = document.createElement('input')
    field.className = 'thread-rename'
    field.setAttribute('aria-label', '会话标题')
    field.dir = 'auto'
    field.spellcheck = false
    field.value = thread.title
    field.onfocus = () => field.select()
    field.onblur = () => finish(true)
    field.onkeydown = event => {
      event.stopPropagation()
      if (event.isComposing || event.keyCode === 229 || !['Escape', 'Enter'].includes(event.key)) return
      event.preventDefault()
      finish(event.key === 'Enter')
      buttonFor(threadId)?.focus({ preventScroll: true })
    }
    editing = { field, threadId, original: thread.title }
    button.scrollIntoView({ block: 'nearest' })
    list.append(field)
    position()
    field.focus({ preventScroll: true })
  }

  async function menu(button, x, y) {
    const threadId = button.dataset.threadId
    const bridge = window.webkit?.messageHandlers?.workThreadMenu
    if (!bridge) return start(threadId)
    try {
      const choice = await bridge.postMessage({ action: 'show', x, y })
      if (choice === 'rename') start(threadId)
    } catch { /* window closed while the native menu was tracking */ }
  }

  list.addEventListener('contextmenu', event => {
    const button = event.target.closest('.thread')
    if (!button) return
    event.preventDefault()
    menu(button, event.clientX, event.clientY)
  })
  list.addEventListener('keydown', event => {
    const button = event.target.closest('.thread')
    if (!button || event.isComposing || event.keyCode === 229) return
    if (event.key === 'F2') {
      event.preventDefault()
      start(button.dataset.threadId)
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      const rect = button.getBoundingClientRect()
      menu(button, rect.left + rect.width / 2, rect.top + rect.height / 2)
    }
  })
  function doubleClick(event) {
    const button = event.target.closest('.thread')
    if (!button || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    start(button.dataset.threadId)
  }
  list.addEventListener('dblclick', doubleClick)
  // The first click can replace the selected row, suppressing WebKit's dblclick.
  // macOS also increments the click count across different rows.
  list.addEventListener('click', event => {
    const id = event.target.closest('.thread')?.dataset.threadId
    if (id && event.detail === 2 && lastClick === id) doubleClick(event)
    lastClick = id
  }, true)
  return { position, get threadId() { return editing?.threadId } }
}
