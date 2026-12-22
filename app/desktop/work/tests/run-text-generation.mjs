import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { openWorkspace } from '../store.js'
import { contextMeter } from '../../ui/work/algorithms/context.js'
import { textReply } from '../agy-text-generation.js'
import { ProtocolError } from '../protocol/rpc.js'
import { generatorApi } from '../text-api.js'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fish-text-tests-')))
  const directory = join(root, 'work'), path = join(root, 'project')
  mkdirSync(directory)
  mkdirSync(path)
  const generated = [], turns = []
  const runner = {
    configure() {}, notices: () => false,
    inspect: () => ({available:true, modelsStatus:'ready', models:[{id:'one'}, {id:'two'}]}),
    async generateText(options) {
      generated.push(options)
      return '测试标题'
    },
    async run(options) {
      turns.push(options)
      const { onEvent, onUsage } = options
      onEvent({ type:'session', sessionId:'s-' + options.instanceId, model:options.model })
      onUsage({ used:15200, size:16000, total:24000 })
      onUsage({ primary:60 })
      const step = { type:'step', id:'c', kind:'compaction', title:'压缩上下文' }
      onEvent({ ...step, status:'running' })
      if (options.text !== '/compact') onUsage({ used:1234, size:16000, total:25000 })
      onEvent({ ...step, status:'completed', detail:'摘要' })
      onEvent({ type:'delta', text:'答复' })
      return {status:'completed'}
    },
  }
  let ws
  function open() { ws = openWorkspace({directory,protectedRoots:[],runner}) }
  open()
  t.after(async()=>{ await ws.close(); rmSync(root,{recursive:true,force:true}) })
  function request(type,args={}) {
    const result = ws.handle({requestId:randomUUID(),type,...args})
    assert.equal(result.ok,true,result.error)
    return result
  }
  const {projectId} = request('openProject',{path})
  const {threadId} = request('createThread',{projectId,provider:'codex'})
  const send = async(draft,model='one')=>{
    request('saveDraft',{threadId,draft,model,effort:''})
    request('startTurn',{threadId,draft,inputId:randomUUID()})
    await setImmediate()
    await setImmediate()
  }
  const generator = async(op,args={},expected=true)=>{
    const result = await ws.handle({type:'providerSettings',requestId:randomUUID(),input:{action:'textGenerators',op,...args}})
    assert.equal(result.ok,expected,result.error)
    return result.data
  }
  return {send,request,threadId,projectId,directory,generated,turns,generator,runner,
    thread:()=>request('snapshot').state.threads.find(t=>t.id===threadId),
    restart:async()=>{ await ws.close(); open() }}
}

test('title runs once, compaction remains one item, window follows the thread and model, not quota or lifetime tokens',async t=>{
  const f = fixture(t)
  await f.send('描述任务')
  assert.equal(f.thread().title,'测试标题')
  assert.equal(f.generated[0].provider,'codex')
  assert.deepEqual(f.thread().contextUsage,{used:1234,size:16000})
  const steps = f.thread().messages.filter(item=>item.kind==='compaction')
  assert.equal(steps.length,1)
  assert.equal(steps[0].status,'completed')
  assert.equal(steps[0].text,'摘要')
  assert.match(steps[0].summary,/→/)
  await f.restart()
  assert.deepEqual(f.thread().contextUsage,{used:1234,size:16000})
  await f.send('/compact')
  assert.equal(f.turns.at(-1).sessionId,'s-codex')
  assert.equal(f.thread().contextUsage,undefined)
  await f.send('继续对话')
  assert.equal(f.thread().contextUsage.used,1234)
  assert.equal(f.generated.length,1)
  assert.equal(f.turns.at(-1).sessionId,'s-codex')
  const result = f.request('createThread',{projectId:f.projectId,provider:'codex'})
  assert.equal(result.state.threads.find(row=>row.id===result.threadId).contextUsage,undefined)
  f.request('saveDraft',{threadId:f.threadId,model:'two',effort:'',draft:''})
  assert.equal(f.thread().contextUsage,undefined)
  assert.equal(contextMeter({used:8,size:10}).tone,'warning')
  assert.equal(contextMeter({used:9,size:10}).tone,'high')
  assert.equal(contextMeter({used:90,size:null}).percent,undefined)
})

test('辅助生成器可以保存和测试未出现在缓存中的 CLI 模型', async t => {
  const f = fixture(t)
  const chosen = { provider: 'agy', model: 'saved-model' }
  f.runner.inspect = () => ({ available: true, modelsStatus: 'error', models: [] })
  const data = await f.generator('select', { name: 'title', ...chosen })
  assert.deepEqual({ ...data.selections.title }, chosen)
  await f.generator('test', chosen)
  assert.equal(f.generated.at(-1).model, chosen.model)
  await f.generator('select', { name: 'title', ...chosen, model: '' }, false)
})

