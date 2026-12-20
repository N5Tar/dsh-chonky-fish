import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as flush} from 'node:timers/promises'
import {browserTool} from '../browser-tool.js'
import {browserDecisions} from '../jev/index.js'
import {browserPool} from '../../../desktop/work/browser-scheduler.js'
import {researchGroups} from '../../../desktop/work/algorithms/jev-research.js'

const urls=['https://a.example.org/','https://b.example.org/']
function setup(t,request,local=false,limit=3) {
  const ctrl=new AbortController()
  const options={threadId:'thread',turnId:'turn',signal:ctrl.signal,text:'阅读 '+urls.join(' 和 '),canApprove:()=>true}
  const calls=[]
  const model={requested:true,async acquire(){
    return {signal:ctrl.signal,release(){},worker:{async decide(state){
      calls.push(state)
      return {index:0,ms:1,batch:1,sequence:calls.length-1,sequences:2,backend:'gpu'}
    }}}
  }}
  if(local)options.quickBrowser=browserDecisions(options,model)
  const broker={pool:browserPool(()=>limit),request:(_,cmd,s)=>request(cmd,s)}
  const tool=browserTool(broker,options,()=>true)
  t.after(()=>tool.close())
  const send=async (input,signal)=>JSON.parse((await tool.call(input,signal)).contentItems[0].text)
  return {send,calls}
}
const opens=urls.map((url,i)=>({id:String(i),operation:'open',url}))

test('equivalent subject and destination queries reuse discovery, independent requests remain separate',()=>{
  const plan=researchGroups([{search:'Atlas Library'},{search:'Atlas library',path:['History']},
    {search:'Atlas pricing'},{search:'ATLAS pricing'},{search:'Atlas vs alternative'}],
    {domain:'library.example.org',query:'Atlas',forms:['Atlas']})
  assert.deepEqual(plan.groups,[[0,1],[2,3],[4]])
  assert.equal(plan.goals[1].search,undefined)
  assert.equal(plan.goals[4].search,'Atlas vs alternative')
})

test('one delegation starts independent research on both tabs before either completes',async t=>{
  const barrier=Promise.withResolvers(), opensSeen=[]
  const {send,calls}=setup(t,async c=>{
    if(c.operation==='open'){
      opensSeen.push(c.url)
      assert.equal(c.reuseExistingTab,false)
      assert.equal(c.parallelTask,true)
      if(opensSeen.length===2)barrier.resolve()
      await barrier.promise
      return {tabId:String(urls.indexOf(c.url)),url:c.url}
    }
    assert.equal(c.operation,'snapshot')
    const url=urls[c.tabId]
    return {tabId:c.tabId,url,pageUrl:url,title:c.tabId,text:'Complete page '+c.tabId,controls:[],readyState:'complete'}
  },true)
  const {results}=await send({operation:'parallel',tasks:opens.map(o=>({...o,research:[{focus:'Page title'}]}))})
  assert.equal(calls.length,2)
  assert.deepEqual(results.map(r=>[r.tabId,r.status,r.evidence[0].pages[0].url]),[['0','completed',urls[0]],['1','completed',urls[1]]])
  assert.deepEqual(results.map(r=>r.quickDecision.inference[0].sequence),[0,1])
  await assert.rejects(send({operation:'snapshot'}),/tabId/)
})

test('ordinary Agent has concurrency without a model, same tab operations serialize and another tab can proceed',async t=>{
  const latch=Promise.withResolvers(), started=[]
  const {send}=setup(t,async c=>{
    started.push(c.tabId)
    if(started.length===1)await latch.promise
    return {tabId:c.tabId}
  })
  const op=tabId=>send({operation:'snapshot',tabId})
  const a=op('A'),next=op('A'),b=op('B')
  await b
  assert.deepEqual(started,['A','B'])
  latch.resolve()
  await Promise.all([a,next])
  assert.deepEqual(started,['A','B','A'])
})

