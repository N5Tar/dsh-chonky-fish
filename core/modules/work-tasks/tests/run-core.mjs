import assert from 'node:assert/strict'
import { canReportTaskStatus, canTransitionTask, classifyTaskComment, shouldAutoDispatch, shouldResumeFromComment, transitionTaskStatus } from '../index.js'
import { formatTaskComment, parseTaskComment, stripTaskComment } from '../algorithms/comment-signature.js'
import { parseRemoteUrl } from '../algorithms/remote-url.js'

assert.deepEqual(parseRemoteUrl('https://github.com/example/project.git'), {
  host: 'github.com', owner: 'example', repo: 'project', remoteRef: 'example/project',
})
assert.deepEqual(parseRemoteUrl('git@github.enterprise.local:org/repo'), {
  host: 'github.enterprise.local', owner: 'org', repo: 'repo', remoteRef: 'org/repo',
})
assert.deepEqual(parseRemoteUrl('ssh://git@github.com/example/project.git'), {
  host: 'github.com', owner: 'example', repo: 'project', remoteRef: 'example/project',
})
for (const remote of ['https://user@github.com/example/project', 'https://github.com:8443/example/project',
  'https://github.com/example/project/tree/main', 'file:///tmp/a/b', 'https://evil.test/a/../b', 'not a remote']) {
  assert.equal(parseRemoteUrl(remote), null)
}

const signed = formatTaskComment({ role: 'agent', taskId: 'task-1', commentId: 'comment-1', body: 'Finished work.' })
assert.match(signed, /^\*\*\[ChonkyFish Agent\]\*\*/)
assert.deepEqual(parseTaskComment(signed), { role: 'agent', taskId: 'task-1', commentId: 'comment-1', body: 'Finished work.' })
assert.equal(stripTaskComment(signed), 'Finished work.')
const human = formatTaskComment({ role: 'human', taskId: 'task-1', commentId: 'comment-2', body: 'Please adjust.' })
assert.equal(parseTaskComment(human)?.role, 'human')
assert.equal(parseTaskComment('remote untrusted text'), null)

assert.equal(canTransitionTask('running', 'in_review'), true)
assert.equal(transitionTaskStatus('failed', 'running'), 'running')
assert.equal(transitionTaskStatus('done', 'running'), null)
for (const from of ['running','inbox','in_review','needs_human','failed']) {
  assert.equal(canReportTaskStatus(from,'in_review'), true)
  assert.equal(canReportTaskStatus(from,'needs_human'), true)
}
assert.equal(canReportTaskStatus('done','in_review'), false)
assert.equal(canReportTaskStatus('running','done'), false)
assert.equal(shouldAutoDispatch({ initialized: false, autoDispatch: true, existing: false }), false)
assert.equal(shouldAutoDispatch({ initialized: true, autoDispatch: true, existing: false }), true)
assert.equal(shouldAutoDispatch({ initialized: true, autoDispatch: true, existing: true }), false)
assert.equal(shouldAutoDispatch({ initialized: true, autoDispatch: true, remoteState: 'closed' }), false)

const userComment = { author: 'owner', body: 'Please fix this.' }
assert.equal(shouldResumeFromComment({ comment: userComment, authenticatedUser: 'owner', assignee: 'owner', taskStatus: 'needs_human' }), true)
assert.equal(shouldResumeFromComment({ comment: userComment, authenticatedUser: 'other', assignee: 'owner', taskStatus: 'needs_human' }), false)
const agentComment = formatTaskComment({ role: 'agent', taskId: 'task-1', commentId: 'c-1', body: 'Done' })
assert.equal(classifyTaskComment({ body: agentComment, author: 'owner', authenticatedUser: 'owner' }).triggerResume, false)
assert.equal(classifyTaskComment({ body: 'hello', externalCommentId: '7', externalCommentIds: ['7'], author: 'owner', authenticatedUser: 'owner' }).triggerResume, false)
console.log('work task core tests passed')
