(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const get = id => document.getElementById(id)
  const messages = get('messages')
  const markers = () => messages.querySelectorAll('button[aria-label="打开原对话"]')
  const original = { id:'c', title:'原始对话', projectId:'p', provider:'agy', status:'completed', turnId:'first', draft:'',
    messages:[{ id:'q1', role:'user', turnId:'first', text:'原始问题' },
      { id:'r1', role:'assistant', turnId:'first', text:'原始回答' }] }
  const model = { provider:'agy', model:'carbon-high' }
  const middle = { ...original, id:'b', title:'第一次分叉', forkedFrom:{ threadId:'c', turnId:'first' }, turnId:'second',
    messages:[...original.messages,
      { id:'q2', role:'user', turnId:'second', text:'继续', forkHandoff:{ from:model, to:model } },
      { id:'r2', role:'assistant', turnId:'second', text:'继续回答' }] }
  const child = { ...middle, id:'a', title:'第二次分叉', forkedFrom:{ threadId:'b', turnId:'second' },
    messages: middle.messages.slice(2), historyTruncated:true }
  const state = { revision:1, projects:[{ id:'p', name:'项目', path:'/tmp/test' }], threads:[child, middle, original],
    providers:{ agy:{ available:true, models:[{id:model.model, familyName:'4 Carbon', familyId:'carbon', effort:'high'}] } } }
  const update = () => { state.revision++; window.receiveWork({ type:'update', state:structuredClone(state) }) }
  window.receiveWork({ requestId:window.calls.shift().requestId, ok:true, state:structuredClone(state) })
  check(markers().length === 1 && markers()[0].parentNode === messages.lastElementChild, 'no early marker for unloaded rows')
  const index = window.calls.shift()
  check(index?.type === 'historyIndex', 'history index')
  window.receiveWork({ requestId:index.requestId, ok:true, items:[] })
  get('earlier').click()
  const page = window.calls.shift()
  check(page?.type === 'history' && page.before === 'q2', 'use real message cursor')
  window.receiveWork({ requestId:page.requestId, ok:true, messages:original.messages, historyTruncated:false })
  const [first, second] = markers()
  check(markers().length === 2 && first.parentNode.previousElementSibling.textContent.includes('原始回答') &&
    second.parentNode.previousElementSibling.textContent.includes('继续回答'), 'nested boundaries')
  const handoff = first.parentNode.nextElementSibling
  check(handoff.textContent.includes('上下文交接') && handoff.nextElementSibling.textContent.includes('继续') &&
    handoff.querySelectorAll('img').length === 2 && handoff.textContent.endsWith('4 Carbon4 Carbon'), 'same-model handoff')
  const box = first.getBoundingClientRect(), lane = messages.getBoundingClientRect()
  check(Math.abs(box.left + box.width / 2 - lane.left - lane.width / 2) < 1 && box.height >= 24 &&
    handoff.scrollWidth <= lane.width + 1, 'centered divider within the message column')
  update()
  check(markers().length === 2 && markers()[0] === first, 'stable markers on refresh')
  second.click()
  check(get('title').textContent === '第一次分叉' && markers().length === 1, 'opens immediate parent')
  state.threads = [child, middle]
  update()
  markers()[0].click()
  check(get('title').textContent === '第一次分叉' && get('error').textContent.includes('原对话已不可用') &&
    !window.calls.some(c => c.type === 'startTurn'), 'deleted source stays in fork')
  return true
})()