test('validate the graph before work, skip failed dependencies, preserve independent results and limit concurrency',async t=>{
  let running=0,high=0
  const {send}=setup(t,async c=>{
    high=Math.max(high,++running)
    await flush()
    running--
    if(c.url===urls[0])throw Error('User has control')
    return {tabId:'B'}
  },false,1)
  const batch=tasks=>send({operation:'parallel',tasks})
  await assert.rejects(batch([opens[0],opens[0]]))
  await assert.rejects(batch(opens.map((x,i)=>({...x,dependsOn:[String(1-i)]}))))
  await assert.rejects(batch([opens[0],{...opens[1],threadId:'other'}]))
  await assert.rejects(batch([opens[0],{...opens[1],url:'file:///x'}]))
  assert.equal(high,0)
  const {results}=await batch([...opens,{...opens[1],id:'C',dependsOn:['0']}])
  assert.equal(high,1)
  assert.deepEqual(results.map(r=>r.status),['needs_user','completed','blocked'])
})

test('an aborted queued tab does not run or cancel another tab',async t=>{
  const controller=new AbortController(), release=Promise.withResolvers(), calls=[]
  const {send}=setup(t,async c=>{calls.push(c.tabId);await release.promise;return {tabId:c.tabId}},false,1)
  const a=send({operation:'snapshot',tabId:'A'})
  const b=send({operation:'snapshot',tabId:'B'},controller.signal)
  controller.abort()
  await assert.rejects(b,{name:'AbortError'})
  release.resolve()
  await a
  assert.deepEqual(calls,['A'])
})

test('collapsed navigation is discovered and revalidated without clicking stale desktop refs',async t=>{
  let url=urls[0], wide=0
  const {send}=setup(t,async c=>{
    assert.notEqual(c.operation,'act')
    if(c.operation==='navigate')url=c.url
    if(c.localDesktop)wide++
    return {url,tabId:'x',title:'Page',text:'body',viewportSetting:{mode:'fill'},readyState:'complete',
      controls:c.localDesktop?[{kind:'link',ref:'test-1',href:urls[0]+'contents',name:'Contents'}]:[]}
  },true)
  const r=await send({operation:'open',url,research:[{path:['Contents'],focus:'Chapter list'}]})
  assert.equal(r.quickDecision.status,'completed')
  assert.equal(wide,2)
  assert.equal(url,urls[0]+'contents')
})

test('a custom viewport is retained when a requested link is unavailable',async t=>{
  let widened=false
  const {send}=setup(t,async c=>{
    if(c.localDesktop)widened=true
    return {url:urls[0],tabId:'x',title:'Page',text:'body',viewportSetting:{mode:'preset'},readyState:'complete',controls:[]}
  },true)
  const r=await send({operation:'open',url:urls[0],research:[{path:['Contents'],focus:'Chapter list'}]})
  assert.equal(r.quickDecision.status,'needs_agent')
  assert.equal(widened,false)
})

test('ordinary open discovers independent sections and fans out ordered detail reads within the global limit', {timeout:5000},async t=>{
  const pages=new Map()
  const base=urls[0], opened=[]
  const link=(name,href,ordinal)=>({name,href:base+href,ref:'a-'+ordinal,kind:'link',ordinal,featured:true})
  let running=0,peak=0
  const {send}=setup(t,async c=>{
    if(c.operation==='open'){
      assert.equal(c.tabId,undefined)
      assert.equal(c.reuseExistingTab,false)
      const tabId='tab'+opened.length
      pages.set(tabId,c.url)
      opened.push(c.url)
      peak=Math.max(++running,peak)
      await new Promise(resolve=>setTimeout(resolve,c.url.endsWith('1')?30:8))
      running--
      return {tabId,url:c.url}
    }
    assert.equal(c.operation,'snapshot')
    const url=pages.get(c.tabId), part=url.slice(base.length)
    const controls=part===''?[link('Plants','plants',0),link('Animals','animals',1)]:
      !part.includes('/')?[1,2,3].map(i=>link('Record '+i,part+'/'+i,i)):[]
    return {url,tabId:c.tabId,controls,title:part,text:'Record '+part,readyState:'complete'}
  },true,3)
  const result=await send({operation:'open',url:base,research:[
    {focus:'Atlas'}, {focus:'Plant traits',path:['Plants'],count:3}, {focus:'Animal traits',path:['Animals'],count:3},
  ]})
  assert.equal(result.quickDecision.status,'completed',JSON.stringify(result.evidence))
  assert.equal(peak,3)
  assert.equal(result.concurrency.peak,3)
  assert.equal(result.concurrency.branches,8)
  assert.equal(opened.filter(u=>u===base).length,1)
  assert.equal(result.quickDecision.branches.filter(b=>b.kind==='goal').length,2)
  assert.equal(result.quickDecision.branches.filter(b=>b.kind==='detail').length,6)
  assert.deepEqual(result.evidence.slice(1).map(e=>e.pages.map(p=>p.url)),
    ['plants','animals'].map(k=>[1,2,3].map(i=>base+k+'/'+i)))
})

