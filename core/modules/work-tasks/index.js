import { DESKTOP } from '../../contracts/spec.js'
import { parseTaskComment } from './algorithms/comment-signature.js'

const transitions = Object.freeze({
  inbox: new Set(['running', 'done']),
  running: new Set(['in_review', 'needs_human', 'failed', 'inbox']),
  needs_human: new Set(['running']),
  in_review: new Set(['running', 'done']),
  failed: new Set(['running']),
  done: new Set(),
})

export function canTransitionTask(from, to) {
  return transitions[from]?.has(to) === true
}

export function transitionTaskStatus(from, to) {
  return canTransitionTask(from, to) ? to : null
}

/** Explicit reports may refresh or advance an open task into a review state. */
export function canReportTaskStatus(from, to) {
  return ['running', 'inbox', 'in_review', 'needs_human', 'failed'].includes(from)
    && ['in_review', 'needs_human'].includes(to)
}

export function shouldAutoDispatch({ initialized = false, autoDispatch = false, existing = false, remoteState = 'open', status = 'inbox' } = {}) {
  if (remoteState === 'closed') return false
  return Boolean(!existing && initialized && autoDispatch && status === 'inbox')
}

export function classifyTaskComment({ body, taskId = '', author = '', externalCommentId = '', authenticatedUser = '', localCommentIds = [], externalCommentIds = [] } = {}) {
  const parsed = parseTaskComment(body)
  const signature = parsed && (!taskId || !parsed.taskId || parsed.taskId === taskId) ? parsed : null
  const alreadyKnown = signature && localCommentIds.includes(signature.commentId)
    || externalCommentId && externalCommentIds.some(id => id != null && String(id) === String(externalCommentId))
  if (signature?.role === 'agent') return { role: 'agent', signature, body: signature.body, triggerResume: false }
  const role = 'human'
  const triggerResume = !alreadyKnown && Boolean(authenticatedUser) && author === authenticatedUser
  return { role, signature, body: signature?.body ?? body, triggerResume }
}

export function shouldResumeFromComment({ comment, authenticatedUser = '', assignee = '', taskStatus = '', alreadyHandled = false } = {}) {
  return Boolean(comment && !alreadyHandled && authenticatedUser && assignee === authenticatedUser
    && comment.author === authenticatedUser && ['needs_human', 'in_review'].includes(taskStatus)
    && classifyTaskComment({ body: comment.body, author: comment.author, authenticatedUser,
      localCommentIds: comment.localCommentIds ?? [] }).triggerResume)
}

export function validTaskStatus(status) {
  return DESKTOP.work.tasks.statuses.includes(status)
}
