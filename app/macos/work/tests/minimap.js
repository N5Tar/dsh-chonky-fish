(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const get = id => document.getElementById(id)
  const feed = get('feed'), root = get('timelineMinimap'), rail = root.querySelector('.minimap-rail')
  const track = root.querySelector('.minimap-track'), preview = root.querySelector('.minimap-preview')
  const strips = () => [...track.children]
  const key = key => track.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  const thread = { id: 'a', projectId: 'p', title: '对话索引', status: 'completed', provider: 'codex', draft: '', messages: [] }
  const state = { revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp/project' }], threads: [thread],
    providers: { codex: { available: true }, agy: { available: true } } }
  const push = change => {
    Object.assign(thread, change)
    state.revision++
    window.receiveWork({ type: 'update', state: structuredClone(state) })
  }
  const turn = i => [
    { role: 'user', id: 'q' + i, turnId: 't' + i, text: '问题 **' + i + '**' },
    { role: 'assistant', id: 's' + i, turnId: 't' + i, text: '首先检查…', status: 'start', phase: 'commentary' },
    { role: 'assistant', id: 'r' + i, turnId: 't' + i, text: '答案 [' + i + '](https://example.org/)\n\n' + '内容 '.repeat(120), status: 'start' },
  ]
  thread.messages.push(...turn(0))
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: structuredClone(state) })
  check(root.hidden, 'one prompt should not display the minimap')
  for (let i = 1; i < 8; i++) thread.messages.push(...turn(i))
  push()
  await wait(120)
  const box = track.getBoundingClientRect()
  const gap = get('messages').getBoundingClientRect().left - feed.getBoundingClientRect().left
  check(!root.hidden && strips().length === 8 && box.height === 56 && box.width > 0, 'wrong rail size ' + JSON.stringify(box))
  check(root.dataset.persistentGutter === String(gap >= 48) && box.right <= feed.getBoundingClientRect().left + gap + 1, 'gutter or width')
  check(strips().at(-1).dataset.inView === 'true' && strips()[0].dataset.inView === 'false', 'bottom highlights')
  const mouse = (type, y) => track.dispatchEvent(new MouseEvent(type, { bubbles: true, clientY: box.top + y }))
  mouse('mousemove', 16)
  check(!preview.hidden && preview.firstElementChild.textContent === '问题 2' &&
    preview.lastElementChild.textContent.startsWith('答案 2 ') && !preview.textContent.includes('example.org'), 'hover ' + preview.textContent.slice(0, 28))
  check(strips()[2].dataset.distance === '0' && strips()[3].dataset.distance === '1', 'hover distance')
  mouse('click', 16)
  await wait(550)
  const offset = i => document.querySelectorAll('#messages .user')[i].getBoundingClientRect().top - feed.getBoundingClientRect().top
  check(Math.abs(offset(2) - 24) < 2 && strips()[2].dataset.inView === 'true', 'jump ' + offset(2))
  mouse('mouseleave', 16)
  check(preview.hidden, 'hover persisted')
  track.focus()
  key('Home')
  key('ArrowDown')
  check(preview.firstElementChild.textContent === '问题 1', 'keyboard navigation')
  key('Enter')
  await wait(550)
  check(Math.abs(offset(1) - 24) < 2, 'keyboard jump')
  const top = feed.scrollTop
  const wheel = new WheelEvent('wheel', { deltaY: 56, bubbles: true, cancelable: true })
  track.dispatchEvent(wheel)
  await wait(250)
  check(wheel.defaultPrevented && feed.scrollTop > top, 'wheel did not reach timeline')
  rail.querySelector('.minimap-prev').click()
  await wait(500)
  check(feed.scrollTop <= top + 1, 'previous turn ' + feed.scrollTop + ' expected <= ' + top)
  const command = { id: 'cmd', turnId: 't7', role: 'step', kind: 'command', title: '执行命令',
    summary: '/bin/zsh -lc pwd', status: 'running', text: '' }
  thread.messages.pop()
  thread.messages.push(command)
  push({ turnId: 't7', status: 'running', startedAt: new Date(Date.now() - 18600).toISOString() })
  const timer = document.querySelector('.work-timer'), progress = document.querySelector('.work-progress')
  check(timer.textContent === '已工作 18 秒' && timer.previousSibling.classList.contains('user') &&
    timer.nextSibling.textContent.includes('首先检查'), 'timer not at response boundary')
  check(progress.querySelector('.work-action')?.textContent === '正在运行' &&
    progress.querySelector('.work-subject')?.textContent === 'pwd', 'live program label')
  await wait(650)
  check(timer.textContent === '已工作 19 秒', 'timer did not tick without a snapshot')
  command.status = 'completed'
  push()
  check(progress.isConnected && progress.textContent.includes('pwd') && !get('messages').textContent.includes('正在处理'), 'lost last tool')
  thread.messages.push(turn(7)[2])
  push({ status: 'completed', completedTurns: { t7: { startedAt: thread.startedAt, completedAt: new Date().toISOString() } } })
  check(!timer.isConnected && document.querySelector('.turn-fold-toggle') && strips().length === 8, 'timer survived completion')
  push({ messages: turn(0) })
  check(root.hidden && preview.hidden, 'stale minimap')
  push({ messages: turn(4), historyTruncated: true })
  const index = window.calls.find(call => call.type === 'historyIndex')
  check(index?.before === 'q4', 'missing historical index request')
  window.receiveWork({ requestId: index.requestId, ok: true, items: [{ id: 'q3', user: '问题 3', assistant: '答案 3' }] })
  await wait(40)
  check(!root.hidden && strips().length === 2 && !window.calls.some(call => call.type === 'history'),
    'history should only load on demand')
  key('Home')
  key('Enter')
  const request = window.calls.find(call => call.type === 'history')
  check(request?.before === 'q4', 'requested wrong history cursor')
  window.receiveWork({ requestId: request.requestId, ok: true, messages: turn(3) })
  await wait(120)
  check(document.querySelector('#messages .user').textContent.includes('问题 3') &&
    !root.hasAttribute('aria-busy') && strips().length === 2, 'history jump did not finish')
  return true
})()
