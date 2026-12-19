(async () => {
  const check = (result, message) => { if (!result) throw new Error(message) }
  const get = id => document.getElementById(id)
  const row = id => document.querySelector('.thread[data-thread-id="' + id + '"]')
  const field = () => document.querySelector('.thread-rename')
  const key = (node, key, extra) => node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
  const a = { id: 'a', projectId: 'p', title: '最初标题', turnId: 't', provider: 'codex', draft: '当前草稿', status: 'completed',
    messages: [{ role: 'user', id: 'q', text: '问题' }] }
  const b = { ...a, id: 'b', title: '运行中标题', draft: '', status: 'running' }
  const state = { revision: 0, projects: [{ id: 'p', name: '项目', path: '/tmp' }], threads: [a, b],
    providers: { codex: { available: true } } }
  function ack(type, thread, title) {
    const req = window.calls.shift()
    check(req?.type === type, 'wrong request ' + JSON.stringify(req))
    if (thread) {
      check(req.title === title && req.threadId === thread.id, 'wrong title or target')
      thread.title = title
    }
    state.revision++
    window.receiveWork({ requestId: req.requestId, ok: true, state: structuredClone(state) })
  }
  ack('snapshot')
  if (innerWidth <= 720) get('menu').click()
  row('a').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  const editor = field()
  check(editor && document.activeElement === editor && editor.selectionStart === 0 &&
    editor.selectionEnd === a.title.length && editor.offsetWidth > 90, 'double click edits the whole title')
  editor.value = '  修改名称  '
  key(editor, 'Enter', { isComposing: true })
  a.title = '自动生成'
  state.revision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  check(field() === editor && document.activeElement === editor && editor.value === '  修改名称  ', 'preserve composition on update')
  key(editor, 'Enter')
  ack('renameThread', a, '修改名称')
  check(get('title').textContent === a.title && row('a').textContent.includes(a.title) && !field(), 'saved title')
  key(row('a'), 'F2')
  field().value = '不应保存'
  key(field(), 'Escape')
  check(!field() && !window.calls.length, 'cancel with escape')
  let menu
  Object.defineProperty(window.webkit.messageHandlers, 'workThreadMenu', { value: {
    postMessage: async body => { menu = body; return 'rename' },
  } })
  row('b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 35, clientY: 80 }))
  await Promise.resolve()
  check(menu?.x === 35 && menu?.y === 80 && field()?.value === b.title, 'native menu opens the right row')
  field().value = '新标题'
  field().blur()
  ack('renameThread', b, '新标题')
  check(row('b').textContent.includes(b.title) && get('title').textContent === a.title && get('draft').value === a.draft,
    'other conversation renamed on blur without switching')
  key(row('b'), 'F2')
  b.title = '最新标题'
  state.revision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  field().blur()
  check(!window.calls.length && row('b').textContent.includes(b.title), 'untouched field does not overwrite a live update')
  return true
})()
