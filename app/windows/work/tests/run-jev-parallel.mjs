import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as flush} from 'node:timers/promises'
import {browserTool} from '../browser-tool.js'
import {browserDecisions} from '../jev/index.js'
import {browserPool} from '../../../desktop/work/browser-scheduler.js'
import {researchGroups} from '../../../desktop/work/algorithms/jev-policy.js'

const urls=['https://a.example.org/','https://b.example.org/']
function setup(t,request,local=false,limit=3) {
  const ctrl=new AbortController()
  const options={threadId:'thread',turnId:'turn',signal:ctrl.signal,text:'阅读 '+urls.join(' 和 '),canApprove:()=>true}
  const calls=[]
  const model={requested:true,async acquire(){
    return {signal:ctrl.signal,release(){},worker:{async decide(state,question,labels){
      calls.push(state)
      const quoted = question?.match(/"([^"]+)"/)?.[1]?.toLowerCase()
      const hit = quoted && Array.isArray(labels) ? labels.findIndex(l => l.toLowerCase().includes(quoted)) : -1
      return {index:hit>=0?hit:0,ms:1,batch:1,sequence:calls.length-1,sequences:2,backend:'gpu'}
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

test('goals sharing search and domain share one group, independent queries run separately',()=>{
  const plan=researchGroups([
    {focus:'Main',search:'Atlas',domain:'library.example.org'},
    {focus:'History',search:'atlas',domain:'library.example.org',path:['History']},
    {focus:'Pricing',search:'Atlas pricing'},
    {focus:'Pricing details',search:'ATLAS pricing'},
    {focus:'Compare',search:'Atlas vs alternative'},
  ])
  assert.deepEqual(plan.groups,[[0,1],[2,3],[4]])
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
    return {tabId:c.tabId,url,pageUrl:url,title:c.tabId,text:'Complete page '+c.tabId,nodes:[],readyState:'complete'}
  },true)
  const {results}=await send({operation:'parallel',tasks:opens.map(o=>({...o,research:[{focus:'Page title'}]}))})
  assert.deepEqual(results.map(r=>[r.tabId,r.status,r.evidence[0].pages[0].url]),[['0','completed',urls[0]],['1','completed',urls[1]]])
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
      nodes:c.localDesktop?[{role:'link',ref:'test-1',href:urls[0]+'contents',name:'Contents'}]:[]}
  },true)
  const r=await send({operation:'open',url,research:[{path:['Contents'],focus:'Chapter list'}]})
  assert.equal(r.quickDecision.status,'completed')
  assert.equal(wide,1)
  assert.equal(url,urls[0]+'contents')
})

test('a custom viewport is retained when a requested link is unavailable',async t=>{
  let widened=false
  const {send}=setup(t,async c=>{
    if(c.localDesktop)widened=true
    return {url:urls[0],tabId:'x',title:'Page',text:'body',viewportSetting:{mode:'preset'},readyState:'complete',nodes:[]}
  },true)
  const r=await send({operation:'open',url:urls[0],research:[{path:['Contents'],focus:'Chapter list'}]})
  assert.equal(r.quickDecision.status,'needs_agent')
  assert.equal(widened,false)
})

