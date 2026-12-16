(async () => {
  const get = id => document.getElementById(id)
  const check = (condition, message) => { if (!condition) throw new Error(message) }
  const select = id => document.querySelector('.thread[data-thread-id="' + id + '"]').click()
  const a = { id:'a', turnId:'one', title:'等待构建', provider:'codex', projectId:'p', status:'background',
    draft:'', messages:[{ id:'q', role:'user', turnId:'one', text:'构建' },
      { id:'c', role:'step', turnId:'one', kind:'command', title:'执行命令', summary:'make check', text:'test output', status:'running' }],
    background:[{ kind:'command', id:'c', label:'make check', startedAt:Date.now()-20000, awaited:true }], backgroundWaiting:true }
  const b = { id:'b', turnId:'two', title:'其他会话', provider:'codex', status:'completed', projectId:'p', messages:[], draft:'' }
  const state = { revision:1, threads:[a,b], projects:[{ id:'p', name:'项目', path:'/tmp/test' }],
    providers:{ codex:{ available:true }, agy:{ available:true } } }
  const update = () => { state.revision++; window.receiveWork({ type:'update', state:structuredClone(state) }) }
  window.receiveWork({ requestId:window.calls.shift().requestId, ok:true, state:structuredClone(state) })
  const line = get('threadNow'), dialog = get('backgroundDialog')
  check(!line.hidden && line.textContent.includes('等待 · make check'), 'waiting line')
  check(get('backgroundElapsed').textContent.includes('秒'), 'elapsed')
  check(get('status').textContent === '等待中' && get('approvals').children.length === 0, 'separate from approvals')
  check(Math.abs(line.getBoundingClientRect().width-get('composer').getBoundingClientRect().width) < 1, 'lane')
  const feed = get('feed')
  feed.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  feed.focus()
  check(getComputedStyle(feed).outlineStyle === 'none', 'pointer focus frames entire feed')
  get('backgroundDetails').click()
  check(dialog.open && dialog.textContent.includes('test output'), 'details')
  a.messages.at(-1).text = 'next output <html>'
  update()
  check(dialog.open && dialog.textContent.includes('next output <html>'), 'live text')
  dialog.querySelector('header button').click()
  check(!dialog.open && document.activeElement !== feed, 'details returned focus to feed')
  get('backgroundDetails').click()
  const outside = {clientX: 2, clientY: 2, bubbles: true}
  dialog.querySelector('pre').dispatchEvent(new PointerEvent('pointerdown', outside))
  dialog.dispatchEvent(new MouseEvent('click', outside))
  check(dialog.open, 'drag to backdrop closed details')
  dialog.dispatchEvent(new PointerEvent('pointerdown', outside))
  dialog.dispatchEvent(new MouseEvent('click', outside))
  check(!dialog.open, 'click outside details')
  select('b')
  check(line.hidden, 'other conversation')
  select('a')
  check(!line.hidden, 'return to background task')
  a.status='running'
  a.startedAt=new Date().toISOString()
  a.backgroundHolding=true
  update()
  check(get('status').textContent === '等待中' && !get('stopBackground').disabled &&
    get('projects').textContent.includes('等待中'), 'native wait status and stop')
  delete a.backgroundHolding
  a.background.push({ kind:'subagent', id:'s', label:'审查', progress:'查看修改', updatedAt:Date.now() })
  a.messages.push({ id:'s', role:'agent', title:'审查', status:'running', turnId:'one', provider:'codex', agentRevision:1 })
  update()
  check(line.textContent.includes('1 个子智能体') && line.textContent.includes('1 条命令') &&
    line.textContent.includes('查看修改') && get('backgroundElapsed').hidden && get('stopBackground').disabled, 'group')
  get('backgroundDetails').click()
  dialog.querySelector('section button').click()
  check(!dialog.open && !get('agentPane').hidden, 'open agent pane')
  get('closeAgent').click()
  a.status='background'
  delete a.startedAt
  update()
  get('stopBackground').click()
  const request = window.calls.find(c => c.type === 'stopBackground')
  check(request?.turnId === 'one' && request.threadId === 'a', 'bound stop')
  delete a.background
  delete a.backgroundWaiting
  a.status='cancelled'
  state.revision++
  window.receiveWork({ requestId:request.requestId, ok:true, state:structuredClone(state) })
  check(line.hidden && !dialog.open, 'removed on stop')
  return true
})()
