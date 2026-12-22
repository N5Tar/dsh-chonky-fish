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
    threads:[{id:'a',projectId:'p',contextUsage:{used:8100,size:10000},title:'对话',provider:'codex',draft:'',messages:[],status:'idle'}],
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
          m.input.action==='imports'?{scripts:[{name:'启动',command:'npm start',icon:'play'},{name:'打包',command:'npm run build',icon:'build'}]}:
          m.input.action==='patch'?{text:'+++ b/app.js\n+hello'}:
          {jobs:[],servers:[{pid:41,port:51337,host:'localhost',name:'node',source:'智能体',url:'http://localhost:51337'}]}
      } else continue
      window.receiveWork(result)
    }
  }
  async function settle() { for (let n=0;n<12;n++){answer();await tick()} }
  const click = async selector=>{check(find(selector),'missing '+selector);find(selector).click();await settle()}
  async function choose(name, text) {
    const button = find('.dt-dialog .cf-dropdown-trigger[aria-label="'+name+'"]')
    check(button?.offsetWidth, 'missing custom menu '+name)
    button.click()
    const menu = document.getElementById(button.getAttribute('aria-controls'))
    const option = [...menu.querySelectorAll('[role=option]')].find(opt=>opt.textContent===text)
    check(option, 'missing option '+text)
    option.click()
    await settle()
    check(button.textContent===text, 'lost selection '+name)
  }
  const byName = name=>[...document.querySelectorAll('.dt-card button')].find(b=>b.textContent.includes(name))
  await settle()
  const inline = find('#conversation').clientWidth>=987
  check(!button.hidden && !!find('.dt-card')===inline,'initial layout '+JSON.stringify(callsSeen))
  if (!inline) await click('#toggleDetails')
  check(find('.dt-card').offsetWidth===280,'card width')
  const context = find('.dt-context')
  check(context?.textContent.includes('81%') && context.dataset.tone==='warning' &&
    context.title.includes('8,100') && context.title.includes('10,000'), 'missing native context usage')
  check(byName('我的 Mac') && byName('在 Cursor 中打开') && byName('main') && byName('localhost:51337'),'missing detail rows '+find('.dt-card').textContent)
  check(find('.dt-counts').textContent==='+16,204−63','change counts')
  if (inline) check(find('.composer').getBoundingClientRect().right+31 <= find('.dt-card').getBoundingClientRect().left,'overlap')
  const terminal = ()=>byName('在终端中打开')
  const opened = ()=>window.detailCalls.filter(m=>m.action==='openEditor')
  check(terminal()?.title==='/tmp/repo' && !terminal().disabled,'project terminal unavailable')
  terminal().click()
  await settle()
  check(opened().at(-1)?.id==='com.apple.Terminal' && opened().at(-1).cwd==='/tmp/repo','project terminal')
  check(byName('在 Cursor 中打开') && !window.detailCalls.some(m=>m.key==='preferred'),'terminal replaced preferred editor')
  await click('[title="选择编辑器"]')
  await click('.dt-menu button:last-child')
  check(opened().length===2 && opened().at(-1).id==='com.apple.Terminal' &&
    window.detailCalls.some(m=>m.key==='preferred' && m.value==='com.apple.Terminal'),'editor selection')
  check(find('.dt-card').textContent.split('在终端中打开').length===2,'duplicate terminal action')
  await click('[title="选择编辑器"]')
  await click('.dt-menu button:first-child')
  byName('添加项目脚本').click()
  await settle()
  check(find('.dt-dialog:modal textarea'),'script editor')
  const icon = find('.dt-dialog .cf-dropdown-trigger[aria-label="脚本图标"]')
  check(icon?.offsetWidth && icon.textContent === '运行','script menu not enhanced')
  icon.click()
  const list = document.getElementById(icon.getAttribute('aria-controls'))
  const pos = list.getBoundingClientRect()
  check(list.closest('dialog:modal') && list.contains(document.elementFromPoint(pos.left+12,pos.top+14)), 'script popup clipped')
  list.querySelectorAll('[role=option]')[1].click()
  await settle()
  check(icon.textContent==='测试', 'script option lost')
  await click('.dt-dialog header button')
  await click('.dt-import')
  await choose('选择要导入的脚本','打包')
  check(find('.dt-dialog textarea').value==='npm run build' &&
    find('.dt-dialog .cf-dropdown-trigger[aria-label="脚本图标"]').textContent==='构建','stale imported script')
  await click('.dt-dialog header button')
  byName('提交并推送').click()
  await settle()
  check(find('.dt-warn') && find('.dt-dialog .dt-list input:checked'),'commit selection')
  await click('.dt-dialog header button')
  check(!callsSeen.some(m=>m.input?.action==='git'),'cancelled commit executed')
  byName('改动').click()
  await settle()
  check(find('.dt-patch .added')?.textContent==='+hello','changed file')
  check(find('.dt-dialog .cf-dropdown-trigger[aria-label="对比基准"]')?.offsetWidth, 'native compare picker')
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
  const toggleTerminal = [...document.querySelectorAll('.dt-menu [role=menuitemcheckbox]')].find(b=>b.textContent==='终端')
  toggleTerminal.click()
  await settle()
  check(!terminal() && byName('在 Cursor 中打开'),'terminal visibility changed the editor row')
  toggleTerminal.click()
  await settle()
  check(terminal(),'terminal visibility was not restored')
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
  await settle()
  await click('#toggleDetails')
  check(!find('.dt-card'),'close')
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'b',metaKey:true,shiftKey:true,bubbles:true}))
  await settle()
  check(find('.dt-card') && !byName('我的 Mac'),'shortcut and hidden rows')
  async function checkout(fields) {
    state.threads=[{...state.threads[0],...fields}]
    state.revision++
    window.receiveWork({type:'update',state:structuredClone(state)})
    await settle()
    if (!button.hidden && !find('.dt-card')) await click('#toggleDetails')
  }
  await checkout({workspaceId:'w',envMode:'worktree',worktreePath:null})
  const count=opened().length
  check(terminal()?.title==='/tmp/repo' && !terminal().disabled,'pending worktree blocked project terminal')
  terminal().click()
  await settle()
  check(opened().length===count+1 && opened().at(-1).cwd==='/tmp/repo','pending checkout did not use project root')
  const worktreePath="/tmp/fish-测试 John's worktree"
  await checkout({worktreePath,status:'running'})
  check(terminal()?.title===worktreePath && !terminal().disabled,'worktree terminal unavailable')
  terminal().click()
  await settle()
  check(opened().length===count+2 && opened().at(-1).cwd===worktreePath && opened().at(-1).id==='com.apple.Terminal',
    'terminal did not use the live worktree')
  await checkout({worktreeCleaned:true,status:'completed'})
  check(terminal()?.title==='/tmp/repo' && !byName('添加项目脚本') && !byName('提交并推送'),
    'removed checkout redirected other actions')
  terminal().click()
  await settle()
  check(opened().length===count+3 && opened().at(-1).cwd==='/tmp/repo','removed checkout opened a stale directory')
  await checkout({worktreeCleaned:false,worktreeUnavailable:true})
  check(terminal()?.title==='/tmp/repo' && !terminal().disabled,'missing checkout blocked the terminal')
  Object.assign(git,{remote:null,head:'abc',quick:'publish'})
  await checkout({worktreeUnavailable:false,envMode:'local'})
  check(terminal()?.title===worktreePath && byName('添加项目脚本'),'existing checkout did not restore the panel')
  byName('发布仓库').click()
  await settle()
  await choose('服务商','GitLab')
  await choose('协议','SSH')
  await click('.dt-dialog header button')
  check(!callsSeen.some(m=>['git','saveScript'].includes(m.input?.action)), 'changing dropdown submitted the form')
  await checkout({messages:[
    {id:'ag1',role:'agent',title:'旧任务 A',status:'completed'},
    {id:'ag2',role:'agent',title:'运行任务',status:'running'},
    {id:'ag3',role:'agent',title:'旧任务 B',status:'failed'},
  ]})
  const runningGroup = find('.dt-agent-group[data-group="running"]')
  const finishedGroup = find('.dt-agent-group[data-group="finished"]')
  check(runningGroup && runningGroup.querySelector('.dt-agent-toggle')?.getAttribute('aria-expanded')==='true' &&
    runningGroup.textContent.includes('运行中1') && runningGroup.textContent.includes('运行任务'), 'running agent group expanded by default')
  check(finishedGroup && finishedGroup.querySelector('.dt-agent-toggle')?.getAttribute('aria-expanded')==='false' &&
    finishedGroup.textContent.includes('已结束2') && !finishedGroup.textContent.includes('旧任务 A'), 'finished agent group collapsed by default')
  finishedGroup.querySelector('.dt-agent-toggle').click()
  await settle()
  const finishedLabels = [...finishedGroup.querySelectorAll('.dt-agent-list .dt-row button')].map(b=>b.textContent)
  check(finishedGroup.querySelector('.dt-agent-toggle').getAttribute('aria-expanded')==='true' &&
    finishedLabels[0]==='旧任务 B未完成' && finishedLabels[1]==='旧任务 A', 'finished group expands newest-first with status')
  return true
})()
