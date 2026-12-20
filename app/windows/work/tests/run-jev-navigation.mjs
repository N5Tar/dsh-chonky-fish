import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decisionGoal, proposals, readPage } from '../../../desktop/work/algorithms/jev-search.js'
import { navigationTarget } from '../../../desktop/work/algorithms/jev-navigation.js'
import { browserDecisions } from '../jev/index.js'
import { browserTool } from '../browser-tool.js'

const base='https://library.example.org/'
const command={operation:'snapshot',text:'进入 Catalog，查看今年新增的图书及作者',url:base,tabId:'library'}
const req=decisionGoal(command.text,command)
const item=(name,path)=>({name,kind:'link',ref:'item-'+path,href:base+path})
const noise=Array.from({length:365},(_,n)=>item('Book '+n,'book/'+n))
const catalog=item('Catalog 352 (352)','catalog')
const home={url:base,title:'Library',tabId:'library',text:'Browse',controls:[...noise,catalog]}
const history=()=>({submitted:new Set(),visited:new Set()})

test('short link goal excludes the business instruction in multiple languages',()=>{
  assert.equal(req.query,'Catalog')
  assert.doesNotMatch(req.goal,/作者/)
  assert.equal(navigationTarget('打开「产品与服务」并比较三个方案'),'产品与服务')
  assert.equal(navigationTarget('Open the Team Directory tab and compare roles'),'Team Directory')
  assert.equal(navigationTarget('进入服务中心，然后查看相关信息'),'服务中心')
  assert.equal(navigationTarget('Go to “Science, History and Art” to read details'),'Science, History and Art')
  assert.equal(navigationTarget('年度新闻'),'年度新闻')
  assert.ok(readPage({...home,url:catalog.href,title:'Catalog · Library'},req).verified)
  assert.equal(readPage({...home,url:base+'old',title:'Catalogues'},req).verified,false)
})

test('a matching late link excludes unrelated links, missing and ambiguous targets yield',()=>{
  const p=proposals(req,home,history())
  assert.deepEqual(p.choices.map(x=>x.op),['navigate','defer'])
  assert.equal(p.choices[0].href,catalog.href)
  assert.equal(proposals(req,{...home,controls:noise},history()).halt,'needs_agent')
  const rival=[item('Catalog','blue'),item('Catalog','red')]
  assert.equal(proposals(req,{...home,controls:rival},history()).halt,'needs_agent')
  const old={...home,title:'Catalog — Home',url:base+'catalog'}
  assert.equal(proposals(req,old,history()).choices[0].op,'finish')
})

function fixture(t,controls,landing) {
  let url=base
  const actions=[], questions=[],controller=new AbortController()
  const options={threadId:'library',turnId:'work',signal:controller.signal,text:command.text,canApprove:()=>true}
  const manager={requested:true,async acquire(){
    return {signal:controller.signal,release(){},worker:{async decide(state,question,labels){
      questions.push({state,labels})
      return {index:0,ms:4}
    }}}
  }}
  const broker={async request(_,c){
    if(c.operation==='navigate'){actions.push(c.url);url=landing || c.url}
    const page=url===base?{...home,controls}:{...home,url,title:'Browse',text:'New books on display'}
    if(c.operation==='snapshot' && c.localControls) assert.equal(c.localTarget,'Catalog')
    if(c.operation==='snapshot' && !c.localControls)return {tabId:page.tabId,url,title:page.title,text:page.text,accessibilityTree:'ordinary'}
    return page
  }}
  const quickBrowser=browserDecisions(options,manager)
  const tool=browserTool(broker,{...options,quickBrowser},()=>true)
  t.after(tool.close)
  return {actions,questions,async run(){
    const reply=await tool.call({operation:'snapshot',text:command.text,tabId:'library'})
    return JSON.parse(reply.contentItems[0].text)
  }}
}

test('same-call handoff includes fresh contents and ordinary refs even for opaque paths',async t=>{
  const f=fixture(t,[...noise,item('Catalog','e002')])
  const result=await f.run()
  assert.deepEqual(f.actions,[base+'e002'])
  assert.equal(result.quickDecision.status,'completed')
  assert.equal(result.quickDecision.inferenceMs,8)
  assert.equal(result.text,'New books on display')
  assert.equal(result.accessibilityTree,'ordinary')
  assert.equal(f.questions.length,2)
  assert.ok(f.questions.every(q=>q.labels.length===2 && !q.state.includes('作者')))
})

test('no relevant link returns ordinary snapshot without random navigation or model fan-out',async t=>{
  const f=fixture(t,noise)
  const result=await f.run()
  assert.equal(result.quickDecision.status,'needs_agent')
  assert.equal(result.accessibilityTree,'ordinary')
  assert.deepEqual(f.actions,[])
  assert.deepEqual(f.questions,[])
})

test('a redirect back to the start yields to the agent without a second navigation',async t=>{
  const f=fixture(t,[catalog],base)
  const result=await f.run()
  assert.equal(result.quickDecision.status,'needs_agent')
  assert.deepEqual(f.actions,[catalog.href])
})
