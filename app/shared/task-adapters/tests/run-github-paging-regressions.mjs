import assert from 'node:assert/strict'
import { createGitHubTaskAdapter } from '../github.js'

const repoIssues = [
  { id: '91001', number: 101, html_url: 'https://github.enterprise.test/acme/docs/issues/101', title: 'More than one thousand comments', body: '', state: 'open', updated_at: '2026-12-24T01:00:00Z' },
  { id: '92002', number: 202, html_url: 'https://github.enterprise.test/acme/docs/issues/202', title: 'More than five hundred comments', body: '', state: 'open', updated_at: '2026-12-24T01:00:00Z' },
]
const commentCounts = new Map([['101', 1100], ['202', 600]])
const calls = []
function pageRows(issueNumber, page) {
  const total = commentCounts.get(issueNumber) || 0
  const start = (page - 1) * 100
  return Array.from({ length: Math.max(0, Math.min(100, total - start)) }, (_, index) => ({
    id: `${issueNumber}-${start + index + 1}`, user: { login: 'owner' }, body: `comment ${start + index + 1}`,
    created_at: '2026-12-24T01:00:00Z', html_url: `https://github.enterprise.test/acme/docs/issues/${issueNumber}#issuecomment-${start + index + 1}`,
  }))
}
const dataFor = url => {
  const parsed = new URL(url, 'https://github.enterprise.test')
  const path = parsed.pathname
  let data
  if (path === '/user') data = { login: 'owner' }
  else if (path === '/repos/acme/docs/issues') data = repoIssues
  else if (path === '/repos/acme/docs/issues/101') data = repoIssues[0]
  else if (path === '/repos/acme/docs/issues/202') data = repoIssues[1]
  else {
    const match = /^\/repos\/acme\/docs\/issues\/(\d+)\/comments$/.exec(path)
    assert(match, `unexpected Enterprise API path: ${path}`)
    data = pageRows(match[1], Number(parsed.searchParams.get('page')) || 1)
  }
  return data
}
const cli = (_program, args, options, callback) => {
  if (options.env.GH_HOST !== 'github.enterprise.test') return callback(new Error('wrong GH_HOST'))
  if (args[0] === 'auth') return callback(null, { stdout: '', stderr: '' })
  const path = args[1]
  const parsed = new URL(path, 'https://github.enterprise.test')
  calls.push({ path: parsed.pathname, page: Number(parsed.searchParams.get('page')) || 0 })
  callback(null, { stdout: JSON.stringify(dataFor(path)), stderr: '' })
}
const adapter = createGitHubTaskAdapter({ env: {}, execFile: cli })
const config = { remoteHost: 'github.enterprise.test', remoteRef: 'acme/docs', assignee: 'owner', syncPage: 1, syncHighWater: 0 }

const first = await adapter.listChanges(config, 0)
assert.equal(first.complete, false)
assert.deepEqual(first.changes.map(change => [change.task.externalId, change.task.number, change.comments.length]), [
  ['91001', '101', 500], ['92002', '202', 500],
])
assert.deepEqual(first.commentProgress, [{ issueNumber: '101', nextPage: 6 }, { issueNumber: '202', nextPage: 6 }])
assert.notEqual(first.changes[0].task.externalId, first.changes[0].task.number, 'comment resume cursor uses issue.id rather than issue.number')

// Simulate process restart: the returned page markers and issue scan cursor are persisted in SQLite config.
const afterRestart = await adapter.listChanges({ ...config, commentPages: first.commentProgress, syncPage: first.nextPage, syncHighWater: first.cursor }, first.cursor)
assert.equal(afterRestart.complete, false, 'the 1,100-comment issue remains pending after its second 500-comment window')
assert.deepEqual(afterRestart.commentProgress, [{ issueNumber: '101', nextPage: 11 }, { issueNumber: '202', nextPage: 0 }],
  'the 600-comment issue finishes while the larger issue keeps a skip marker')
assert.deepEqual(afterRestart.changes.map(change => [change.task.externalId, change.comments.length]), [['91001', 500], ['92002', 100]])

const final = await adapter.listChanges({ ...config, commentPages: afterRestart.commentProgress, syncPage: afterRestart.nextPage, syncHighWater: afterRestart.cursor }, afterRestart.cursor)
assert.equal(final.complete, true)
assert.deepEqual(final.commentDone.sort(), ['101', '202'])
assert.deepEqual(final.changes.map(change => [change.task.number, change.comments.length]), [['101', 100]])
assert(calls.some(call => call.path.endsWith('/issues/101/comments') && call.page === 11), 'resumed comments use issue.number in the Enterprise CLI path')
assert(calls.some(call => call.path.endsWith('/issues/101') && !call.path.endsWith('/comments')),
  'resume lookup follows the persisted issue number while normalized tasks keep issue.id as externalId')
assert.equal(calls.some(call => call.path.includes('/repos/acme/docs/issues/101/comments') && call.page === 1), true)
assert.equal(calls.some(call => call.path.includes('/repos/acme/docs/issues/202/comments') && call.page === 1), true)
console.log('GitHub comment paging restart regressions passed')
