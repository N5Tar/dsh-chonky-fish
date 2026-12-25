(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const query = selector => document.querySelector(selector)
  const channel = new MessageChannel()
  const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(resolve => { channel.port1.onmessage = resolve; channel.port2.postMessage(null) }) } }
  const next = action => {
    const command = window.calls.shift()
    check(command?.type === 'tasks' && command.input.action === action, 'Expected task action ' + action + ', got ' + JSON.stringify(command))
    return command
  }
  const row = { projectId: 'p', name: 'Docs', path: '/tmp/docs', adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs', assignee: 'owner', authenticatedUser: 'owner', autoDispatch: false, initialized: true }
  const task = { id: 'task-race', projectId: 'p', adapter: 'github', number: '42', title: 'Waiting task', body: 'Task body', status: 'needs_human', activeTurnId: 'turn-live', remoteState: 'open', threadId: 'task-thread', branch: '', prUrl: '' }
  const state = { revision: 1, taskRevision: 1, tasksEnabled: true, projects: [{ id: 'p', name: 'Docs', path: '/tmp/docs' }], threads: [{ id: 'task-thread', projectId: 'p', provider: 'codex', title: 'Task thread', status: 'completed', messages: [] }], providers: { codex: { available: true } }, supportsSettlement: true }
  let taskRows = [structuredClone(task)]
  let currentTask = taskRows[0]
  const listed = () => ({ projects: [{ ...structuredClone(row), config: structuredClone(row) }], tasks: structuredClone(taskRows) })
  const detail = (id = currentTask.id) => ({ task: structuredClone(taskRows.find(item => item.id === id) || currentTask), comments: [], delivery: { available: true, commits: [] } })
  async function ack(command, data) {
    state.revision++
    window.receiveWork({ requestId: command.requestId, ok: true, state: structuredClone(state), data })
    await settle()
  }
  async function pushList() { const list = next('list'); await ack(list, listed()) }
  async function drainLists() {
    await settle()
    while (window.calls[0]?.type === 'tasks' && window.calls[0]?.input.action === 'list') await pushList()
  }
  async function drainRefreshes() {
    for (let attempt = 0; attempt < 12; attempt++) {
      await settle()
      const command = window.calls[0]
      if (command?.type !== 'tasks' || !['list', 'read'].includes(command.input.action)) return
      window.calls.shift()
      await ack(command, command.input.action === 'list' ? listed() : detail(command.input.taskId))
    }
    check(false, 'task refresh did not become idle')
  }

  const startup = window.calls.shift()
  check(startup, 'missing initial workspace request')
  await ack(startup, {})
  await drainRefreshes()
  check(query('#taskToast').hidden, 'initial list load must never pop #taskToast for existing needs_human tasks')
  query('#tasksNav').click(); await settle()
  await drainLists()
  const item = query('.task-list-row')
  check(item, 'task row did not render')
  item.click(); await settle()
  check(query('.task-detail-loading') && !query('.task-empty-state'),
    'opening a task must display loading skeleton instead of empty state')
  const firstRead = next('read')
  await ack(firstRead, detail())
  check(query('.task-status.needs_human') && [...document.querySelectorAll('.task-sheet-head button')].some(button => button.textContent),
    'needs_human with activeTurnId did not render task controls')
  const cancel = [...document.querySelectorAll('.task-sheet-head button')].find(button => button.textContent.includes('取消'))
  check(cancel, 'needs_human active turn did not show a stop button')
  cancel.click(); cancel.click(); await settle()
  const cancelRequest = next('cancel')
  check(cancelRequest.input.taskId === currentTask.id, 'stop request targeted a different task')
  currentTask = { ...currentTask, status: 'inbox', activeTurnId: '' }
  taskRows = [structuredClone(currentTask)]
  await ack(cancelRequest, { task: structuredClone(currentTask) })
  await pushList()
  const afterCancelRead = next('read')
  await ack(afterCancelRead, detail())
  check(!window.calls.some(command => command.type === 'tasks' && command.input.action === 'cancel'), 'repeated click emitted a duplicate stop request')

  currentTask = { ...currentTask, status: 'running', activeTurnId: 'turn-new' }
  taskRows = [structuredClone(currentTask)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await pushList()
  const refreshedRead = next('read')
  await ack(refreshedRead, detail())
  check(query('.task-status.running') && [...document.querySelectorAll('.task-sheet-head button')].some(button => button.textContent.includes('取消')),
    'taskRevision push did not refresh the selected task status and controls')

  // Staying on the same task work sheet must not pop #taskToast when status transitions to needs_human.
  currentTask = { ...currentTask, status: 'needs_human', activeTurnId: '' }
  taskRows = [structuredClone(currentTask)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  check(query('#taskToast').hidden, 'status transition on the currently open task sheet must not pop #taskToast')

  // Slow reply feedback: double click emits single comment request and disables controls with spinner.
  const replyInput = query('.task-reply-input')
  const sendReply = [...document.querySelectorAll('.task-reply-foot button')].find(btn => btn.textContent.includes('发送回复'))
  check(replyInput && sendReply, 'reply controls missing')
  replyInput.value = 'Please continue'
  replyInput.dispatchEvent(new Event('input', { bubbles: true }))
  sendReply.click(); sendReply.click(); await settle()
  const commentReq = next('comment')
  const sendingBtn = [...document.querySelectorAll('.task-reply-foot button')].find(btn => btn.textContent.includes('发送中'))
  check(sendingBtn && sendingBtn.disabled && sendingBtn.querySelector('.task-btn-spinner') && query('.task-reply-input').disabled,
    'sending reply must disable textarea and show spinner label')
  check(!window.calls.some(command => command.type === 'tasks' && command.input.action === 'comment'),
    'double clicking reply emitted duplicate comment request')
  await ack(commentReq, { comment: { id: 'c1', taskId: currentTask.id, body: 'Please continue', role: 'human', syncState: 'synced' } })
  await drainRefreshes()

  await drainRefreshes()
  query('#taskSync').click(); await settle()
  const sync = next('sync')
  query('#taskNew').click(); await settle()
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await ack(sync, { added: 0, updated: 0 })
  await pushList()
  if (window.calls[0]?.input?.action === 'list') await pushList()
  check(query('.task-form h1'), 'new task form was replaced by a stale selected-task response')

  // Critical race: taskRevision pushes concurrently during create + queued refresh must NOT swallow navigation to the new task.
  const newTitle = query('.task-content input:not([type=checkbox])')
  const newBody = query('.task-content textarea')
  check(newTitle && newBody, 'new task inputs missing')
  newTitle.value = 'Race-safe created task'
  newTitle.dispatchEvent(new Event('input', { bubbles: true }))
  newBody.value = 'Must navigate after concurrent refresh.'
  newBody.dispatchEvent(new Event('input', { bubbles: true }))
  const createBtn = [...document.querySelectorAll('.task-form-actions button')].find(btn => btn.textContent.includes('创建'))
  check(createBtn, 'create button missing')
  createBtn.click(); await settle()
  const createReq = next('create')
  const creatingBtn = [...document.querySelectorAll('.task-form-actions button')].find(btn => btn.textContent.includes('创建中'))
  check(creatingBtn && creatingBtn.disabled && creatingBtn.querySelector('.task-btn-spinner'),
    'create button must stay disabled with spinner while in flight')

  // Push taskRevision BEFORE acking create.
  const createdTask = { id: 'task-created-race', projectId: 'p', adapter: 'github', number: '99', title: 'Race-safe created task', body: 'Must navigate after concurrent refresh.', status: 'inbox', activeTurnId: '', remoteState: 'open', threadId: null, branch: '', prUrl: '' }
  taskRows = [structuredClone(currentTask), structuredClone(createdTask)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()

  // Ack create, and immediately push ANOTHER taskRevision to trigger queued refresh!
  await ack(createReq, { task: structuredClone(createdTask) })
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainLists()
  const createdRead = window.calls.find(command => command.type === 'tasks' && command.input.action === 'read' && command.input.taskId === createdTask.id)
  check(createdRead, 'concurrent taskRevision refresh swallowed navigation to the newly created task')
  check(query('.task-detail-loading') && !query('.task-empty-state'),
    'pending navigation to newly created task must show skeleton instead of empty state')
  await drainRefreshes()
  check(query('.task-work-sheet h1')?.textContent === createdTask.title,
    'newly created task work sheet did not render after concurrent refresh')
  check(query('.task-preparing-banner'), 'newly created auto-dispatch task must show preparing banner')

  // Verify draft was cleared immediately after create succeeded.
  query('#taskNew').click(); await settle()
  check(query('.task-content input:not([type=checkbox])')?.value === '' && query('.task-content textarea')?.value === '',
    'new task draft must be cleared after creation succeeds')

  // Verify switching to another task shows toast when an inactive task transitions to in_review, and View jumps to it.
  await drainRefreshes()
  taskRows = [{ ...currentTask, status: 'in_review' }, structuredClone(createdTask)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  const toast = query('#taskToast')
  check(toast && !toast.hidden && toast.textContent.includes('#42'), 'background transition to in_review must pop #taskToast')
  check(document.documentElement.scrollWidth <= innerWidth, '#taskToast must not overflow horizontally')
  const viewBtn = toast.querySelector('.task-toast-actions .cf-btn.is-primary')
  check(viewBtn, '#taskToast must offer a View button')
  viewBtn.click(); await settle()
  await drainRefreshes()
  check(toast.hidden && query('.task-work-sheet h1')?.textContent === currentTask.title,
    'clicking View in #taskToast must dismiss toast and open the target task sheet')

  // P2 fix 1: #taskToast must NOT disturb when viewing the task's linked session.
  query('#sessionsNav').click(); await settle()
  const linkedSessionRow = [...document.querySelectorAll('.thread-item, #projects button')].find(el => el.textContent.includes('Task thread'))
  check(linkedSessionRow, 'linked task session row not found in sidebar')
  linkedSessionRow.click(); await settle()
  check(!query('#taskLinkBar').hidden && query('#taskLinkBar').textContent.includes('#42'),
    '#taskLinkBar must be visible while viewing the linked session')
  taskRows = [{ ...currentTask, status: 'needs_human' }, structuredClone(createdTask)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  check(query('#taskToast').hidden,
    'status transition on the currently viewed linked session must not pop #taskToast')
  // An unrelated task transitioning while viewing task-thread must still pop #taskToast.
  taskRows = [{ ...currentTask, status: 'needs_human' }, { ...createdTask, status: 'in_review' }]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  check(!query('#taskToast').hidden && query('#taskToast').textContent.includes('#99'),
    'unrelated task transitioning while viewing a linked session must still pop #taskToast')
  query('#taskToast .task-toast-close').click(); await settle()

  // P2 fix 2a: leaving new form for sessions while create is in-flight must NOT yank user back to task detail.
  query('#tasksNav').click(); await settle()
  await drainRefreshes()
  query('#taskNew').click(); await settle()
  const awayTitle = query('.task-content input:not([type=checkbox])')
  const awayBody = query('.task-content textarea')
  awayTitle.value = 'Away during create'
  awayTitle.dispatchEvent(new Event('input', { bubbles: true }))
  awayBody.value = 'Draft should still clear.'
  awayBody.dispatchEvent(new Event('input', { bubbles: true }))
  ;[...document.querySelectorAll('.task-form-actions button')].find(btn => btn.textContent.includes('创建')).click()
  await settle()
  const createAwayReq = next('create')
  query('#sessionsNav').click(); await settle()
  const awayTask = { id: 'task-away', projectId: 'p', adapter: 'github', number: '100', title: 'Away during create', body: 'Draft should still clear.', status: 'inbox', activeTurnId: '', remoteState: 'open', threadId: null, branch: '', prUrl: '' }
  taskRows = [structuredClone(taskRows[0]), structuredClone(taskRows[1]), structuredClone(awayTask)]
  await ack(createAwayReq, { task: structuredClone(awayTask) })
  await drainRefreshes()
  check(query('#tasksPage').hidden && !query('#projects').hidden,
    'create resolving after switching to sessions must not yank the user back to task mode')
  check(!window.calls.some(command => command.type === 'tasks' && command.input.action === 'read' && command.input.taskId === awayTask.id),
    'create resolving after switching to sessions must not emit detail read for the new task')

  // Draft must still be cleared, and P2 fix 2b: switching to another task during create must NOT hijack that task sheet.
  query('#tasksNav').click(); await settle()
  await drainRefreshes()
  query('#taskNew').click(); await settle()
  check(query('.task-content input:not([type=checkbox])')?.value === '' && query('.task-content textarea')?.value === '',
    'new task draft must still clear when create succeeded after leaving the form')
  const switchTitle = query('.task-content input:not([type=checkbox])')
  switchTitle.value = 'Switched during create'
  switchTitle.dispatchEvent(new Event('input', { bubbles: true }))
  ;[...document.querySelectorAll('.task-form-actions button')].find(btn => btn.textContent.includes('创建')).click()
  await settle()
  const createSwitchReq = next('create')
  const existingRow = [...document.querySelectorAll('.task-list-row')].find(el => el.textContent.includes('Waiting task'))
  check(existingRow, 'existing task row missing during create switch test')
  existingRow.click(); await settle()
  await drainRefreshes()
  check(query('.task-work-sheet h1')?.textContent === currentTask.title,
    'clicking another task while create is in-flight must open the clicked task')
  const switchedTask = { id: 'task-switched', projectId: 'p', adapter: 'github', number: '101', title: 'Switched during create', body: '', status: 'inbox', activeTurnId: '', remoteState: 'open', threadId: null, branch: '', prUrl: '' }
  taskRows = [...taskRows, structuredClone(switchedTask)]
  await ack(createSwitchReq, { task: structuredClone(switchedTask) })
  await drainRefreshes()
  check(query('.task-work-sheet h1')?.textContent === currentTask.title,
    'create resolving after switching to another task must not hijack the open task work sheet')
  check(!window.calls.some(command => command.type === 'tasks' && command.input.action === 'read' && command.input.taskId === switchedTask.id),
    'create resolving after switching to another task must not emit detail read for the created task')

  // P1-09: slow initial read receiving a newer taskRevision must re-read latest detail instead of showing stale data.
  const slowTask = { id: 'task-slow-read', projectId: 'p', adapter: 'github', number: '102', title: 'Slow detail race v1', body: 'Initial body', status: 'inbox', activeTurnId: '', remoteState: 'open', threadId: null, branch: '', prUrl: '' }
  taskRows = [...taskRows, structuredClone(slowTask)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  const slowRow = [...document.querySelectorAll('.task-list-row')].find(el => el.textContent.includes('Slow detail race v1'))
  check(slowRow, 'slow race task row missing')
  slowRow.click(); await settle()
  const slowRead1 = next('read')
  check(slowRead1.input.taskId === slowTask.id, 'expected initial read for slow task')
  check(query('.task-detail-loading'), 'initial read should render loading skeleton')
  const updatedSlowTask = { ...slowTask, title: 'Slow detail race v2', status: 'running', activeTurnId: 'turn-slow-2' }
  taskRows = taskRows.map(item => item.id === slowTask.id ? structuredClone(updatedSlowTask) : item)
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  const slowList = next('list')
  await ack(slowList, listed())
  check(!window.calls.some(command => command.type === 'tasks' && command.input.action === 'read'),
    'revision refresh during slow initial read must not issue a parallel read')
  await ack(slowRead1, { task: structuredClone(slowTask), comments: [], delivery: { available: true, commits: [] } })
  check(query('.task-detail-loading') && !query('.task-status.inbox'),
    'stale initial read must not overwrite UI before follow-up read finishes')
  const slowRead2 = next('read')
  check(slowRead2.input.taskId === slowTask.id, 'completing slow initial read must immediately re-read latest detail')
  await ack(slowRead2, { task: structuredClone(updatedSlowTask), comments: [], delivery: { available: true, commits: [] } })
  check(query('.task-work-sheet h1')?.textContent === 'Slow detail race v2' && query('.task-status.running'),
    'follow-up read must render latest task title and status')
  check(!window.calls.some(command => command.type === 'tasks' && ['list', 'read'].includes(command.input.action)),
    're-reading stale detail must settle without extra refresh loops')

  // P1-10: taskRevision rolling back from 12 to 0 (host restart) must trigger exactly one clean refresh, never loop.
  state.taskRevision = 12
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  state.taskRevision = 0
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  const restartList = next('list')
  await ack(restartList, listed())
  const restartRead = next('read')
  check(restartRead.input.taskId === slowTask.id, 'host restart refresh should reload selected task detail once')
  await ack(restartRead, detail(slowTask.id))
  await settle()
  check(!window.calls.some(command => command.type === 'tasks' && ['list', 'read'].includes(command.input.action)),
    'taskRevision rollback from 12 to 0 must settle after a single refresh without looping')

  // P1-11: window focus and visibilitychange must recover a failed background revision refresh.
  state.taskRevision = 1
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  const failedFocusList = next('list')
  window.receiveWork({ requestId: failedFocusList.requestId, ok: false, error: 'temporary failure', state: structuredClone(state) })
  await settle()
  check(!window.calls.some(command => command.type === 'tasks' && command.input.action === 'list'),
    'failed background refresh must not spin tightly')
  window.dispatchEvent(new Event('focus'))
  await settle()
  const recoveredFocusList = next('list')
  await ack(recoveredFocusList, listed())
  await drainRefreshes()
  state.taskRevision = 2
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  const failedVisList = next('list')
  window.receiveWork({ requestId: failedVisList.requestId, ok: false, error: 'temporary failure', state: structuredClone(state) })
  await settle()
  const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
  try {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    check(!window.calls.some(command => command.type === 'tasks' && command.input.action === 'list'),
      'visibilitychange while hidden must not trigger recovery refresh')
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
  } finally {
    if (originalVisibility) Object.defineProperty(document, 'visibilityState', originalVisibility)
    else delete document.visibilityState
  }
  const recoveredVisList = next('list')
  await ack(recoveredVisList, listed())
  await drainRefreshes()
  window.dispatchEvent(new Event('focus'))
  await settle()
  check(!window.calls.some(command => command.type === 'tasks' && command.input.action === 'list'),
    'focus must not emit redundant list request when already synced')

  // Backend task.queued === true locks duplicate dispatch and model picker, exposing cancel.
  const queuedTask = { id: 'task-queued', projectId: 'p', adapter: 'github', number: '103', title: 'Queued task', body: '', status: 'inbox', queued: true, activeTurnId: '', remoteState: 'open', threadId: null, branch: '', prUrl: '' }
  taskRows = [...taskRows, structuredClone(queuedTask)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  const queuedRow = [...document.querySelectorAll('.task-list-row')].find(el => el.textContent.includes('Queued task'))
  check(queuedRow, 'queued task row missing')
  queuedRow.click(); await settle()
  await ack(next('read'), detail(queuedTask.id))
  check(query('.task-preparing-banner'), 'task.queued === true must display preparing banner')
  check(query('[data-task-model-picker="dispatch"] [data-field="provider"]').disabled,
    'task.queued === true must disable execution model selector')
  const queuedDispatchBtn = [...document.querySelectorAll('.task-sheet-head button')].find(btn => btn.textContent.includes('派发中'))
  check(queuedDispatchBtn && queuedDispatchBtn.disabled && queuedDispatchBtn.querySelector('.task-btn-spinner'),
    'task.queued === true must disable duplicate dispatch button')
  const queuedCancelBtn = [...document.querySelectorAll('.task-sheet-head button')].find(btn => btn.textContent.trim() === '取消')
  check(queuedCancelBtn && !queuedCancelBtn.disabled, 'task.queued === true must expose cancel button')
  queuedCancelBtn.click(); await settle()
  const queuedCancelReq = next('cancel')
  check(queuedCancelReq.input.taskId === queuedTask.id, 'queued cancel targeted wrong task')
  taskRows = taskRows.map(item => item.id === queuedTask.id ? { ...item, queued: false } : item)
  await ack(queuedCancelReq, { task: structuredClone(taskRows.find(item => item.id === queuedTask.id)) })
  await drainRefreshes()
  check(!query('.task-preparing-banner') && !query('[data-task-model-picker="dispatch"] [data-field="provider"]').disabled,
    'cancelling queued task must restore editable model selector and clear preparing banner')

  // Concurrent per-task approve: completing task A must not close task B confirm bar or clear task B approving state.
  const approveA = { id: 'task-approve-a', projectId: 'p', adapter: 'github', number: '104', title: 'Approve A', body: '', status: 'in_review', activeTurnId: '', remoteState: 'open', threadId: null, branch: 'feat/approve-a', prUrl: '' }
  const approveB = { id: 'task-approve-b', projectId: 'p', adapter: 'github', number: '105', title: 'Approve B', body: '', status: 'in_review', activeTurnId: '', remoteState: 'open', threadId: null, branch: 'feat/approve-b', prUrl: '' }
  const approveC = { id: 'task-approve-c', projectId: 'p', adapter: 'github', number: '106', title: 'Approve C', body: '', status: 'in_review', activeTurnId: '', remoteState: 'open', threadId: null, branch: 'feat/approve-c', prUrl: '' }
  taskRows = [...taskRows, structuredClone(approveA), structuredClone(approveB), structuredClone(approveC)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  const clickTaskRow = async title => {
    const target = [...document.querySelectorAll('.task-list-row')].find(el => el.textContent.includes(title))
    check(target, 'task row missing: ' + title)
    target.click(); await settle()
    await drainRefreshes()
  }
  await clickTaskRow('Approve A')
  ;[...document.querySelectorAll('.task-sheet-head button')].find(btn => btn.textContent.includes('验收通过')).click(); await settle()
  ;[...document.querySelectorAll('.task-confirm button')].find(btn => btn.textContent.includes('确认')).click(); await settle()
  const approveAReq = next('approve')
  check(approveAReq.input.taskId === approveA.id, 'expected approve for task A')
  await clickTaskRow('Approve B')
  ;[...document.querySelectorAll('.task-sheet-head button')].find(btn => btn.textContent.includes('验收通过')).click(); await settle()
  const bTitleInput = query('.task-confirm input')
  check(bTitleInput, 'task B confirm bar did not open while task A approve is in flight')
  bTitleInput.value = 'Edited PR B title'
  bTitleInput.dispatchEvent(new Event('input', { bubbles: true })); await settle()
  taskRows = taskRows.map(item => item.id === approveA.id ? { ...item, status: 'done', prUrl: 'https://github.com/acme/docs/pull/104' } : item)
  await ack(approveAReq, { task: structuredClone(taskRows.find(item => item.id === approveA.id)), pr: { number: '104', url: 'https://github.com/acme/docs/pull/104' } })
  await drainRefreshes()
  check(query('.task-confirm') && query('.task-confirm input')?.value === 'Edited PR B title',
    'task A approve completing must not close task B confirm bar or clear task B draft')
  ;[...document.querySelectorAll('.task-confirm button')].find(btn => btn.textContent.includes('确认')).click(); await settle()
  const approveBReq = next('approve')
  check(approveBReq.input.taskId === approveB.id, 'expected approve for task B')
  await clickTaskRow('Approve C')
  ;[...document.querySelectorAll('.task-sheet-head button')].find(btn => btn.textContent.includes('验收通过')).click(); await settle()
  ;[...document.querySelectorAll('.task-confirm button')].find(btn => btn.textContent.includes('确认')).click(); await settle()
  const approveCReq = next('approve')
  check(approveCReq.input.taskId === approveC.id, 'expected approve for task C')
  taskRows = taskRows.map(item => item.id === approveC.id ? { ...item, status: 'done', prUrl: 'https://github.com/acme/docs/pull/106' } : item)
  await ack(approveCReq, { task: structuredClone(taskRows.find(item => item.id === approveC.id)), pr: { number: '106', url: 'https://github.com/acme/docs/pull/106' } })
  await drainRefreshes()
  await clickTaskRow('Approve B')
  const bConfirmBusy = [...document.querySelectorAll('.task-confirm button')].find(btn => btn.textContent.includes('创建 PR 中'))
  check(bConfirmBusy && bConfirmBusy.disabled && query('.task-confirm input')?.value === 'Edited PR B title',
    'task C approve completing must not clear task B approving busy state or confirm bar')
  taskRows = taskRows.map(item => item.id === approveB.id ? { ...item, status: 'done', prUrl: 'https://github.com/acme/docs/pull/105' } : item)
  await ack(approveBReq, { task: structuredClone(taskRows.find(item => item.id === approveB.id)), pr: { number: '105', url: 'https://github.com/acme/docs/pull/105' } })
  await drainRefreshes()
  check(!query('.task-confirm'), 'task B approve completing must close task B confirm bar')

  // P1-09b: if follow-up read after stale initial read fails, never backfill stale fallbackResult (e.g. unqueued state).
  const staleQueuedBase = { id: 'task-stale-queued', projectId: 'p', adapter: 'github', number: '107', title: 'Stale fallback guard', body: 'Old body', status: 'inbox', queued: false, activeTurnId: '', remoteState: 'open', threadId: null, branch: '', prUrl: '' }
  taskRows = [...taskRows, structuredClone(staleQueuedBase)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  const staleQueuedRow = [...document.querySelectorAll('.task-list-row')].find(el => el.textContent.includes('Stale fallback guard'))
  check(staleQueuedRow, 'stale fallback guard task row missing')
  staleQueuedRow.click(); await settle()
  const staleQueuedRead1 = next('read')
  taskRows = taskRows.map(item => item.id === staleQueuedBase.id ? { ...item, queued: true } : item)
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await ack(next('list'), listed())
  await ack(staleQueuedRead1, { task: structuredClone(staleQueuedBase), comments: [], delivery: { available: true, commits: [] } })
  const staleQueuedRead2 = next('read')
  check(staleQueuedRead2.input.taskId === staleQueuedBase.id, 'expected follow-up read for stale queued guard task')
  state.revision++
  window.receiveWork({ requestId: staleQueuedRead2.requestId, ok: false, error: 'detail reload failed', state: structuredClone(state) })
  await settle()
  check(!query('.task-work-sheet') && !query('[data-task-model-picker="dispatch"]'),
    'failed follow-up read must never fall back to stale unqueued detail')
  check(query('.task-empty-state')?.textContent.includes('detail reload failed'),
    'failed follow-up read must display a clear error prompt instead of stale detail')

  // UI-01: concurrent retryComment across tasks A and B must keep A's retry and send buttons locked until A completes.
  const retryTaskA = { id: 'task-retry-a', projectId: 'p', adapter: 'github', number: '108', title: 'Retry Comment A', body: '', status: 'needs_human', activeTurnId: '', remoteState: 'open', threadId: null, branch: '', prUrl: '' }
  const retryTaskB = { id: 'task-retry-b', projectId: 'p', adapter: 'github', number: '109', title: 'Retry Comment B', body: '', status: 'needs_human', activeTurnId: '', remoteState: 'open', threadId: null, branch: '', prUrl: '' }
  const retryComments = {
    [retryTaskA.id]: [{ id: 'cid-a', taskId: retryTaskA.id, author: 'owner', role: 'human', body: 'Retry A body', local: true, syncState: 'failed', canRetry: true }],
    [retryTaskB.id]: [{ id: 'cid-b', taskId: retryTaskB.id, author: 'owner', role: 'human', body: 'Retry B body', local: true, syncState: 'failed', canRetry: true }],
  }
  taskRows = [...taskRows, structuredClone(retryTaskA), structuredClone(retryTaskB)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  const openRetryTask = async (title, taskId) => {
    const target = [...document.querySelectorAll('.task-list-row')].find(el => el.textContent.includes(title))
    check(target, 'retry task row missing: ' + title)
    target.click(); await settle()
    const readReq = next('read')
    await ack(readReq, { task: structuredClone(taskRows.find(item => item.id === taskId)), comments: structuredClone(retryComments[taskId]), delivery: { available: true, commits: [] } })
  }
  await openRetryTask('Retry Comment A', retryTaskA.id)
  const retryBtnA = query('[data-action="retry-comment"][data-comment-id="cid-a"]')
  check(retryBtnA && !retryBtnA.disabled, 'task A retry comment button missing')
  retryBtnA.click(); await settle()
  const retryReqA = next('retryComment')
  check(retryReqA.input.taskId === retryTaskA.id && retryReqA.input.commentId === 'cid-a', 'unexpected retryComment request for task A')
  await openRetryTask('Retry Comment B', retryTaskB.id)
  const retryBtnB = query('[data-action="retry-comment"][data-comment-id="cid-b"]')
  check(retryBtnB && !retryBtnB.disabled, 'task B retry comment button must stay enabled while task A is retrying')
  retryBtnB.click(); await settle()
  const retryReqB = next('retryComment')
  check(retryReqB.input.taskId === retryTaskB.id && retryReqB.input.commentId === 'cid-b', 'unexpected retryComment request for task B')
  await openRetryTask('Retry Comment A', retryTaskA.id)
  const retryBtnAAfterSwitch = query('[data-action="retry-comment"][data-comment-id="cid-a"]')
  const sendBtnAWhileRetrying = query('.task-reply-foot .cf-btn.is-primary')
  check(retryBtnAAfterSwitch && retryBtnAAfterSwitch.disabled && retryBtnAAfterSwitch.querySelector('.task-btn-spinner'),
    'returning to task A while task B retries must keep task A retry button disabled with spinner')
  check(sendBtnAWhileRetrying && sendBtnAWhileRetrying.disabled,
    'returning to task A while task A retry is in flight must keep task A send button disabled')
  const drainRetryRefreshes = async () => {
    for (let i = 0; i < 8; i++) {
      await settle()
      const cmd = window.calls[0]
      if (cmd?.type !== 'tasks' || !['list', 'read'].includes(cmd.input.action)) return
      window.calls.shift()
      await ack(cmd, cmd.input.action === 'list'
        ? listed()
        : { task: structuredClone(taskRows.find(item => item.id === cmd.input.taskId)), comments: structuredClone(retryComments[cmd.input.taskId] || []), delivery: { available: true, commits: [] } })
    }
    check(false, 'retryComment refresh did not settle')
  }
  retryComments[retryTaskB.id] = [{ ...retryComments[retryTaskB.id][0], syncState: 'synced', canRetry: false }]
  await ack(retryReqB, { comment: structuredClone(retryComments[retryTaskB.id][0]) })
  await drainRetryRefreshes()
  const retryBtnAAfterB = query('[data-action="retry-comment"][data-comment-id="cid-a"]')
  const sendBtnAAfterB = query('.task-reply-foot .cf-btn.is-primary')
  check(retryBtnAAfterB && retryBtnAAfterB.disabled && retryBtnAAfterB.querySelector('.task-btn-spinner'),
    'task B retry completing must not clear task A retry button lock')
  check(sendBtnAAfterB && sendBtnAAfterB.disabled,
    'task B retry completing must not unlock task A send button')
  retryComments[retryTaskA.id] = [{ ...retryComments[retryTaskA.id][0], syncState: 'synced', canRetry: false }]
  await ack(retryReqA, { comment: structuredClone(retryComments[retryTaskA.id][0]) })
  await drainRetryRefreshes()
  const sendBtnAAfterA = query('.task-reply-foot .cf-btn.is-primary')
  check(sendBtnAAfterA && !sendBtnAAfterA.disabled, 'completing task A retry must re-enable task A send button')

  // P1-A: new list status (running -> in_review) with failed detail reload must never unlock approval against old delivery evidence.
  const p1aV1 = { id: 'task-p1a', projectId: 'p', adapter: 'github', number: '110', title: 'P1-A delivery guard', body: '', status: 'running', activeTurnId: 'turn-p1a', remoteState: 'open', threadId: null, branch: 'feat/p1a', prUrl: '', updatedAt: 100 }
  const p1aV2 = { ...p1aV1, status: 'in_review', activeTurnId: '', updatedAt: 200 }
  const p1aV3 = { ...p1aV2, updatedAt: 300 }
  taskRows = [...taskRows, structuredClone(p1aV1)]
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await drainRefreshes()
  const p1aRow = [...document.querySelectorAll('.task-list-row')].find(el => el.textContent.includes('P1-A delivery guard'))
  check(p1aRow, 'P1-A task row missing')
  p1aRow.click(); await settle()
  await ack(next('read'), { task: structuredClone(p1aV1), comments: [], delivery: { isGit: true, available: true, defaultBase: 'main', commits: [{ sha: 'aaa1111', message: 'old v1 commit' }] } })
  check(query('.task-status.running'), 'P1-A initial detail should render running')
  taskRows = taskRows.map(item => item.id === p1aV1.id ? structuredClone(p1aV2) : item)
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await ack(next('list'), listed())
  const p1aReadFail = next('read')
  state.revision++
  window.receiveWork({ requestId: p1aReadFail.requestId, ok: false, error: 'delivery read failed', state: structuredClone(state) })
  await settle()
  check(!query('.task-work-sheet .task-status.in_review') && query('.task-work-sheet .task-status.running'),
    'P1-A failed detail read must not promote stale detail.task status to in_review')
  check(query('[data-notice="stale-delivery"]')?.textContent.includes('任务状态已更新，请刷新最新交付记录后再验收'),
    'P1-A failed detail read must show stale delivery warning')
  const p1aApproveEarly = [...document.querySelectorAll('.task-sheet-head button')].find(btn => btn.textContent.includes('验收通过') || btn.textContent.includes('验收关闭'))
  check(!p1aApproveEarly || p1aApproveEarly.disabled, 'P1-A must not unlock approve button on stale v1 delivery')
  check(!window.calls.some(cmd => cmd.type === 'tasks' && cmd.input.action === 'approve'), 'P1-A must emit zero approve requests while stale')

  // Recover with a successful v2 read containing fresh delivery commits -> approval now unlocks.
  window.dispatchEvent(new Event('focus'))
  await settle()
  await ack(next('list'), listed())
  const p1aReadOk = next('read')
  await ack(p1aReadOk, { task: structuredClone(p1aV2), comments: [], delivery: { isGit: true, available: true, defaultBase: 'main', commits: [{ sha: 'bbb2222', message: 'fresh v2 commit' }] } })
  check(query('.task-work-sheet .task-status.in_review') && !query('[data-notice="stale-delivery"]'),
    'P1-A successful v2 read must render in_review and clear stale delivery warning')
  const p1aApproveReady = [...document.querySelectorAll('.task-sheet-head button')].find(btn => btn.textContent.includes('验收通过'))
  check(p1aApproveReady && !p1aApproveReady.disabled, 'P1-A successful v2 read must unlock approve button')

  // Open confirm bar on v2, then advance list to v3 with failed read -> both header and confirm buttons must lock.
  p1aApproveReady.click(); await settle()
  check(query('.task-confirm'), 'P1-A confirm bar should open on verified v2 detail')
  taskRows = taskRows.map(item => item.id === p1aV1.id ? structuredClone(p1aV3) : item)
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await ack(next('list'), listed())
  const p1aReadV3Fail = next('read')
  state.revision++
  window.receiveWork({ requestId: p1aReadV3Fail.requestId, ok: false, error: 'v3 delivery read failed', state: structuredClone(state) })
  await settle()
  const p1aHeaderV3 = [...document.querySelectorAll('.task-sheet-head button')].find(btn => btn.textContent.includes('验收通过'))
  const p1aConfirmV3 = [...document.querySelectorAll('.task-confirm button')].find(btn => btn.textContent.includes('确认'))
  check(p1aHeaderV3?.disabled && p1aConfirmV3?.disabled,
    'P1-A stale v3 delivery must disable both approve header button and confirm button')
  check(query('[data-notice="stale-delivery"]'), 'P1-A stale v3 delivery must show stale delivery warning')
  p1aConfirmV3.click(); await settle()
  check(!window.calls.some(cmd => cmd.type === 'tasks' && cmd.input.action === 'approve'),
    'P1-A clicking disabled confirm button on stale delivery must emit zero approve requests')
  window.dispatchEvent(new Event('focus'))
  await settle()
  await ack(next('list'), listed())
  await ack(next('read'), { task: structuredClone(p1aV3), comments: [], delivery: { isGit: true, available: true, defaultBase: 'main', commits: [{ sha: 'ccc3333', message: 'fresh v3 commit' }] } })
  const p1aConfirmRecovered = [...document.querySelectorAll('.task-confirm button')].find(btn => btn.textContent.includes('确认'))
  check(p1aConfirmRecovered && !p1aConfirmRecovered.disabled && !query('[data-notice="stale-delivery"]'),
    'P1-A successful v3 read must re-enable confirm button and clear stale warning')

  // P2-03: #taskLinkBar + #issuePanel + #threadDetails must not overlap vertically or overflow horizontally at 720×490.
  state.details = true
  state.issues = [{ id: 24, title: 'Overlay stacking regression', count: 0, threadIds: ['task-thread'] }]
  query('#sessionsNav').click(); await settle()
  const overlayThreadRow = [...document.querySelectorAll('.thread-item, #projects button')].find(el => el.textContent.includes('Task thread'))
  check(overlayThreadRow, 'Task thread row missing for overlay stacking check')
  overlayThreadRow.click(); await settle()
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  const overlayGit = { repo: true, quick: 'commitPush', dirty: 0, entries: [], files: [], branch: 'main', primary: true, main: 'main', remote: 'origin', compare: 'origin/main', refs: ['origin/main'], count: 0, added: 0, deleted: 0 }
  const drainOverlayCalls = async () => {
    for (let i = 0; i < 24; i++) {
      const idx = window.calls.findIndex(cmd =>
        (cmd.type === 'tasks' && ['list', 'read'].includes(cmd.input.action))
        || cmd.type === 'threadDetails'
        || cmd.type === 'loadRefs')
      if (idx < 0) break
      const [cmd] = window.calls.splice(idx, 1)
      if (cmd.type === 'tasks') {
        await ack(cmd, cmd.input.action === 'list' ? listed() : detail(cmd.input.taskId))
      } else if (cmd.type === 'threadDetails') {
        await ack(cmd, cmd.input.action === 'shortcuts'
          ? { scripts: [] }
          : { git: overlayGit, cwd: '/tmp/docs', scripts: [], jobs: [], servers: [] })
      } else if (cmd.type === 'loadRefs') {
        window.receiveWork({ requestId: cmd.requestId, ok: true, git: { currentBranch: 'main', isRepo: true, refs: [{ name: 'main' }], worktrees: [] } })
        await settle()
      }
    }
  }
  await drainOverlayCalls()
  const toggleDetails = query('#toggleDetails')
  check(toggleDetails && !toggleDetails.hidden, 'details toggle button missing (window.detailCalls bridge required)')
  if (!query('.dt-card')) {
    toggleDetails.click(); await settle()
    await drainOverlayCalls()
  }
  const barEl = query('#taskLinkBar'), issueEl = query('#issuePanel'), dtEl = query('.dt-card')
  check(barEl && !barEl.hidden && issueEl && !issueEl.hidden && dtEl, 'all three overlays must be visible for P2-03 check')
  const barRect = barEl.getBoundingClientRect(), issueRect = issueEl.getBoundingClientRect(), dtRect = dtEl.getBoundingClientRect()
  const convEl = query('#conversation')
  check(barRect.bottom <= issueRect.top + 0.5, 'taskLinkBar overlaps issuePanel vertically: ' + barRect.bottom + ' vs ' + issueRect.top)
  check(barRect.bottom <= dtRect.top + 0.5, 'taskLinkBar overlaps threadDetails vertically: ' + barRect.bottom + ' vs ' + dtRect.top)
  if (innerWidth <= 720) {
    check(issueRect.bottom <= dtRect.top + 0.5, 'issuePanel overlaps threadDetails vertically at narrow width: ' + issueRect.bottom + ' vs ' + dtRect.top)
  } else {
    check(issueRect.right < dtRect.left || issueRect.bottom <= dtRect.top + 0.5, 'issuePanel overlaps threadDetails')
  }
  check(document.documentElement.scrollWidth <= innerWidth, 'overlay layout overflowed horizontally')
  check(convEl.scrollWidth <= convEl.clientWidth + 0.5, 'conversation container overflowed horizontally')

  window.receiveWork({ type: 'disconnected' })
  await settle()
  check(query('#tasksNav'), 'disconnect handling removed the workspace page')
  return true
})()
