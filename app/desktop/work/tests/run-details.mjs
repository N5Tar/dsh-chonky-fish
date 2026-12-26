import { rm } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { openWorkspace } from '../store.js'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { panelBridge } from '../details/panel-bridge.js'
import { buildWorkPanel } from '../tools/build-work-task.mjs'
import { createGit } from '../details/git.js'
import { createDetails } from '../details/index.js'
import { quickAction } from '../algorithms/detail-git.js'
import { cardLayout } from '../../ui/work/algorithms/details.js'

async function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(),'fish-details-')))
  const repo = join(root,'项目'), directory = join(root,'store')
  mkdirSync(repo)
  const win = process.platform === 'win32'
  if (win) (await import('../../../shared/platform/windows-work-security.js')).requireWindowsPrivateDirectory(directory,{create:true})
  else mkdirSync(directory)
  const git = (...args)=>execFileSync(win ? join(process.env.ProgramFiles, ...DESKTOP.windows.gitBinary) : '/usr/bin/git',args,{cwd:repo,encoding:'utf8',windowsHide:true,
    env:{...(win ? {SystemRoot:process.env.SystemRoot, PATH:process.env.PATH} : {PATH:'/usr/bin:/bin'}),HOME:root}}).trim()
  git('init','-qb','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  git('config','commit.gpgsign','false')
  git('config','core.hooksPath','/dev/null')
  const runs = []
  const runner = {inspect:()=>({available:true}),notices:()=>false,run:async options=>{
    runs.push(options.project.path)
    options.onUsage({size:500,used:70})
    options.onEvent({type:'session',sessionId:randomUUID()})
    return {status:'completed'}
  }}
  let enabled = true
  const host = openWorkspace({directory,protectedRoots:[],runner,details:createDetails,detailsEnabled:()=>enabled})
  t.after(async()=>{await host.close();await rm(root,{recursive:true,force:true,maxRetries:6})})
  async function send(type,body={},ok=true) {
    const res = await host.handle({requestId:randomUUID(),type,...body})
    assert.equal(res.ok,ok,type+': '+(res.error||''))
    return res
  }
  const {projectId} = await send('openProject',{path:repo})
  const {threadId} = await send('createThread',{projectId,provider:'codex'})
  const ctx = {projectId,threadId,workspaceId:''}
  const panel = async(input,ok=true,params={})=>(await send('threadDetails',{...ctx,...params,input},ok)).data
  return {root,repo,git,ctx,panel,send,runs,runner,disable(){enabled=false}}
}

async function until(read,done) {
  const deadline = Date.now()+9000
  while (Date.now()<deadline) {
    const result = await read()
    if (done(result)) return result
    await wait(70)
  }
  assert.fail('timeout')
}

test('details: inline card threshold, split-button actions, diverged and PR states',()=>{
  assert.equal(cardLayout(986,700,DESKTOP.work.details).inline,false)
  assert.equal(cardLayout(987,700,DESKTOP.work.details).inline,true)
  const main = {repo:true,branch:'main',primary:true,head:'x',remote:'origin',forge:'gh',dirty:1}
  assert.equal(quickAction(main),'commitPush')
  assert.equal(quickAction({...main,behind:1}),'commit')
  assert.equal(quickAction({...main,primary:false}),'commitPushPR')
  assert.equal(quickAction({...main,primary:false,pr:{}}),'commitPush')
  assert.equal(quickAction({...main,dirty:0,behind:1,ahead:1}),'diverged')
  assert.equal(quickAction({...main,dirty:0,behind:1}),'pull')
})

