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
  else if (options.method === 'POST' && path.endsWith('/issues')) body = { id: 20, number: 4, user:{login:'local-user'}, created_at: '2026-01-02T00:00:00Z', html_url: 'https://github.com/acme/app/issues/4' }
  else if (options.method === 'POST' && path.endsWith('/pulls')) body = { number: 7, html_url: 'https://github.com/acme/app/pull/7' }
  else if (options.method === 'PATCH' && path.endsWith('/issues/2')) body = { closed_by:{login:'local-user'} }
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
  author: 'local-user',
})
const createCalls = calls.slice(-2)
assert.deepEqual(createCalls.map(call => [call.options.method || 'GET',new URL(call.url).pathname]),[
  ['GET','/user'],['POST','/repos/acme/app/issues'],
],'task creation uses one identity request and one issue request')
assert.equal((await adapter.postComment({ remoteRef: 'acme/app' }, '2', 'hello')).externalCommentId, '13')
assert.deepEqual(await adapter.closeTask({remoteRef:'acme/app',assignee:'local-user'},'2'),{ok:true})
const noClosedBy = createGitHubTaskAdapter({env:{GITHUB_TOKEN:'token'},execFile:noGh,fetch:async(url,options={})=>
  new Response(JSON.stringify(new URL(url).pathname==='/user'?{login:'local-user'}:{}),{status:200})})
await assert.rejects(()=>noClosedBy.closeTask({remoteRef:'acme/app',assignee:'local-user'},'2'),error=>error.code==='AUTH_REQUIRED')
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
const gheCalls = []
const childEnvs=[]
const ghe = createGitHubTaskAdapter({ env:{GITHUB_ENTERPRISE_TOKEN:'secret-a',GH_ENTERPRISE_TOKEN:'secret-b',GITHUB_TOKEN:'secret-c'}, resolveProgram:async tool=>tool,
  execFile:(_command,args,options,callback)=>{
    gheCalls.push(args)
    childEnvs.push(options.env)
    callback(null,{stdout:args[0] === '-C' ? 'https://ghe.example/acme/app.git\n' : '{"login":"local-user"}\n',stderr:''})
  }, fetch:async()=>new Response(JSON.stringify({full_name:'acme/app',default_branch:'main'}),{status:200}) })
assert.deepEqual(await ghe.detectFromProject('/tmp/ghe-project'),{remoteHost:'ghe.example',remoteRef:'acme/app'})
assert.equal(gheCalls.some(args=>args[0]==='api' && args[1]==='/user'),true,'GHE detection authenticates through the configured gh host')
assert.equal(childEnvs.every(child=>!('GITHUB_ENTERPRISE_TOKEN' in child) && !('GH_ENTERPRISE_TOKEN' in child) && !('GITHUB_TOKEN' in child)),true,
  'git detection and gh auth requests receive only the explicit CLI environment whitelist')
const timeoutAdapter = createGitHubTaskAdapter({env:{},execFile:(_command,_args,_options,callback)=>callback(Object.assign(new Error('not logged into; request timed out'),{code:'ETIMEDOUT',stderr:'gh auth login request timeout'})),fetch:async()=>{throw new Error('must not drift to another identity')}})
await assert.rejects(()=>timeoutAdapter.authenticate({remoteRef:'acme/app'}),error=>error.code==='TIMEOUT')
const mismatchWrites = []
const mismatch = createGitHubTaskAdapter({env:{GITHUB_TOKEN:'token'},execFile:noGh,fetch:async(url,options={})=>{
  mismatchWrites.push({url,method:options.method||'GET'})
  return new Response(JSON.stringify(new URL(url).pathname==='/user' ? {login:'actual-user'} : {id:1,number:1,user:{login:'actual-user'}}),{status:200})
}})
await assert.rejects(()=>mismatch.postComment({remoteRef:'acme/app',assignee:'configured-user'},'1','hello'),error=>error.code==='AUTH_REQUIRED')
await assert.rejects(()=>mismatch.closeTask({remoteRef:'acme/app',assignee:'configured-user'},'1'),error=>error.code==='AUTH_REQUIRED')
await assert.rejects(()=>mismatch.createPullRequest({remoteRef:'acme/app',assignee:'configured-user'},{head:'x',base:'main',title:'T',body:'B'}),error=>error.code==='AUTH_REQUIRED')
assert.equal(mismatchWrites.filter(item=>item.method==='POST'||item.method==='PATCH').length,0,'assignee mismatch blocks every independent write before POST/PATCH')
const missingProgram = createGitHubTaskAdapter({env:{},resolveProgram:async()=>{throw Object.assign(new Error('missing'),{code:'ENOENT'})}})
await assert.rejects(()=>missingProgram.authenticate({remoteRef:'acme/app'}),error=>error.code==='GH_NOT_INSTALLED')
const missingGh = createGitHubTaskAdapter({env:{},resolveProgram:async()=>null,execFile:noGh,fetch:async()=>{throw new Error('must not use fetch')}})
await assert.rejects(()=>missingGh.authenticate({remoteRef:'acme/app'}),error=>error.code==='GH_NOT_INSTALLED')
const mismatchedPr = createGitHubTaskAdapter({env:{GITHUB_TOKEN:'token'},execFile:noGh,fetch:async url=>{
  const path=new URL(url).pathname
  const body=path==='/user'?{login:'local-user'}:[{number:8,html_url:'https://github.com/acme/app/pull/8',user:{login:'other-user'},
    head:{ref:'feature',repo:{full_name:'acme/app'}},base:{ref:'main'}}]
  return new Response(JSON.stringify(body),{status:200})
}})
await assert.rejects(()=>mismatchedPr.findPullRequest({remoteRef:'acme/app',assignee:'local-user'},{head:'feature',base:'main'}),error=>error.code==='AUTH_REQUIRED')
const codeFour = createGitHubTaskAdapter({env:{GITHUB_TOKEN:'token'},resolveProgram:async tool=>tool,
  execFile:(_command,_args,_options,callback)=>callback(Object.assign(new Error('gh auth login'),{code:4,stderr:'not logged into GitHub; run gh auth login'})),fetch:fetcher})
assert.equal((await codeFour.authenticate({remoteRef:'acme/app'})).authenticatedUser,'local-user','gh exit code 4 permits token-backed identity fallback')
console.log('GitHub task adapter tests passed')
