import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserTool } from '../browser-tool.js'
import { browserDecisions } from '../jev/index.js'
import { decisionGoal } from '../../../desktop/work/algorithms/jev-search.js'
import { browserPool } from '../../../desktop/work/browser-scheduler.js'

test('search, ordered filtered records and a second web search use one local lease', async t=>{
  const text='在必应搜索“Forest atlas”，打开 forest.example.org 的页面。\n进入 Books，筛选 fiction 并按销量阅读前两本。\n搜索“forest atlas reviews”，阅读两份不同来源的评论。'
  const home=decisionGoal(text).url
  const origin='https://forest.example.org/'
  const catalogue=origin+'books'
  const filter='category:fiction sort:sales'
  const search='forest atlas reviews'
  const signal=new AbortController().signal
  const options={text,signal,threadId:'a',turnId:'b',canApprove:()=>true}
  const entries=[],votes=[]
  let url,value='',leases=0,release=0
  const manager={requested:true,async acquire(){
    leases++
    return {worker:{async decide(state,q,labels){
      votes.push(labels)
      return {index:0,ms:1}
    }},signal,release(){release++}}
  }}
  const link=(href,name,i)=>({href,name,ordinal:i,kind:'link',ref:'a-'+i,featured:true})
  const broker={pool:browserPool(()=>1),async request(_,cmd){
    if(cmd.operation==='open'||cmd.operation==='navigate'){url=cmd.url;value=''}
    if(cmd.action==='type'){value=cmd.text;entries.push(value)}
    if(cmd.action==='press')url=url===home?home+'search?q='+encodeURIComponent(value):catalogue+'?term='+encodeURIComponent(value)
    const page={tabId:'a',url,title:'Forest atlas',text:'Information on forests',readyState:'complete',controls:[]}
    if(url.startsWith(home)||url.startsWith(catalogue)){
      page.controls.push({kind:'search',value,ref:'q-0',name:'Search'})
      if(url===home || url===catalogue)return page
      if(url.startsWith(home)){
        page.title=value+' - Search results'
        page.controls.push(...(value===search?
          [link('https://news.example.org/a','Forest atlas reviews',1),
           link('https://news.example.org/b','Forest atlas reviews',2),
           link('https://books.example.org/c','Forest atlas reviews',3)]:
          [link(origin,'Forest Atlas',1)]))
      }else page.controls.push(link(origin+'item/2','Novel Two',2),link(origin+'item/1','Novel One',1))
    }
    if(url===origin)page.controls.push(link(catalogue,'Books',1))
    return page
  }}
  const tool=browserTool(broker,{...options,quickBrowser:browserDecisions(options,manager)},()=>true)
  t.after(tool.close)
  const response=await tool.call({operation:'open',url:home,research:[
    {focus:'fiction',path:['Books'],filter,count:2},
    {focus:'Media reviews',search,count:2,distinctSources:true},
  ]})
  const {evidence,quickDecision}=JSON.parse(response.contentItems[0].text)
  assert.deepEqual(entries,['Forest atlas',filter,search])
  assert.equal(quickDecision.status,'completed')
  assert.equal(leases,1)
  assert.equal(release,1)
  assert.ok(votes.some(labels=>labels.length>2))
  assert.deepEqual(evidence.map(e=>e.pages.map(p=>p.url)),[
    [origin+'item/1',origin+'item/2'],['https://news.example.org/a','https://books.example.org/c'],
  ])
  // A missing fact can be researched on the active tab even if its last
  // document was a publisher. Do not replay the original search or filter.
  const follow=await tool.call({operation:'snapshot',tabId:'a',research:[
    {focus:'Additional reviews',search,count:1,distinctSources:true},
  ]})
  const extra=JSON.parse(follow.contentItems[0].text)
  assert.equal(extra.quickDecision.status,'completed')
  assert.equal(extra.evidence[0].pages[0].url,'https://news.example.org/a')
  assert.deepEqual(entries,['Forest atlas',filter,search,search])
  assert.equal(leases,2)
  assert.equal(release,2)
})