test('details: exact literal partial commit, local remote, patches and invalidation',async t=>{
  const {repo,root,git,panel,disable} = await fixture(t)
  writeFileSync(join(repo,'file'),'original\n')
  git('add','file')
  git('commit','-qm','initial')
  const remote = join(root,'remote.git')
  git('init','--bare','-qb','main',remote)
  git('remote','add','origin',remote)
  git('push','-qu','origin','main')
  writeFileSync(join(repo,'file'),'line\nnext\n')
  git('add','file')
  const name = process.platform === 'win32' ? '[glob] 你好' : ':(glob)* 你好'
  writeFileSync(join(repo,name),'abc\n')
  const info = async()=> (await panel({action:'info'})).git
  const state = await info()
  assert.equal(state.quick,'commitPush')
  assert.equal(state.compare,'origin/main')
  assert.deepEqual([state.added,state.deleted,state.count],[3,1,2])
  const {suggest} = createGit()
  const suggestion = await suggest(repo,{version:state.version,files:['file']},async(kind,text)=>{
    assert.equal(kind,'commit')
    assert.match(text,/\+next/)
    assert.ok(!text.includes(name))
    return 'Edit file'
  })
  assert.deepEqual(suggestion,{text:'Edit file'})
  await assert.rejects(()=>suggest(repo,{version:state.version,files:['../other']},()=>assert.fail()))
  const request = {action:'patch',path:name,version:state.version,base:state.base}
  assert.match((await panel(request)).text,/\+abc/)
  await panel({...request,path:'../other'},false)
  const commit = {action:'git',op:'commit',files:[name],message:'partial',version:state.version}
  await panel({...commit,files:['.git/config']},false)
  await panel(commit)
  assert.equal(git('diff','--cached','--name-only'),'file')
  assert.equal(git('log','-1','--format=%s'),'partial')
  await panel(commit,false)
  const next = await info()
  await panel({...commit,op:'commitPush',version:next.version,files:['file']})
  assert.equal(git('rev-parse','origin/main'),git('rev-parse','HEAD'))
  assert.equal((await info()).quick,'clean')
  await panel({action:'info'},false,{workspaceId:randomUUID()})
  disable()
  await panel({action:'info'},false)
})

test('details: sending and committing can overlap, switching the active checkout still waits',async t=>{
  const {repo,git,ctx,panel,runner,send} = await fixture(t)
  writeFileSync(join(repo,'file'),'base')
  git('add','file')
  git('commit','-qm','base')
  git('branch','other')
  writeFileSync(join(repo,'file'),'edited')
  const {threadId,projectId} = ctx
  const done = Promise.withResolvers()
  runner.run = async options=>{
    options.onEvent({type:'session',sessionId:randomUUID()})
    options.signal.addEventListener('abort',()=>done.resolve({status:'cancelled'}))
    return done.promise
  }
  const {git:state} = await panel({action:'info'})
  const commit = panel({action:'git',op:'commit',files:['file'],message:'while running',version:state.version})
  await send('saveDraft',{threadId,draft:'start'})
  await send('startTurn',{threadId,draft:'start',inputId:randomUUID()})
  await commit
  assert.equal(git('log','-1','--format=%s'),'while running')
  const other = await send('createThread',{projectId,provider:'agy'})
  await send('switchBranch',{projectId,threadId:other.threadId,branch:'other',isRemote:false,create:false},false)
  assert.equal(git('branch','--show-current'),'main')
  writeFileSync(join(repo,'file'),'more')
  const {git:next} = await panel({action:'info'})
  await panel({action:'git',op:'commit',files:['file'],message:'second',version:next.version})
  assert.equal(git('log','-1','--format=%s'),'second')
  done.resolve({status:'completed'})
})

