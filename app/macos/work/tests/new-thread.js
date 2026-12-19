(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const get = id => document.getElementById(id)
  const dialog = get('newThreadPicker'), input = get('threadProjectSearch'), draft = get('draftProject')
  const rows = () => [...get('threadProjectList').children]
  const key = (key, extra) => (dialog.open ? input : document).dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
  const cmd = (letter, extra) => key(letter, { metaKey: true, ...extra })
  const label = index => rows()[index].querySelector('.new-thread-label').textContent
  const search = value => {
    input.value = value
    input.dispatchEvent(new Event('input'))
  }
  const state = { revision: 0, projects: [], threads: [], providers: { codex: { available: true } } }
  function receive(type, projectId) {
    const call = type && window.calls.shift()
    check(!type || call?.type === type, 'expected ' + type + ', got ' + JSON.stringify(call))
    state.revision++
    window.receiveWork({ ...(type ? { requestId: call.requestId, ok: true, projectId } : { type: 'update' }),
      state: structuredClone(state) })
    return call
  }
  receive('snapshot')
  check(!get('startScratch').hidden && !get('start').hidden, 'no-project entry missing at first launch')
  get('startScratch').click()
  const scratch = { id: 's', name: '无项目', path: '/scratch', scratch: true }
  state.projects.push(scratch)
  state.supportsWorktrees = true
  receive('openScratch', 's')
  check(!get('draftHeading').hidden && draft.value === 's' && get('directory').title === '' &&
    !window.calls.length, 'scratch did not open a local draft or requested Git discovery')
  state.supportsWorktrees = false
  state.projects = Array.from({ length: 11 }, (_, index) => ({ id: 'p' + index, name: '项目' + index, path: '/目录/test' + index }))
  state.threads.push({ id: 't', projectId: 'p2', title: '消息', provider: 'codex', turnId: 'a', draft: '', status: 'completed',
    messages: [{ role: 'user', id: 'q', text: '测试' }] })
  receive()
  if (innerWidth <= 720) get('menu').click()
  document.querySelector('.thread[data-thread-id=t]').click()
  if (innerWidth <= 720) get('menu').click()
  get('new').click()
  check(dialog.open && document.activeElement === input, 'new thread should open focused search')
  check(dialog.offsetWidth === 576 && dialog.offsetHeight === 420 && dialog.scrollWidth <= dialog.clientWidth, 'picker size ' + dialog.offsetWidth + ' x ' + dialog.offsetHeight)
  check(label(0) === '项目2当前 · 本地 · /目录/test2' && rows()[0].textContent.endsWith('⌘1') && rows()[1].textContent.endsWith('无项目⌥⌘N') &&
    rows()[2].textContent.endsWith('⌘2') && rows()[1].querySelector('.no-project-icon'), 'project order and shortcuts ' + rows().slice(0,3).map(row=>row.textContent))
  check(rows().filter(r => r.querySelector('.new-thread-shortcut')).length === 10, 'number keys stop at 9')
  key('ArrowDown')
  check(input.getAttribute('aria-activedescendant') === rows()[1].id, 'arrow navigation')
  key('Enter', { isComposing: true })
  check(dialog.open && !window.calls.length, 'IME should not submit')
  key('Backspace')
  check(get('threadProjectGroup').textContent === '操作' && get('threadProjectBack').hidden, 'backspace back')
  cmd('n')
  const pin = rows()[4].querySelector('button')
  const name = rows()[4].querySelector('.new-thread-label > div').textContent
  pin.click()
  const pinned = state.projects.find(p => p.name === name)
  pinned.pinned = true
  const call = receive('pinProject')
  check(call.pinned && call.projectId === pinned.id && rows()[4].querySelector('button').ariaPressed === 'true', 'pin changed focus or order')
  key('Escape')
  check(!dialog.open, 'escape')
  cmd('n')
  check(label(1).startsWith(name) && label(2) === '无项目', 'pinned item should move on next open')
  search('目录/test8')
  check(rows().length === 1 && rows()[0].textContent.endsWith('⌘1'), 'filtered shortcut')
  cmd('1')
  check(!dialog.open && draft.value === 'p8' && !window.calls.length, 'shortcut did not choose visible project')
  cmd('n', { shiftKey: true })
  check(!dialog.open && draft.value === 'p8', 'shift current project')
  cmd('n')
  dialog.dispatchEvent(new MouseEvent('click', { clientX: 1, clientY: 1 }))
  check(!dialog.open, 'outside click')
  cmd('Dead', { altKey: true, code: 'KeyN' })
  state.projects.push(scratch)
  receive('openScratch', 's')
  check(!dialog.open && draft.value === 's', 'option shortcut')
  cmd('n')
  check(label(0) === '无项目', 'current scratch first')
  search('none')
  key('Enter')
  check(!dialog.open && draft.value === 's' && !window.calls.length, 'reuse scratch project')
  // Change the target of a filled draft while the scratch project is being opened.
  state.projects = state.projects.filter(p => !p.scratch)
  state.threads = []
  receive()
  check(draft.value === 'p0' && get('draftScratch').offsetWidth > 0, 'missing draft action')
  const editor = get('draft')
  editor.value = '保留当前草稿'
  editor.dispatchEvent(new Event('input'))
  get('draftScratch').click()
  const saved = window.calls[0]
  state.threads.push({ id: saved.threadId, projectId: 'p0', title: '新会话', provider: 'codex',
    draft: saved.draft, isDraft: true, status: 'idle', messages: [], approvals: [] })
  receive('saveSessionDraft', 'p0')
  state.projects.push(scratch)
  receive('openScratch', 's')
  state.threads[0].projectId = 's'
  const moved = receive('moveSessionDraft', 's')
  check(moved.threadId === saved.threadId && moved.targetProjectId === 's' && moved.projectId === 'p0' &&
    draft.value === 's' && !get('draftScratch').offsetWidth && get('scratchHeading').offsetWidth &&
    editor.value === '保留当前草稿' && !window.calls.length, 'scratch move lost draft')
  get('send').click()
  check(window.calls[0]?.type === 'startTurn' && window.calls[0].draft === saved.draft &&
    window.calls[0].threadId === saved.threadId, 'first scratch turn')
  return true
})()
