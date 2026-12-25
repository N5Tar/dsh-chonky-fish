import assert from 'node:assert/strict'
import { resolveTaskExecution } from '../../store.js'

const catalog = [
  { id:'codex',enabled:true,available:true },
  { id:'agy',enabled:true,available:true },
  { id:'cursor',enabled:false,available:true },
]
const infos = {
  codex:{available:true,model:'gpt-5-codex',effort:'medium',models:[{id:'gpt-5-codex'},{id:'gpt-5.1-codex'}]},
  agy:{available:true,model:'gemini-2.5-pro',effort:'high',models:[{id:'gemini-2.5-pro'}]},
}
let projectThreads = [], globalThreads = []
const db = { prepare(sql) { return { all() { return sql.includes('projectId=?') ? projectThreads : globalThreads } } } }
const resolve = (options = {}) => resolveTaskExecution({ projectId:'p1',row:{},override:null,catalog,inspect:id=>infos[id],
  agentEnabled:driver=>driver !== 'cursor',db,providers:{codex:{},agy:{},cursor:{}},...options })

assert.deepEqual(resolve({override:{provider:'agy',model:'gemini-2.5-pro',effort:'high'}}),
  {provider:'agy',model:'gemini-2.5-pro',effort:''},'single dispatch override wins and non-Codex effort is cleared')
assert.throws(()=>resolve({override:{provider:'cursor'}}),/指定的任务执行器不可用/,'explicit unavailable override rejects')
assert.deepEqual(resolve({row:{defaultProvider:'codex',defaultModel:'gpt-5.1-codex',defaultEffort:'high'}}),
  {provider:'codex',model:'gpt-5.1-codex',effort:'high'},'project defaults beat recent sessions')
assert.deepEqual(resolve({row:{defaultProvider:'codex',defaultModel:'gone-model',defaultEffort:'high'}}),
  {provider:'codex',model:'gpt-5-codex',effort:'high'},'unavailable project model falls back to provider model')
projectThreads = [
  {provider:'codex',instanceId:'cursor',model:'gpt-5-codex',effort:'high'},
  {provider:'codex',instanceId:null,model:'gpt-5.1-codex',effort:'high'},
]
assert.deepEqual(resolve({row:{defaultProvider:'missing'}}),
  {provider:'codex',model:'gpt-5.1-codex',effort:'high'},'first usable same-project session wins')
projectThreads = []
globalThreads = [{provider:'agy',instanceId:null,model:'gemini-2.5-pro',effort:'high'}]
assert.deepEqual(resolve(),{provider:'agy',model:'gemini-2.5-pro',effort:''},'global session is fallback and non-Codex effort is cleared')
globalThreads = []
assert.deepEqual(resolve(),{provider:'codex',model:'gpt-5-codex',effort:'medium'},'first available provider is final fallback')
assert.deepEqual(resolve({catalog:[
  {id:'codex',enabled:false,available:true,overrides:{p1:true}},
  {id:'agy',enabled:false,available:true,overrides:{}},
]}),{provider:'codex',model:'gpt-5-codex',effort:'medium'},
'project-level enablement overrides a disabled global provider')
console.log('task execution resolution tests passed')