test('FishPanel: CLI shares scripts and jobs, respects project, plugin and turn limits', async t => {
  const { root, repo, ctx, runner, send, panel, disable } = await fixture(t)
  const { threadId } = ctx
  const tool = buildWorkPanel(root)
  const bridge = await panelBridge(tool)
  assert.ok(bridge)
  t.after(() => bridge.close())
  const ready = Promise.withResolvers(), done = Promise.withResolvers()
  runner.run = options => {
    options.signal.addEventListener('abort', () => done.resolve({ status: 'cancelled' }))
    ready.resolve(options)
    return done.promise
  }
  await send('saveDraft', { threadId, draft: 'panel' })
  await send('startTurn', { threadId, draft: 'panel', inputId: randomUUID() })
  const options = await ready.promise
  assert.equal(options.project.path, repo)
  bridge.bind({ ...ctx, signal: options.signal, turnId: options.turnId }, options.panelCommand)
  async function call(command, args = {}) {
    const result = await promisify(execFile)(process.execPath, [tool, command, JSON.stringify(args)], {
      env: { ...process.env, ...bridge.environment }, windowsHide: true, timeout: 6000,
    })
    return JSON.parse(result.stdout)
  }
  const spec = { name: '构建', command: 'echo panel-ok', icon: 'build' }
  const { id } = await call('scripts.create', spec)
  assert.equal((await panel({ action: 'shortcuts' })).scripts[0].id, id)
  assert.ok((await send('snapshot')).state.panelRevision > 0)
  assert.deepEqual(await call('jobs.list'), [])
  await assert.rejects(call('scripts.create', spec), /重复/)
  await assert.rejects(call('scripts.create', { ...spec, projectId: randomUUID() }))
  await assert.rejects(call('scripts.update', { id, runOnSettle: true }))
  const otherRoot = join(root, 'other')
  mkdirSync(otherRoot)
  const otherProject = await send('openProject', { path: otherRoot })
  const otherThread = await send('createThread', { projectId: otherProject.projectId, provider: 'codex' })
  const other = { projectId: otherProject.projectId, threadId: otherThread.threadId }
  const foreign = await panel({ action: 'saveScript', script: spec }, true, other)
  await assert.rejects(call('scripts.run', { id: foreign.id }), /没有该脚本/)
  await assert.rejects(call('scripts.delete', { id: foreign.id }), /没有该脚本/)
  const otherJob = await panel({ action: 'run', id: foreign.id }, true, other)
  await assert.rejects(call('jobs.logs', { id: otherJob.id }), /没有该任务/)
  const hook = await panel({ action: 'saveScript', script: { ...spec, name: 'hook', runOnSettle: true } })
  await assert.rejects(call('scripts.update', { id: hook.id, command: 'echo changed' }), /自动执行/)
  await panel({ action: 'deleteScript', id: hook.id })
  await call('scripts.update', { id, name: '测试' })
  const [script] = await call('scripts.list')
  assert.equal(script.name, '测试')
  assert.equal(script.command, spec.command)
  const job = await call('scripts.run', { id })
  const output = await until(() => call('jobs.logs', { id: job.id }), result => result.finished)
  assert.match(output.log, /panel-ok/)
  assert.equal(output.code, 0)
  await call('scripts.update', { id, command: process.platform === 'win32' ? 'Start-Sleep 30' : 'sleep 30' })
  const second = await call('scripts.run', { id })
  await call('jobs.stop', { id: second.id })
  await until(() => call('jobs.list'), jobs => jobs.find(item => item.id === second.id)?.finished)
  await call('scripts.delete', { id })
  assert.deepEqual(await call('scripts.list'), [])
  disable()
  await assert.rejects(call('scripts.list'), /插件/)
  bridge.bind(null)
  await assert.rejects(call('scripts.list'), /面板不可用/)
  done.resolve({ status: 'completed' })
})

test('details: reviewed import, isolated script output, lifecycle and bound checkout cwd',async t=>{
  const {repo,git,ctx,panel,send,runs} = await fixture(t)
  const config = {scripts:[{name:'setup',command:process.platform==='win32' ? "[IO.File]::WriteAllText((Join-Path $pwd 'setup.txt'),$pwd.Path)" : 'pwd > setup.txt',runOnWorktreeCreate:true,async:false}]}
  writeFileSync(join(repo,DESKTOP.files.t3Project),JSON.stringify(config))
  git('add','.')
  git('commit','-qm','initial')
  const {scripts} = await panel({action:'imports'})
  assert.equal(existsSync(join(repo,'setup.txt')),false)
  const {id} = await panel({action:'saveScript',script:scripts[0]})
  await panel({action:'saveScript',script:{name:'optional',command:'exit 1',runOnWorktreeCreate:true,async:false}})
  await panel({action:'saveScript',script:{name:'finish',command:process.platform==='win32' ? "New-Item -ItemType File done" : 'touch done',runOnSettle:true}})
  const {id:job} = await panel({action:'run',id})
  const runtime = await until(()=>panel({action:'runtime',id:job}),r=>r.jobs[0]?.finished)
  assert.equal(runtime.jobs[0].code,0)
  assert.equal(readFileSync(join(repo,'setup.txt'),'utf8').trim(),repo)
  assert.equal((await panel({action:'runtime',id:job},true,{threadId:randomUUID()})).jobs.length,0)
  const {projectId,threadId} = ctx
  const {state} = await send('setWorkspace',{projectId,threadId,envMode:'worktree',branch:'main',isRemote:false,startFromOrigin:false,previousThreadId:''})
  ctx.workspaceId = state.threads[0].workspaceId
  await send('saveDraft',{threadId,draft:'hello'})
  await send('startTurn',{threadId,draft:'hello',inputId:randomUUID(),expectedWorkspaceId:ctx.workspaceId})
  const item = await until(async()=> (await send('snapshot')).state.threads[0],row=>['completed','failed'].includes(row.status))
  assert.equal(item.status,'completed',JSON.stringify(item.messages))
  ctx.workspaceId = item.workspaceId
  assert(item.messages.some(m=>m.role==='notice' && m.text.includes('optional')))
  assert.equal(runs[0],item.worktreePath)
  assert.equal(readFileSync(join(item.worktreePath,'setup.txt'),'utf8').trim(),item.worktreePath)
  const info = await panel({action:'info'})
  assert.equal(info.cwd,item.worktreePath)
  assert.equal(info.usage.used,70)
  await send('setSettled',{threadId,settled:true})
  await until(()=>existsSync(join(item.worktreePath,'done')),Boolean)
  assert.equal(existsSync(join(repo,'done')),false)
})