test('API model discovery and test, encrypted credentials, per-purpose routing, opt-in dictation and safe fallback',async t=>{
  const f = fixture(t)
  const key = randomUUID(), calls = []
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls.push({url,...opts})
    assert.equal(opts.redirect,'error')
    if (url.endsWith('/models')) return Response.json({data:[{id:'tiny'},{id:'tiny'}]})
    if (url.endsWith('/messages')) return Response.json({content:[{type:'text',text:'标点。'}]})
    return Response.json({choices:[{message:{content:'来自 API'}}]})
  })
  await f.generator('connect',{kind:'compatible',name:'test',endpoint:'http://other.test/v1',key},false)
  assert.equal(calls.length,0)
  const first = await f.generator('connect',{kind:'openai',name:'test',key})
  assert.equal(JSON.stringify(first).includes(key),false)
  assert.deepEqual(first.generators[0].models,['tiny'])
  const choice = {provider:first.connected,model:'tiny'}
  assert.equal(calls[0].headers.Authorization,'Bearer '+key)
  await f.generator('select',{name:'title',...choice})
  await f.generator('select',{name:'git',provider:'agy',model:'one'})
  await f.restart()
  assert.equal(readFileSync(join(f.directory,DESKTOP.files.workDirectory,DESKTOP.files.workStore)).includes(key),false)
  assert.equal((await f.generator('read')).selections.git.provider,'agy')
  assert.equal(calls.length,1)
  await f.generator('test',choice)
  assert.equal(calls.at(-1).headers.Authorization,'Bearer '+key)
  await f.send('测试一句话')
  assert.equal(f.thread().title,'来自 API')
  assert.equal(f.turns.length,1)
  const dictation = {threadId:f.threadId,text:'标点'}
  assert.equal((await f.generator('speech',dictation)).text,undefined)
  await f.generator('cleanup',{enabled:true})
  assert.equal((await f.generator('speech',dictation)).text,'来自 API')
  const other = await f.generator('connect',{kind:'anthropic',name:'其他',key})
  await f.generator('select',{name:'speech',model:'tiny',provider:other.connected})
  assert.equal((await f.generator('speech',dictation)).text,'标点。')
  assert.equal(calls.at(-1).headers['x-api-key'],key)
  await f.generator('connect',{id:first.connected,kind:'compatible',endpoint:'https://example.test/v1',name:'test',key:''})
  assert.equal(calls.at(-1).headers.Authorization,undefined)
  const removed = await f.generator('remove',{id:first.connected})
  assert.equal(removed.selections.title,null)
  assert.equal(removed.selections.speech.provider,other.connected)
  await f.generator('select',{name:'speech',provider:null})
  f.runner.generateText = async()=>{ throw new Error() }
  assert.equal((await f.generator('speech',dictation)).text,undefined)
})

test('agy helper uses default mode, forwards maxTokens and preserves protocol failures',async t=>{
  const cwd = realpathSync(mkdtempSync(join(tmpdir(),'fish-helper-')))
  t.after(()=>rmSync(cwd,{force:true,recursive:true}))
  const messages = []
  const rpc = {
    options:{cwd,prompt:'生成文字',textOnly:true,maxTokens:8192},
    async setup(method,params) {
      if (method==='initialize') return {protocolVersion:1,agentCapabilities:{}}
      if (method==='session/new') {
        assert.deepEqual(params.mcpServers,[])
        return {sessionId:'s',configOptions:[{id:'mode',category:'mode',currentValue:'dangerous'}]}
      }
      assert.equal(method,'session/set_config_option')
      assert.equal(params.value,'default')
      return {}
    },
    session(sessionId){this.identity={sessionId}},start(_method,params){assert.equal(params.maxTokens,8192); return 1},
    next:async()=>messages.shift(),
  }
  const notify = update=>({method:'session/update',params:{sessionId:'s',update}})
  messages.push(notify({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'标题'}}),{id:1,result:{stopReason:'end_turn'}})
  assert.equal((await textReply(rpc)).text,'标题')
  messages.push(notify({sessionUpdate:'tool_call'}))
  await assert.rejects(()=>textReply(rpc), ProtocolError)
})

test('API text generation keeps the ordinary 4096 token cap and accepts the memory-specific cap', async t => {
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    bodies.push(JSON.parse(options.body))
    return Response.json({ content: [{ type: 'text', text: 'ok' }] })
  })
  const api = generatorApi({ kind: 'anthropic', endpoint: 'https://example.test/v1', key: 'test' }, new AbortController().signal)
  await api.generate('model', 'short')
  await api.generate('model', 'memory', DESKTOP.work.memories.maxTokens)
  assert.equal(bodies[0].max_tokens, 4096)
  assert.equal(bodies[1].max_tokens, 8192)
})
