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
  const state = { revision: 1, taskRevision: 1, tasksEnabled: true, projects: [{ id: 'p', name: 'Docs', path: '/tmp/docs' }], threads: [], providers: { codex: { available: true } }, supportsSettlement: true }
  let currentTask = structuredClone(task)
  const listed = () => ({ projects: [{ ...structuredClone(row), config: structuredClone(row) }], tasks: [structuredClone(currentTask)] })
  const detail = () => ({ task: structuredClone(currentTask), comments: [], delivery: { available: true, commits: [] } })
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
      await ack(command, command.input.action === 'list' ? listed() : detail())
    }
    check(false, 'task refresh did not become idle')
  }

  const startup = window.calls.shift()
  check(startup, 'missing initial workspace request')
  await ack(startup, {})
  await drainRefreshes()
  query('#tasksNav').click(); await settle()
  await drainLists()
  const item = query('.task-list-row')
  check(item, 'task row did not render')
  item.click(); await settle()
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
  await ack(cancelRequest, { task: structuredClone(currentTask) })
  await pushList()
  const afterCancelRead = next('read')
  await ack(afterCancelRead, detail())
  check(!window.calls.some(command => command.type === 'tasks' && command.input.action === 'cancel'), 'repeated click emitted a duplicate stop request')

  currentTask = { ...currentTask, status: 'running', activeTurnId: 'turn-new' }
  state.taskRevision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  await pushList()
  const refreshedRead = next('read')
  await ack(refreshedRead, detail())
  check(query('.task-status.running') && [...document.querySelectorAll('.task-sheet-head button')].some(button => button.textContent.includes('取消')),
    'taskRevision push did not refresh the selected task status and controls')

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

  window.receiveWork({ type: 'disconnected' })
  await settle()
  check(query('#tasksNav'), 'disconnect handling removed the workspace page')
  return true
})()
