(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const get = selector => document.querySelector('#messages ' + selector)
  const requests = []
  Object.defineProperty(window.webkit.messageHandlers, 'workCodexAppIcon', { configurable: true, value: {
    async postMessage(request) {
      requests.push(request)
      return { name: '访达', icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+kdYZigAAAABJRU5ErkJggg==' }
    },
  } })
  const step = { id:'s', role:'step', kind:'computer', provider:'codex', title:'Computer Use', summary:'整理文件',
    turnId:'t', status:'running', text:'' }
  const thread = { id:'a', title:'访达操作', projectId:'p', provider:'codex', status:'running', turnId:'t', draft:'',
    startedAt:new Date().toISOString(), messages:[{ id:'u', role:'user', turnId:'t', text:'请整理文件' }, step] }
  const state = { revision:1, projects:[{ id:'p', name:'项目', path:'/tmp/test' }], threads:[thread],
    providers:{ codex:{ available:true, models:[{id:'test'}] } } }
  const update = async () => {
    state.revision++
    window.receiveWork({ type:'update', state:structuredClone(state) })
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  window.receiveWork({ requestId:window.calls.shift().requestId, ok:true, state:structuredClone(state) })
  check(get('.work-progress svg.computer') && get('.work-progress').textContent.includes('整理文件') && !requests.length,
    'live computer action uses fallback until the application is known')
  Object.assign(step, { status:'completed', appId:'com.apple.finder' })
  await update()
  check(get('.work-progress img.computer') && get('.work-progress .work-action').textContent === '访达',
    'terminal metadata promotes live action')
  get('.work-toggle').click()
  check(get('.step img.computer') && requests.length === 1 && requests[0].appId === step.appId, 'coalesced native icon lookup')
  check(!get('.step summary') && get('.step').textContent.includes('整理文件'),
    'the action stays visible without an empty output disclosure')
  thread.status = 'completed'
  await update()
  check(get('.step img.computer') && requests.length === 1, 'completed row retains icon and action')
  thread.messages.push({ ...step, id:'s2', summary:'检查目录' })
  await update()
  check(get('.work-progress img.computer') && get('.work-progress').textContent.includes('操作电脑 2 次') &&
    requests.length === 1, 'group summary retains source icon and count')
  return true
})()
