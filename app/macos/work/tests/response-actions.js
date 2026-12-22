(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const get = id => document.getElementById(id)
  const editor = get('draft')
  const actions = () => [...get('messages').querySelectorAll('.response-actions')]
  const click = (index, label) => actions()[index].querySelector('[aria-label="' + label + '"]').click()
  const reply = '回复这条回答', fork = '从这条回复分叉'
  const completed = { startedAt: '2026-12-10T12:00:00Z', completedAt: '2026-12-10T12:00:12Z' }
  const thread = { id: 'a', projectId: 'p', title: '测试', provider: 'codex', status: 'completed', draft: '',
    turnId: 't2', completedTurns: { t: completed, t2: completed }, messages: [
      { id: 'q', turnId: 't', role: 'user', text: '问题' },
      { id: 'progress', turnId: 't', role: 'assistant', phase: 'commentary', text: '正在准备' },
      { id: 'child', turnId: 't', role: 'agent', title: '测试员', status: 'completed' },
      { id: 'answer', turnId: 't', role: 'assistant', text: '**检查** `main`\n\n' + '这是一条很长的回答。'.repeat(42) + '末尾' },
      { id: 'q2', turnId: 't2', role: 'user', text: '后来' },
      { id: 'answer2', turnId: 't2', role: 'assistant', text: '第二条' },
    ] }
  const state = { revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp/project' }], threads: [thread],
    providers: { codex: { available: true } }, followUpMode: 'steer' }
  function ack(type, fields = {}) {
    const request = window.calls.shift()
    check(request?.type === type, 'expected ' + type + ', got ' + JSON.stringify(request))
    if (type === 'saveDraft') thread.draft = request.draft
    state.revision++
    window.receiveWork({ requestId: request.requestId, ok: true, state: structuredClone(state), ...fields })
    return request
  }
  ack('snapshot')
  check(actions().length === 2, 'one toolbar per completed turn')
  check(actions().every(row => getComputedStyle(row).opacity === '1'), 'all completed answers show actions without hover or selection')
  check(actions()[0].lastChild.dataset.time &&
    [...actions()[0].querySelectorAll('button')].map(button => button.dataset.linkTooltip).join('/') === '复制回复/' + fork + '/' + reply,
    'response toolbar order, tooltips and time')
  editor.value = '保留草稿'
  editor.dispatchEvent(new Event('input', { bubbles: true }))
  click(0, reply)
  check(!get('replyBanner').hidden && get('replyBanner').textContent.includes('测试员') &&
    get('replySource').textContent.startsWith('检查 main 这') && get('replySource').textContent.endsWith('…') &&
    document.activeElement === editor, 'reply preview, agent title and focus')
  get('replySource').click()
  check(CSS.highlights?.has('fish-response') || document.querySelector('.revealed-response'), 'jump to original')
  click(1, reply)
  check(get('replySource').textContent === '第二条', 'replace quote')
  get('cancelReply').click()
  check(get('replyBanner').hidden && editor.value === '保留草稿', 'cancel keeps typed text')
  editor.value = ''
  editor.dispatchEvent(new Event('input', { bubbles: true }))
  click(0, reply)
  check(!get('send').disabled, 'reply only')
  get('send').click()
  const saved = ack('saveDraft').draft
  const source = JSON.parse(saved.split('\x1efish-files:')[1]).replyTo
  check(source.messageId === 'answer' && source.text.length > 290 && source.text.length <= 300 && !source.text.includes('末尾'), 'saved opening ' + source.messageId + ' ' + source.text.length)
  thread.draft = ''
  thread.status = 'running'
  thread.turnId = 't3'
  thread.messages.push({ id: 'q3', turnId: 't3', role: 'user', text: saved },
    { id: 'progress3', turnId: 't3', role: 'assistant', text: '进行中' })
  check(ack('startTurn').draft === saved, 'same reference delivered')
  const card = get('messages').querySelector('.response-card')
  check(card && card.querySelector('strong').textContent === '测试员' && card.querySelector('span').textContent === source.text &&
    get('replyBanner').hidden && actions().length === 2, 'sent citation and running toolbar')
  card.click()
  check(CSS.highlights?.has('fish-response') || document.querySelector('.revealed-response'), 'reveal sent quote')
  click(0, fork)
  check(actions()[0].querySelector('[aria-label="' + fork + '"]').disabled, 'pending fork blocked')
  state.threads.unshift({ ...thread, id: 'b', title: '测试 fork', messages: thread.messages.slice(0, 4), status: 'idle',
    turnId: 't', forkedFrom: { threadId: 'a', turnId: 't' } })
  const request = ack('forkThread', { threadId: 'b', projectId: 'p' })
  check(request.threadId === 'a' && request.messageId === 'answer', 'correct fork point')
  check(get('title').textContent === '测试 fork' && !get('messages').textContent.includes('第二条') &&
    !CSS.highlights?.has('fish-response') && !window.calls.length, 'enter independent fork without sending')
  const child = state.threads[0]
  const marker = get('messages').querySelector('[aria-label="打开原对话"]')
  check(marker?.textContent === '从对话分叉' && marker.dataset.linkTooltip === '打开原对话' &&
    marker.parentElement === get('messages').lastElementChild && marker.querySelector('svg'), 'fork boundary')
  const select = title => {
    if (window.innerWidth <= 720) get('menu').click()
    Array.from(document.querySelectorAll('.thread')).find(row => row.textContent.includes(title)).click()
  }
  click(0, reply)
  thread.title = '原会话'
  state.revision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  marker.click()
  check(get('title').textContent === thread.title && !get('messages').querySelector('.timeline-divider'), 'open original in place')
  check(get('replyBanner').hidden && window.calls[0]?.threadId === child.id, 'quote stays in the fork')
  child.draft = window.calls[0].draft
  const pending = window.calls.shift()
  state.revision++
  window.receiveWork({ requestId: pending.requestId, ok: true, state: structuredClone(state) })
  select(child.title)
  check(!get('replyBanner').hidden && get('replySource').textContent.startsWith('检查 main'), 'restore quote')
  const paged = { ...thread, id: 'paged', title: '长会话', messages: thread.messages.slice(6), historyTruncated: true }
  state.threads = [paged]
  state.revision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  const index = window.calls.shift()
  check(index?.type === 'historyIndex' && index.before === 'q3', 'history index')
  window.receiveWork({ requestId: index.requestId, ok: true, items: [] })
  get('messages').querySelector('.response-card').click()
  const history = window.calls.shift()
  check(history?.type === 'history' && history.threadId === paged.id && history.before === 'q3', 'load cited page')
  window.receiveWork({ requestId: history.requestId, ok: true, messages: thread.messages.slice(0, 6), completedTurns: thread.completedTurns })
  await new Promise(resolve => setTimeout(resolve, 40))
  check(actions().length === 2 && (CSS.highlights?.has('fish-response') || document.querySelector('.revealed-response')),
    'reveal across history pages')
  const userActions = () => [...get('messages').querySelectorAll('.user-actions')]
  check(userActions().length === 3 && userActions().every(row => getComputedStyle(row).opacity === '1'),
    'user message action bars visible without hover')
  check([...userActions()[0].querySelectorAll('button')].map(button => button.getAttribute('aria-label')).join('/') === '复制消息/纠错',
    'user toolbar order and labels')
  const copied = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { copied.push(value) } } })
  userActions()[2].querySelector('[aria-label="复制消息"]').click()
  await new Promise(resolve => setTimeout(resolve, 20))
  check(copied.length === 1 && copied[0].startsWith('回复 · ') && !copied[0].includes('\x1e'), 'copy user message decodes draft')
  const correctButton = userActions()[1].querySelector('[aria-label="纠错"]')
  correctButton.click()
  check(correctButton.disabled, 'pending correction disabled')
  state.threads.unshift({ ...thread, id: 'c', title: '长会话 fork', messages: thread.messages.slice(0, 4), status: 'completed',
    turnId: 't', draft: '后来', forkedFrom: { threadId: paged.id, turnId: 't' } })
  const corrected = ack('correctMessage', { threadId: 'c', projectId: 'p' })
  check(corrected.threadId === paged.id && corrected.messageId === 'q2', 'correct message request')
  check(get('title').textContent === '长会话 fork' && editor.value === '后来' && document.activeElement === editor,
    'open corrected fork with prefilled draft and focus')
  return true
})()
