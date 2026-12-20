import { test } from 'node:test'
import assert from 'node:assert/strict'
import { proposals, parseRequest, readPage, linksFor, decisionGoal, canStart } from '../../../desktop/work/algorithms/jev-search.js'
import { browserDispatcher } from '../../../desktop/work/browser.js'
import { withWindowsTools, windowsWorkspace } from '../session.js'

const request = parseRequest('打开必应，搜索“river fork”，找到对应的 GitLab 项目。')
const frame = { url:'https://www.bing.com/search?q=river+fork', title:'搜索结果',
  controls:[{kind:'search',ref:'a-1',name:'搜索框',value:request.query}] }
const history = { submitted:new Set([request.query]),visited:new Set() }
const link = (href,name,citation) => ({kind:'link',name,href,citation})

test('first query is exact and granted values remain derived from the destination and query',()=>{
  assert.equal(request.domain,'gitlab.com')
  const p=proposals(request,{...frame,controls:[{kind:'search',ref:'b-1',value:'',name:'搜索'}]},
    {submitted:new Set(),visited:new Set()})
  assert.deepEqual(p.choices.map(a=>a.op),['type','defer'])
  assert.equal(p.choices[0].value,'river fork')
  assert.ok(proposals(request,frame,history).choices.some(a=>a.value?.includes('site:gitlab.com')))
})
test('only observed, authorized links enter the list',()=>{
  const choices=linksFor({...frame,controls:[
    link('https://gitlab.com.evil.invalid/org/riverfork','riverfork'),
    link('https://gitlab.com/settings/riverfork','riverfork'),
    link('https://gitlab.com/people/riverfork','people/riverfork'),
    link('https://www.bing.com/goto?url=opaque','abc/riverfork','https://gitlab.com › abc'),
    link('https://www.bing.com/goto?url=other','def/riverfork','https://gitlab.com.evil.invalid'),
  ]},request,new Set())
  assert.deepEqual(choices.map(x=>x.href).sort(),['https://gitlab.com/people/riverfork','https://www.bing.com/goto?url=opaque'])
})
test('stop on human verification, unauthorized destinations and category pages',()=>{
  assert.equal(readPage({...frame,text:'请完成人机验证'},request).halt,'needs_user')
  assert.equal(readPage({...frame,url:'https://fail.invalid/'},request).halt,'needs_user')
  const project={...frame,title:'riverfork',text:'Readme, commits'}
  assert.equal(readPage({...project,url:'https://gitlab.com/topics/riverfork'},request).verified,false)
  assert.equal(readPage({...project,url:'https://gitlab.com/something/riverfork'},request).verified,true)
})
test('no user command is reserved, including when the workbench has no browser grant',async()=>{
  const r=withWindowsTools({run:async({text})=>text},()=>false,null)
  for (const text of ['/jev test','ordinary',request.goal]) assert.equal(await r.run({text}),text)
})
test('only foreground settings can access the local manager with workspace permission',async()=>{
  const command={requestId:'tab-1',type:'quickDecision',action:'status'}
  const workspace={handle(){assert.fail('unexpected generic workspace action')}}
  const manager={handle:()=>({ok:true})}
  assert.equal(windowsWorkspace(workspace,()=>false,manager).handle(command).ok,false)
  assert.equal(windowsWorkspace(workspace,()=>true,manager).handle(command).ok,true)
})
test('scope must match the agent navigation and a public request',()=>{
  for(const text of ['解释“标题”','搜索密码','打开浏览器，上传文件','登录后搜索 foo','搜索 https://a.invalid/']) assert.equal(decisionGoal(text),undefined)
  assert.equal(canStart(request,{operation:'open',url:request.url}),true)
  assert.equal(canStart(request,{operation:'open',url:frame.url}),true)
  for (const url of ['https://www.bing.com/search?q=other','https://github.com/','https://login.bing.com/','https://www.bing.com/settings'])
    assert.equal(canStart(request,{operation:'open',url}),false)
  const req=decisionGoal('访问 https://example.org/ 然后点击“Reference”')
  assert.equal(req.linkOnly,true)
  const open={operation:'open',url:req.url,text:'Reference'}
  assert.equal(decisionGoal('帮我打开官网的 Reference',open).query,'Reference')
  assert.equal(decisionGoal('帮我打开官网的 Pricing',open),undefined)
  assert.equal(decisionGoal('帮我打开官网的 Reference',{...open,url:'http://localhost/'}),undefined)
  const next=linksFor({url:req.url,controls:[link('https://example.org/reference','Reference'),
    link('https://www.example.org/ref','Reference'),link('https://example.org/delete/','Reference')]},req,new Set())
  assert.deepEqual(next.map(n=>n.href),['https://example.org/reference'])
})
test('partial pages do not offer back and unrelated search results cannot finish',()=>{
  const incomplete={url:'https://gitlab.com/demo/riverfork',title:'RiverFork',text:'Loading',controls:[]}
  assert.equal(proposals(request,incomplete,history).halt,'needs_agent')
  const plain=decisionGoal('在必应搜索“river fork”')
  assert.equal(proposals(plain,{...frame,url:'https://www.bing.com/search?q=other'},history).halt,'needs_agent')
})
function flow({enabled=true,cli=false,challenge=false,manual=false,stop=false}={}) {
  const frames=[],events=[]
  let count=0,released=0,calls=0,href='',value='',reads=0,provider
  const controller=new AbortController()
  const manager={requested:enabled,async acquire() {
    calls++
    return {signal:controller.signal,release(){released++},worker:{async decide(state,question,choices){
      assert.ok(choices.length>1)
      count++
      if(stop && count===2) controller.abort()
      return {index:0,probabilities:[.99,.01],ms:10}
    }}}
  }}
  const broker={async request(scope,cmd){
    frames.push(cmd)
    assert.equal(scope.threadId,'thread')
    if (cmd.operation==='open' || cmd.operation==='navigate') href=cmd.url
    if (cmd.action==='type') value=cmd.text
    if (cmd.action==='press') href=frame.url
    const result={tabId:'abc',url:href}
    if (cmd.operation!=='snapshot') return result
    assert.equal(cmd.tabId,'abc')
    if(!cmd.localControls) return {...result,accessibilityTree:'standard'}
    if(manual) return {...result,control:{owner:'human'}}
    if(challenge) return {...result,title:'test',text:'请完成人机验证',controls:[]}
    if(href.startsWith('https://gitlab.com')) {
      reads++
      return {...result,title:'riverfork',text:reads<4?'Loading':'README, issues',controls:[],readyState:reads===1?'loading':'complete'}
    }
    const controls=[{kind:'search',ref:'z-1',value,name:'Search'}]
    if (href===frame.url) controls.push({...link('https://gitlab.com/demo/riverfork','demo / riverfork'),ref:'z-2'})
    return {...result,title:href===frame.url?'搜索结果':'Bing',controls}
  }}
  const runner=withWindowsTools({async run(turn){
    provider=turn
    const dispatch=cli?browserDispatcher(broker,turn,turn.signal,turn.quickBrowser):
      async input=>JSON.parse((await turn.browserTool.call(input)).contentItems[0].text)
    await dispatch({operation:'status'})
    const first=await dispatch({operation:'open',url:request.url})
    const next=await dispatch({operation:'snapshot'})
    assert.equal(next.accessibilityTree,'standard')
    return first
  }},()=>true,broker,manager)
  return async()=>{
    const r=await runner.run({text:request.goal,provider:cli?'other':'codex',canApprove:()=>true,
      threadId:'thread',turnId:'turn',signal:new AbortController().signal,onEvent:event=>events.push(event)})
    assert.equal(provider.text,request.goal)
    return {r,frames,events,released,calls,count,provider}
  }
}
test('disabled is the ordinary Agent and tool with no extra requests or local flags',async()=>{
  const {frames,calls,r,provider}=await flow({enabled:false})()
  assert.equal(calls,0)
  assert.equal(r.quickDecision,undefined)
  assert.doesNotMatch(provider.browserTool.instructions,/JEV/)
  assert.deepEqual(frames,[{operation:'status'},{operation:'open',url:request.url,tabId:'abc'},{operation:'snapshot',tabId:'abc'}])
})
for(const cli of [false,true]) test('a single ordinary open delegates navigation and returns the same tab, CLI='+cli,async()=>{
  const {frames,calls,released,r,events,count}=await flow({cli})()
  assert.equal(calls,1)
  assert.equal(released,1)
  assert.equal(count,5)
  assert.equal(r.quickDecision.status,'completed')
  assert.equal(r.tabId,'abc')
  assert.equal(r.url,'https://gitlab.com/demo/riverfork')
  assert.deepEqual(frames.filter(f=>f.action).map(f=>f.action),['type','press','hover'])
  assert.ok(frames.find(f=>f.operation==='open').dock)
  assert.ok(events.every(e=>e.type==='step'))
})
test('manual control, challenge and switching off prevent all subsequent actions',async()=>{
  for (const config of [{manual:true},{challenge:true},{stop:true}]) {
    const {frames,released,r}=await flow(config)()
    assert.equal(released,1)
    assert.equal(r.quickDecision.status,config.stop?'needs_agent':'needs_user')
    assert.ok(!frames.some(f=>f.operation==='act'))
  }
})
