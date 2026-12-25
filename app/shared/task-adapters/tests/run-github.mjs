import assert from 'node:assert/strict'
import { createGitHubTaskAdapter } from '../github.js'
import { createTaskAdapterRegistry, TaskAdapterError } from '../registry.js'

const calls = []
const fetcher = async (url, options = {}) => {
  calls.push({ url, options })
  const path = new URL(url).pathname
  let body
  if (path === '/user') body = { login: 'local-user' }
  else if (path === '/repos/acme/app') body = { full_name: 'acme/app', default_branch: 'main' }
  else if (options.method === 'POST' && path.endsWith('/issues')) body = { id: 20, number: 4, created_at: '2026-01-02T00:00:00Z', html_url: 'https://github.com/acme/app/issues/4' }
  else if (options.method === 'POST' && path.endsWith('/pulls')) body = { number: 7, html_url: 'https://github.com/acme/app/pull/7' }
  else if (path.endsWith('/issues')) body = [{ id: 9, number: 2, title: 'Fix', body: 'content', state: 'open', updated_at: '2026-01-01T00:00:00Z', html_url: 'https://github.com/acme/app/issues/2' },
    { id: 10, number: 3, title: 'PR', pull_request: { url: 'x' } }]
  else if (options.method === 'POST' && path.endsWith('/issues/2/comments')) body = { id: 13, created_at: '2026-01-02T00:00:00Z', html_url: 'https://github.com/acme/app/comment/13' }
  else if (path.endsWith('/comments')) body = [{ id: 12, user: { login: 'local-user' }, body: 'review', created_at: '2026-01-01T00:00:01Z', html_url: 'https://github.com/acme/app/issues/2#issuecomment-12' }]
  else body = []
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}
const noGh = (_command, _args, _options, callback) => callback(Object.assign(new Error('not installed'), { code: 'ENOENT' }))
const resolved = []
const adapter = createGitHubTaskAdapter({ env: { GITHUB_TOKEN: 'never-return-this' }, execFile: noGh, fetch: fetcher,
  resolveProgram: async tool => { resolved.push(tool); return `/trusted/${tool}` } })
const registry = createTaskAdapterRegistry([adapter])
assert.equal(registry.get('github'), adapter)
assert.equal(registry.has('missing'), false)
assert.deepEqual(await adapter.testConnection({ remoteRef: 'acme/app' }), { authenticatedUser: 'local-user', defaultBranch: 'main' })
const changes = await adapter.listChanges({ remoteRef: 'acme/app', assignee: 'local-user' }, 0)
assert.equal(changes.changes.length, 1)
assert.equal(changes.changes[0].task.externalId, '9')
assert.equal(changes.changes[0].comments[0].externalCommentId, '12')
assert.equal(Number.isInteger(changes.changes[0].task.remoteUpdatedAt), true)
assert.equal(Number.isInteger(changes.changes[0].comments[0].createdAt), true)
assert.equal(changes.complete, true)
assert.deepEqual(await adapter.createTask({ remoteRef: 'acme/app', assignee: 'local-user' }, { title: 'New', body: '' }), {
  externalId: '20', number: '4', url: 'https://github.com/acme/app/issues/4', createdAt: Date.parse('2026-01-02T00:00:00Z'),
})
assert.equal((await adapter.postComment({ remoteRef: 'acme/app' }, '2', 'hello')).externalCommentId, '13')
assert.deepEqual(await adapter.createPullRequest({ remoteHost: 'github.com', host: 'invalid.example', remoteRef: 'acme/app' },
  { head: 'feature', base: 'main', title: 'Review', body: 'Closes #4' }), { number: '7', url: 'https://github.com/acme/app/pull/7' })
assert.equal(calls.some(call => call.url.startsWith('https://api.github.com/repos/acme/app/pulls')), true)
assert.equal(resolved.includes('gh'), true)
assert.equal(calls.some(call => String(call.options.headers?.Authorization).includes('never-return-this')), true)
assert.equal(JSON.stringify({ adapter, registry, changes }).includes('never-return-this'), false)
await assert.rejects(() => adapter.listChanges({ remoteRef: '../evil', assignee: 'x' }), error => error instanceof TaskAdapterError && error.code === 'INVALID_REMOTE_REF')
const commentPageCalls = []
const twoLongIssues = createGitHubTaskAdapter({ env: { GITHUB_TOKEN: 'token' }, execFile: noGh, fetch: async url => {
  const parsed = new URL(url), path = parsed.pathname, number = path.match(/issues\/(\d+)\/comments/)?.[1]
  let body = []
  if (path === '/user') body = { login: 'local-user' }
  else if (path === '/repos/acme/app/issues') body = [1, 2].map(id => ({ id:100 + id, number:id, title:`Issue ${id}`, state:'open', updated_at:'2026-01-01T00:00:00Z' }))
  else if (/\/issues\/\d+$/.test(path)) {
    const id = Number(path.split('/').at(-1)); body = { id:100 + id, number:id, title:`Issue ${id}`, state:'open', updated_at:'2026-01-01T00:00:00Z' }
  } else if (number) {
    const page = Number(parsed.searchParams.get('page') || 1)
    commentPageCalls.push(`${number}:${page}`)
    const count = number === '1' && page === 11 || number === '2' && page === 6 ? 1 : 100
    body = Array.from({ length: count }, (_, index) => ({ id:Number(number) * 1000 + (page - 1) * 100 + index,
      user:{login:'local-user'}, body:'comment', created_at:'2026-01-01T00:00:00Z' }))
  }
  return new Response(JSON.stringify(body), { status:200 })
} })
const firstLongPage = await twoLongIssues.listChanges({ remoteRef:'acme/app',assignee:'local-user',syncPage:1 }, 0)
assert.equal(firstLongPage.complete, false)
assert.deepEqual(firstLongPage.commentProgress.map(item => item.issueNumber).sort(), ['1','2'])
const secondLongPage = await twoLongIssues.listChanges({ remoteRef:'acme/app',assignee:'local-user',syncPage:1,commentPages:firstLongPage.commentProgress }, 0)
assert.equal(secondLongPage.complete, false)
assert.deepEqual(secondLongPage.commentProgress.map(item => [item.issueNumber,item.nextPage]), [['1',11],['2',0]])
const thirdLongPage = await twoLongIssues.listChanges({ remoteRef:'acme/app',assignee:'local-user',syncPage:1,commentPages:secondLongPage.commentProgress }, 0)
assert.equal(thirdLongPage.complete, true)
assert.deepEqual(thirdLongPage.commentDone.sort(), ['1','2'])
assert.equal(commentPageCalls.filter(call => call.endsWith(':1')).length, 2)
assert.equal(commentPageCalls.filter(call => call.endsWith(':6')).length, 2)
assert.equal(commentPageCalls.filter(call => call === '1:11').length, 1)
console.log('GitHub task adapter tests passed')
