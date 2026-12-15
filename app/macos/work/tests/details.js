(async()=>{
  const check = (v,msg)=>{ if (!v) throw new Error(msg) }
  // Hidden WebKit views throttle timers. Drain tasks through the same queue as React.
  const channel = new MessageChannel()
  const tick = ()=>new Promise(resolve=>{channel.port1.onmessage=resolve;channel.port2.postMessage(null)})
  const find = selector=>document.querySelector(selector)
  const button = find('#toggleDetails')
  const git = {repo:true,quick:'commitPush',dirty:1,entries:[{path:'app.js',status:' M'}],files:[{path:'app.js',added:16204,deleted:63}],
    branch:'main',primary:true,main:'main',remote:'origin',version:'v1',compare:'origin/main',refs:['origin/main'],count:1,added:16204,deleted:63}
  const state = {revision:1,details:true,deviceName:'我的 Mac',projects:[{id:'p',name:'项目',path:'/tmp/repo'}],
    threads:[{id:'a',projectId:'p',title:'对话',provider:'codex',draft:'',messages:[],status:'idle'}],
    providers:{codex:{available:true},agy:{available:true}},followUpMode:'steer',supportsWorktrees:true}
  const callsSeen = []
  function answer() {
    for (const m of calls.splice(0)) {
      callsSeen.push(m)
      const result = {requestId:m.requestId,ok:true}
      if (m.type==='snapshot') result.state=state
      else if (m.type==='loadRefs') result.git={currentBranch:'main',isRepo:true,refs:[{name:'main'}],worktrees:[]}
      else if (m.type==='threadDetails') {
        check(m.threadId==='a' && m.projectId==='p','wrong thread')
        result.data=m.input.action==='shortcuts'?{scripts:[]}:m.input.action==='info'?{git,cwd:'/tmp/repo',scripts:[]}:
          m.input.action==='patch'?{text:'+++ b/app.js\n+hello'}:
          {jobs:[],servers:[{pid:41,port:51337,host:'localhost',name:'node',source:'智能体',url:'http://localhost:51337'}]}
      } else continue
      window.receiveWork(result)
    }
  }
  async function settle() { for (let n=0;n<12;n++){answer();await tick()} }
  const click = async selector=>{check(find(selector),'missing '+selector);find(selector).click();await settle()}
  const byName = name=>[...document.querySelectorAll('.dt-card button')].find(b=>b.textContent.includes(name))
  await settle()
  const inline = find('#conversation').clientWidth>=987
  check(!button.hidden && !!find('.dt-card')===inline,'initial layout '+JSON.stringify(callsSeen))
  if (!inline) await click('#toggleDetails')
  check(find('.dt-card').offsetWidth===280,'card width')
  check(byName('我的 Mac') && byName('在 Cursor 中打开') && byName('main') && byName('localhost:51337'),'missing detail rows '+find('.dt-card').textContent)
  check(find('.dt-counts').textContent==='+16,204−63','change counts')
  if (inline) check(find('.composer').getBoundingClientRect().right+31 <= find('.dt-card').getBoundingClientRect().left,'overlap')
  await click('[title="选择编辑器"]')
  await click('.dt-menu button:last-child')
  check(window.detailCalls.some(m=>m.action==='openEditor' && m.id==='terminal' && m.cwd==='/tmp/repo'),'editor')
  byName('添加项目脚本').click()
  await settle()
  check(find('.dt-dialog:modal textarea'),'script editor')
  await click('.dt-dialog header button')
  byName('提交并推送').click()
  await settle()
  check(find('.dt-warn') && find('.dt-dialog .dt-list input:checked'),'commit selection')
  await click('.dt-dialog header button')
  check(!callsSeen.some(m=>m.input?.action==='git'),'cancelled commit executed')
  byName('改动').click()
  await settle()
  check(find('.dt-patch .added')?.textContent==='+hello','changed file')
  await click('.dt-dialog header button')
  byName('main').click()
  await settle()
  check(!find('#branchMenu').hidden,'branch picker')
  find('#branchSearch').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
  await settle()
  find('.dt-card').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))
  await settle()
  await click('.dt-menu button')
  check(!byName('我的 Mac'),'customize')
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
  await settle()
  await click('#toggleDetails')
  check(!find('.dt-card'),'close')
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'b',metaKey:true,shiftKey:true,bubbles:true}))
  await settle()
  check(find('.dt-card') && !byName('我的 Mac'),'shortcut and hidden rows')
  return true
})()