test('ordinary open discovers independent sections and fans out ordered detail reads within the global limit', {timeout:5000},async t=>{
  const pages=new Map()
  const base=urls[0], opened=[]
  const link=(name,href,ordinal)=>({name,href:base+href,ref:'a-'+ordinal,role:'link'})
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
    const nodes=part===''?[link('Plants','plants',0),link('Animals','animals',1)]:
      !part.includes('/')?[1,2,3].map(i=>link('Record '+i,part+'/'+i,i)):[]
    return {url,tabId:c.tabId,nodes,title:part,text:'Record '+part,readyState:'complete'}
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

test('any public HTTPS URL accepts explicit research while private or unsafe URLs are rejected',async t=>{
  let current=''
  const other='https://third.example.org/index'
  const {send}=setup(t,async c=>{
    if(c.operation==='open')current=c.url
    return {url:current,tabId:'x',title:'Site',text:'Page',nodes:[],readyState:'complete'}
  },true)
  const read=url=>send({operation:'open',url,research:[{focus:'Page title'}]})
  assert.equal((await read(other)).quickDecision.status,'completed')
  assert.equal((await read('http://127.0.0.1:8080/page')).quickDecision,undefined)
  assert.equal((await read('https://third.example.org/login')).quickDecision,undefined)
})

test('an independent search starts while discovery is pending and is not replaced by the initial query', {timeout:6000},async t=>{
  const signal=new AbortController().signal
  const options={signal,threadId:'x',turnId:'t',canApprove:()=>true,
    text:'搜索“Atlas”。再搜索“Herbs”。'}
  const manager={requested:true,async acquire(){
    return {signal,release(){},worker:{async decide(){return {index:0,ms:2}}}}
  }}
  const home='https://catalog.example.org/'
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
    const nodes=[{role:'searchbox',search:true,name:'Search',ref:'field-1',value:tab.value}]
    if(tab.url!==home)nodes.push({role:'link',name:tab.value,ref:'item-1',href:'https://example.org/result'})
    return {tabId:id,url:tab.url,text:tab.value||'Search',title:tab.value+' results',nodes}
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

test('parallel goals can click non-link tab buttons on a shared starting page by reopening and re-resolving refs', async t => {
  const base = urls[0]
  const tabs = new Map()
  let nextTab = 0
  const { send } = setup(t, async c => {
    if (c.operation === 'open') {
      const tabId = 'tab-' + (++nextTab)
      tabs.set(tabId, { url: c.url, view: 'home' })
      return { tabId, url: c.url }
    }
    const state = tabs.get(c.tabId)
    if (c.operation === 'act' && c.action === 'click') {
      if (c.locator === 'aria-ref=' + c.tabId + '-specs') state.view = 'specs'
      else if (c.locator === 'aria-ref=' + c.tabId + '-faq') state.view = 'faq'
      else throw Error('Stale ref: ' + c.locator)
      return { tabId: c.tabId, done: true }
    }
    const nodes = state.view === 'home'
      ? [
          { role: 'tab', name: 'Specs', ref: c.tabId + '-specs' },
          { role: 'tab', name: 'FAQ', ref: c.tabId + '-faq' },
        ]
      : []
    return {
      tabId: c.tabId,
      url: state.url,
      title: 'Product ' + state.view,
      text: 'Section content for ' + state.view,
      nodes,
      readyState: 'complete',
    }
  }, true, 2)
  const result = await send({
    operation: 'open',
    url: base,
    research: [
      { focus: 'Specs details', path: ['Specs'] },
      { focus: 'FAQ answers', path: ['FAQ'] },
    ],
  })
  assert.equal(result.quickDecision.status, 'completed', JSON.stringify(result))
  assert.deepEqual(result.evidence.map(e => e.pages[0]?.title), ['Product specs', 'Product faq'])
})

test('pickSearchBox disambiguates duplicate searchbox labels so native unique-option validation never fails', async t => {
  const seenLabels = []
  const ctrl = new AbortController()
  const options = { threadId: 's', turnId: 't', signal: ctrl.signal, text: '搜索文档', canApprove: () => true }
  const manager = {
    requested: true,
    async acquire() {
      return {
        signal: ctrl.signal,
        release() {},
        worker: {
          capacity: 2,
          async decide(_state, _question, labels) {
            seenLabels.push(labels)
            assert.equal(new Set(labels).size, labels.length, 'Duplicate labels sent to native worker: ' + JSON.stringify(labels))
            return { index: 1, ms: 1 }
          },
        },
      }
    },
  }
  const home = 'https://docs.example.org/'
  let value = '', url = home
  const broker = {
    pool: browserPool(() => 1),
    async request(_, c) {
      if (c.operation === 'open') return { tabId: 's1', url: c.url }
      if (c.action === 'type') value = c.text
      if (c.action === 'press') url = home + 'search?q=' + value
      return {
        tabId: 's1', url, title: 'Docs', text: value || 'Docs', readyState: 'complete',
        nodes: [
          { role: 'searchbox', search: true, name: 'Search', ref: 'sb-1', value: '', inNav: true },
          { role: 'searchbox', search: true, name: 'Search', ref: 'sb-2', value },
          { role: 'searchbox', search: true, name: 'Search', ref: 'sb-3', value: '' },
        ],
      }
    },
  }
  const tool = browserTool(broker, { ...options, quickBrowser: browserDecisions(options, manager) }, () => true)
  t.after(tool.close)
  const result = JSON.parse((await tool.call({ operation: 'open', url: home, research: [{ focus: 'Results', search: 'metal' }] })).contentItems[0].text)
  assert.equal(result.quickDecision.status, 'completed', JSON.stringify(result))
  assert.ok(seenLabels.some(l => l.includes('[searchbox] Search (nav)') && l.includes('[searchbox] Search') && l.includes('[searchbox] Search #2')))
})