test('details: listener belongs to the launching thread, revalidate pid and port before stop',
   {skip:!['darwin','win32'].includes(process.platform)},async t=>{
    const {panel,repo} = await fixture(t)
    if (process.platform === 'win32')
      writeFileSync(join(repo,'listener.cjs'), 'require("node:net").createServer().listen(0,"127.0.0.1")')
    const command = process.platform === 'win32' ? '& "' + process.execPath + '" listener.cjs' : '"'+process.execPath+'" -e \'require("node:net").createServer().listen(0,"127.0.0.1")\''
    const {id} = await panel({action:'saveScript',script:{name:'dev',command}})
    const {id:job} = await panel({action:'run',id})
    const status = await until(()=>panel({action:'runtime',id:job}),r=>r.servers.length>0 || r.jobs[0]?.finished)
    const [server] = status.servers
    assert.equal(server?.jobId,job,status.jobs[0]?.log)
    const stop = {action:'stopServer',pid:server.pid,port:server.port}
    await panel(stop,false,{threadId:randomUUID()})
    await panel({...stop,port:-1},false)
    await panel(stop)
    await until(()=>panel({action:'runtime'}),r=>!r.servers.length && r.jobs[0]?.finished)
  })

test('details: nested repositories stay under the current working directory and have independent changes',async t=>{
  const {repo,panel,git} = await fixture(t)
  const child = join(repo,'tools')
  mkdirSync(child)
  git('init','-qb','tooling',child)
  writeFileSync(join(child,'script.sh'),'pwd\n')
  const {repositories} = await panel({action:'info'})
  assert.deepEqual(repositories.map(r=>r.name),['tools'])
  await panel({action:'pin',repository:'tools',pinned:true})
  assert.ok((await panel({action:'info'})).repositories[0].pinned)
  const nested = await panel({action:'info',repository:'tools'})
  assert.equal(nested.cwd,child)
  assert.equal(nested.git.added,1)
  await panel({action:'info',repository:'../store'},false)
  await panel({action:'patch',repository:'tools',path:'../file'},false)
})

test('details: initialize a plain directory and commit a new branch without a remote',async t=>{
  const {repo,panel,git} = await fixture(t)
  await rm(join(repo,'.git'),{recursive:true,force:true})
  assert(!existsSync(join(repo,'.git')))
  const initial = (await panel({action:'info'})).git
  assert.equal(initial.quick,'init')
  await panel({action:'git',op:'init',version:initial.version})
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  git('config','commit.gpgsign','false')
  git('config','core.hooksPath','/dev/null')
  writeFileSync(join(repo,'new file'),'hello')
  const state = (await panel({action:'info'})).git
  assert.equal(state.quick,'commit')
  await panel({action:'git',op:'commit',version:state.version,branch:'fish/new',message:'first',files:['new file']})
  assert.equal(git('branch','--show-current'),'fish/new')
  assert.equal((await panel({action:'info'})).git.quick,'publish')
})

test('details: CLI listener survives its original session and remains scoped by the inherited marker',
  {skip:process.platform!=='darwin'},async t=>{
    const {panel,ctx,repo} = await fixture(t)
    const child = spawn(process.execPath,['-e','require("node:net").createServer().listen(0,"127.0.0.1",()=>console.log("ready"))'],
      {cwd:repo,env:{CHONKYFISH_WORK_THREAD:ctx.threadId},stdio:['ignore','pipe','ignore']})
    t.after(()=>{if(child.exitCode===null && !child.signalCode) child.kill()})
    await once(child.stdout,'data',{signal:AbortSignal.timeout(4000)})
    const {servers} = await panel({action:'runtime'})
    assert.equal(servers[0]?.pid,child.pid)
    assert.equal(servers[0].source,'智能体')
    assert.equal((await panel({action:'runtime'},true,{threadId:randomUUID()})).servers.length,0)
  })
