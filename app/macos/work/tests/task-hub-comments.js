(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const query = selector => document.querySelector(selector)
  const channel = new MessageChannel()
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => { channel.port1.onmessage = resolve; channel.port2.postMessage(null) }) }
  const next = action => {
    const command = window.calls.shift()
    check(command?.type === 'tasks' && command.input.action === action, 'Expected task action ' + action + ', got ' + JSON.stringify(command))
    return command
  }
  const task = { id: 'comment-task', projectId: 'p', adapter: 'github', number: '42', title: 'Comment synchronization', body: 'Fixture body', status: 'needs_human', remoteState: 'open', threadId: null, branch: '', prUrl: '' }
  const comments = [
    { id: 'cid-pending', taskId: task.id, author: 'owner', role: 'human', body: 'Still sending', local: true, syncState: 'pending', canRetry: false },
    { id: 'cid-synced', taskId: task.id, author: 'owner', role: 'human', body: 'Remote confirmed', local: true, syncState: 'synced', canRetry: false },
    { id: 'cid-failed', taskId: task.id, author: 'owner', role: 'human', body: 'Keep this original text', local: true, syncState: 'failed', canRetry: true },
  ]
  const state = { revision: 1, taskRevision: 1, tasksEnabled: true, projects: [{ id: 'p', name: 'Docs', path: '/tmp/docs' }], threads: [], providers: { codex: { available: true } }, supportsSettlement: true }
  const project = { projectId: 'p', name: 'Docs', path: '/tmp/docs', adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs', assignee: 'owner', authenticatedUser: 'owner', autoDispatch: false, initialized: true }
  const listed = () => ({ projects: [structuredClone(project)], tasks: [structuredClone(task)] })
  const detail = () => ({ task: structuredClone(task), comments: structuredClone(comments), delivery: { available: true, commits: [] } })
  async function ack(command, data) {
    state.revision++
    window.receiveWork({ requestId: command.requestId, ok: true, state: structuredClone(state), data })
    await settle()
  }
  async function drainRefreshes() {
    for (let i = 0; i < 8; i++) {
      await settle()
      const command = window.calls[0]
      if (command?.type !== 'tasks' || !['list', 'read'].includes(command.input.action)) return
      window.calls.shift()
      await ack(command, command.input.action === 'list' ? listed() : detail())
    }
    check(false, 'comment UI refresh did not settle')
  }

  const startup = window.calls.shift()
  check(startup, 'missing initial workspace request')
  await ack(startup, {})
  await drainRefreshes()
  query('#tasksNav').click(); await settle()
  await drainRefreshes()
  query('.task-list-row').click(); await settle()
  const read = next('read')
  await ack(read, detail())

  check(query('.task-comment-sync.is-pending')?.textContent, 'pending comment state is not visible in the task sheet')
  check(query('.task-comment-sync.is-synced')?.textContent, 'confirmed comment state is not visible in the task sheet')
  const failed = [...document.querySelectorAll('.task-message')].find(item => item.textContent.includes('Keep this original text'))
  check(failed?.querySelector('.task-comment-sync.is-failed') && failed.textContent.includes('Keep this original text'), 'failed comment lost its state or original body')
  const retry = failed.querySelector('button[data-action="retry-comment"]')
  check(retry?.dataset.commentId === 'cid-failed', 'failed comment retry control is not bound to the original CID')

  retry.click(); retry.click(); await settle()
  const request = next('retryComment')
  check(request.input.projectId === 'p' && request.input.taskId === task.id && request.input.commentId === 'cid-failed', 'retry action sent the wrong project/task/comment identity')
  check(!window.calls.some(item => item.type === 'tasks' && item.input.action === 'retryComment'), 'double click sent two retry actions')
  state.revision++
  window.receiveWork({ requestId: request.requestId, ok: false, error: 'temporary remote failure', state: structuredClone(state) })
  await drainRefreshes()
  const currentFailed = [...document.querySelectorAll('.task-message')].find(item => item.textContent.includes('Keep this original text'))
  check(currentFailed?.querySelector('.task-comment-sync.is-failed') && currentFailed.querySelector('[data-action="retry-comment"]'), 'retry failure removed the original comment or its retry affordance')

  const nextRetry = currentFailed.querySelector('[data-action="retry-comment"]')
  nextRetry.click(); await settle()
  const retrySuccess = next('retryComment')
  comments[2] = { ...comments[2], syncState: 'synced', canRetry: false, externalCommentId: 'remote-42' }
  await ack(retrySuccess, { comment: structuredClone(comments[2]) })
  await drainRefreshes()
  check(query('.task-comment-sync.is-synced')?.textContent, 'successful retry did not render the confirmed state')
  check(![...document.querySelectorAll('.task-message')].find(item => item.textContent.includes('Keep this original text'))?.querySelector('[data-action="retry-comment"]'), 'successful retry left a duplicate retry control')
  return true
})()
