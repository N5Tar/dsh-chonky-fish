import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createTaskEnvironment } from '../../../../shared/platform/task-environment.js'
import { openDatabase } from '../../database.js'
import { createTaskStore } from '../store.js'
import { connectionEnvironment } from '../../../ui/work/project/environment.js'

let child, launched, installed = false
const env = { LOCALAPPDATA: tmpdir(), SystemRoot: tmpdir(), GITHUB_TOKEN: 'fake-token' }
const taskEnvironment = createTaskEnvironment({
  env, platform:'win32', resolveProgram: async name => name === 'git' || installed ? name : '',
  exists: async () => {},
  spawn(binary, args, options) {
    launched = { binary, args, options }
    child = new EventEmitter()
    child.unref = () => {}
    queueMicrotask(() => child.emit('spawn'))
    return child
  },
})
const info = await taskEnvironment('environment')
assert.equal(info.git, true)
assert.equal(info.gh, false)
assert.equal(info.manager, 'winget')
assert.equal(info.tokenAvailable, true)
assert.ok(!JSON.stringify(info).includes(env.GITHUB_TOKEN))
const directory = mkdtempSync(join(tmpdir(),'fish-env-'))
const database = openDatabase(directory)
try {
  const { db } = database
  db.exec(`INSERT INTO project(id,name,path,device,inode) VALUES('p','project','test','0','0');
    INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES('t','p','codex','','now');
    INSERT INTO turn(id,threadId,inputId,provider,status,updatedAt,startedAt) VALUES('turn','t','i','codex','running','now','now')`)
  const store = createTaskStore({ ...database, enabled:()=>true, projectPath:()=>directory, taskEnvironment,
    adapters:[{id:'github', capabilities:{}, async listChanges(){}, async createTask(){}, async postComment(){}, async testConnection() { throw Object.assign(new Error(), {code:'GH_NOT_INSTALLED'}) }}] })
  const ctx = { projectId:'p', threadId:'t', turnId:'turn', taskId:null, dispatchLocked:false }
  const install = { command:'env.install', args:{} }
  await assert.rejects(store.handle({action:'configure',projectId:'p',config:{adapter:'github',repositoryUrl:'https://github.com/a/b'}}), {code:'GH_NOT_INSTALLED'})
  await assert.rejects(store.handle({action:'installGh',projectId:'p',command:'other'}))
  await assert.rejects(store.handleAgent({...install,args:{tool:'other'}},ctx,async()=>'install'))
  assert.equal((await store.handleAgent(install,ctx,async()=>'cancel')).started,false)
  assert.equal(launched,undefined)
  assert.equal((await store.handleAgent(install,ctx,async question=>{
    assert.equal(question.detail,info.command)
    return 'install'
  })).started,true)
  assert.equal(launched.options.env.GITHUB_TOKEN, undefined)
  assert.deepEqual(launched.args,['install','--id','GitHub.cli','--exact','--source','winget'])
  await assert.rejects(taskEnvironment('installGh'), {code:'INSTALL_UNAVAILABLE'})
  child.emit('exit',1)
  assert.equal((await taskEnvironment('environment')).failed,true)
  installed = true
  assert.equal((await store.handleAgent({command:'env.check',args:{}},ctx)).gh,true)
  store.shutdown()
} finally {
  database.close()
  rmSync(directory,{recursive:true,force:true})
}

const mac = createTaskEnvironment({platform:'darwin',env:{},posix:async name=>name==='brew'?'/opt/homebrew/bin/brew':''})
assert.equal((await mac('environment')).command,'brew install gh')
const missing = createTaskEnvironment({platform:'win32',env:{}})
await assert.rejects(missing('installGh'), {code:'INSTALL_UNAVAILABLE'})

class Element {
  children = []
  classList = {toggle(){}}
  addEventListener(name, callback) { this[name] = callback }
  append(...items) { this.children.push(...items) }
  replaceChildren() { this.children = [] }
  find(label) { return this.textContent === label ? this : this.children.map(child => child.find(label)).find(Boolean) }
}
globalThis.document = {createElement:()=>new Element(),hidden:false}
const host = new Element(), actions = []
const draft = {adapter:'github',repositoryUrl:'https://github.com/a/b',assignee:'owner'}
const checked = Promise.withResolvers()
const guide = connectionEnvironment({projectId:'p',draft,current:()=>true,initial:{...info,pollMs:1},verified:checked.resolve,
  request:async action=>{
    actions.push(action)
    if (action==='installGh') return {started:true}
    if (action==='environment') return {...info,gh:true}
    if (action==='testConnection') return {authenticatedUser:'owner'}
    assert.fail(action)
  }})
guide.mount(host,'',new Element())
host.find('安装 GitHub CLI').click()
assert.deepEqual(actions,[])
await host.find('确认安装').click()
assert.equal((await checked.promise).authenticatedUser,'owner')
assert.deepEqual(actions,['installGh','environment','testConnection'])
assert.equal(draft.assignee,'owner')
guide.close()
const pending = Promise.withResolvers()
const nextHost = new Element()
let attempts = 0
const authGuide = connectionEnvironment({
  projectId:'p', draft, current:()=>true, initial:{...info,gh:true,pollMs:1},
  request: async action => {
    if (action === 'environment') return {...info,gh:true,pollMs:1}
    assert.equal(action,'testConnection')
    if (++attempts === 1) throw Object.assign(new Error(),{code:'AUTH_REQUIRED'})
    return {authenticatedUser:'second'}
  },
  verified:pending.resolve,
})
authGuide.mount(nextHost,'',new Element())
authGuide.loginStarted()
assert.equal((await pending.promise).authenticatedUser,'second')
assert.equal(attempts,2)
authGuide.close()
let count = 0
const dismiss = connectionEnvironment({projectId:'p', draft, current:()=>true, initial:{...info,gh:true,pollMs:1},
  request:async()=>{count++}})
dismiss.mount(new Element(),'',new Element())
dismiss.loginStarted()
dismiss.close()
await new Promise(resolve=>setTimeout(resolve,10))
assert.equal(count,0)
console.log('PASS FishEnv, terminal-free installation stubs, confirmation and repository recheck')