test('nested groups give up capacity without releasing parent tab ownership', {timeout:3000},async()=>{
  for (const count of [1,2,3]) {
    const pool=browserPool(()=>count), signal=new AbortController().signal
    const seen=[]
    const work=[1,2,3].map(k=>pool.schedule(k,signal,async lane=>{
      await lane.map([1,2],(_,i,child)=>child.map([1,2],async ()=>flush()))
      seen.push(k)
    }))
    await Promise.all([...work,pool.schedule(1,signal,()=>assert.ok(seen.includes(1)))])
    assert.equal(seen.length,3)
  }
})

test('a verified public destination discovered in this turn can continue research, an unseen one cannot',async t=>{
  let current=''
  const known='https://third.example.org/index'
  const {send}=setup(t,async c=>{
    if(c.operation==='open')current=c.url
    return {url:current,tabId:'x',title:'Site',text:'Page',controls:current===urls[0]?
      [{name:'Chapter',ref:'a-1',kind:'link',href:known}]:[],readyState:'complete'}
  },true)
  const read=url=>send({operation:'open',url,research:[{focus:'Page title'}]})
  await read(urls[0])
  assert.equal((await read(known)).quickDecision.status,'completed')
  assert.equal((await read(known+'/other')).quickDecision,undefined)
})

test('an independent search starts while discovery is pending and is not replaced by the initial query', {timeout:6000},async t=>{
  const signal=new AbortController().signal
  const options={signal,threadId:'x',turnId:'t',canApprove:()=>true,
    text:'搜索“Atlas”。再搜索“Herbs”。'}
  const manager={requested:true,async acquire(){
    return {signal,release(){},worker:{async decide(){return {index:0,ms:2}}}}
  }}
  const home='https://www.google.com/'
  const tabs=new Map(), gate=Promise.withResolvers()
  const broker={pool:browserPool(()=>2),async request(_,c){
    let id=c.tabId
    if(c.operation==='open'){
      id=String(tabs.size)
      tabs.set(id,{value:'',url:home})
      if(tabs.size===2)gate.resolve()
      await gate.promise
    }
    const tab=tabs.get(id)
    if(c.action==='type')tab.value=c.text
    if(c.action==='press')tab.url=home+'search?q='+tab.value
    const controls=[{kind:'search',name:'Search',ref:'field-1',value:tab.value}]
    if(tab.url!==home)controls.push({kind:'link',name:tab.value,ref:'item-1',href:'https://example.org/result'})
    return {tabId:id,url:tab.url,text:tab.value||'Search',title:tab.value+' results',controls}
  }}
  const tool=browserTool(broker,{...options,quickBrowser:browserDecisions(options,manager)},()=>true)
  t.after(tool.close)
  const result=await tool.call({operation:'open',url:home,research:[{focus:'Atlas',search:'Atlas'},{focus:'Herbs',search:'Herbs'}]})
  const data=JSON.parse(result.contentItems[0].text)
  assert.equal(data.concurrency.peak,2)
  assert.deepEqual([...tabs.values()].map(t=>t.value),['Atlas','Herbs'])
  assert.deepEqual(data.evidence.map(g=>g.focus),['Atlas','Herbs'])
  assert.equal(data.quickDecision.status,'completed',JSON.stringify(data.evidence))
})
