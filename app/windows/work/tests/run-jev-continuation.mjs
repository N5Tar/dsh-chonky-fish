import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserDecisions } from '../jev/index.js'
import { browserTool } from '../browser-tool.js'
import { decisionGoal } from '../../../desktop/work/algorithms/jev-search.js'

const home='https://docs.example.org/'
const target='Overview'
const goal='访问 '+home+'，然后点击“Overview”。\n'+'请在核对资料后给出结论。\n'.repeat(100)
const state={threadId:'thread',turnId:'turn',canApprove:()=>true,text:goal}

test('multi-paragraph search targets are resolved independently from the relevant instruction',()=>{
  const text='打开谷歌，搜索“Silver Tree”，找到对应的 GitLab 项目。\n'+
    '在仓库里阅读文档，记录主要变更。\n'.repeat(60)+'回到谷歌，搜索 stone bridge，阅读结果。'
  const first=decisionGoal(text)
  assert.equal(first.query,'Silver Tree')
  assert.equal(first.domain,'gitlab.com')
  assert.equal(decisionGoal(text,{operation:'navigate',url:first.url,text:'stone bridge'}).query,'stone bridge')
  assert.equal(decisionGoal('搜索“例子”，找到对应的 example.tools 网站。').domain,'example.tools')
  assert.equal(decisionGoal('搜索“'+'n'.repeat(170)+'”').query.length,170)
  assert.equal(decisionGoal('登录后搜索我的密码'),undefined)
})

test('long navigation, later goals on the same tab and manual reads share one turn',async t=>{
  let pos=0, released=0, runs=0, current=home, snapshots=0
  const events=[], moves=[]
  const stop=new AbortController()
  const options={...state,signal:stop.signal,onEvent:e=>events.push(e)}
  const manager={requested:true,async acquire(){
    runs++
    return {signal:stop.signal, release(){released++},worker:{
      async decide(state,question,labels){
        // An action with a weak score is still the model's selection.
        assert.ok(labels.length>=2)
        return {index:0,probabilities:labels.map(()=>1/labels.length),ms:1}
      },
    }}
  }}
  const broker={async request(_,cmd){
    if(cmd.operation==='open') assert.equal(cmd.url,home)
    if(cmd.operation==='navigate'){
      pos++
      current=cmd.url
      moves.push(current)
    }
    const reply={url:current,tabId:'t'}
    if(cmd.operation!=='snapshot')return reply
    if(!cmd.localControls){snapshots++;return {...reply,accessibilityTree:'read only'}}
    const destination=pos===16?'overview':pos===17?'reference':'section-'+(pos+1)
    const links=Array.from({length:6},(_,i)=>({ref:'k-'+i,kind:'link',name:'Read part '+i,
      href:home+(i?'other-'+i:destination)}))
    return {...reply,title:pos===17?target:pos===18?'Reference':'Section '+pos,controls:links,readyState:'complete'}
  }}
  const tool=browserTool(broker,{...options,quickBrowser:browserDecisions(options,manager)},()=>true)
  t.after(tool.close)
  async function call(input){return JSON.parse((await tool.call(input)).contentItems[0].text)}
  const first=await call({operation:'open',url:home})
  assert.equal(first.quickDecision.status,'completed')
  assert.equal(first.quickDecision.steps,19)
  assert.equal(first.url,home+'overview')
  assert.equal((await call({operation:'snapshot',tabId:'t'})).accessibilityTree,'read only')
  assert.equal(snapshots,1)
  const second=await call({operation:'snapshot',tabId:'t',text:'Reference'})
  assert.equal(second.quickDecision.status,'completed')
  assert.equal(second.tabId,'t')
  assert.equal(second.url,home+'reference')
  assert.equal(runs,2)
  assert.equal(released,2)
  assert.equal(moves.length,18)
  assert.equal(new Set(events.map(e=>e.id)).size,events.length)
  manager.requested=false
  await call({operation:'open',url:home})
  assert.equal(runs,2)
})
