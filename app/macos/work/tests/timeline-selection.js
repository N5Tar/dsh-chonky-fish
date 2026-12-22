(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const thread = { id: 'a', projectId: 'p', title: '选区', provider: 'codex', status: 'completed', draft: '', messages: [
    { id: 'q', role: 'user', text: '检查分支' },
    { id: 's1', role: 'step', kind: 'reasoning', status: 'completed', title: '分析' },
    { id: 's2', role: 'step', kind: 'command', status: 'completed', title: '执行命令', summary: 'git status' },
    { id: 'a', role: 'assistant', text: '当前分支是 `main`。\n\n已完成检查。\n\n- **新表场景**：“给用户角色同步功能设计 `user_role_sync_configs` 和 `user_role_sync_locks` 两张新表的存储与迁移方案”\n  - 预期通过检查' },
  ] }
  const state = { revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp/project' }], threads: [thread],
    providers: { codex: { available: true } } }
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: structuredClone(state) })
  const messages = document.getElementById('messages')
  const nestedLi = messages.querySelector('.chat-markdown li')
  check(nestedLi && [...nestedLi.childNodes].every(n => n.nodeType !== Node.TEXT_NODE || !/\S/.test(n.data)),
    'bare text in mixed block list item would miss WebKit ::highlight()')
  const first = messages.querySelector('.user p').firstChild
  const last = messages.querySelector('article:last-child li li').lastChild
  const selection = getSelection()
  function select(...points) {
    const changed = new Promise(resolve => document.addEventListener('selectionchange', resolve, { once: true }))
    if (points.length) selection.setBaseAndExtent(...points)
    else selection.removeAllRanges()
    return changed
  }
  const supported = window.Highlight && CSS.highlights && CSS.supports('selector(::highlight(work-text))')
  function checkRange() {
    check(selection.toString().replace(/\s/g, '').startsWith('检查分支分析1次、执行1条命令2步当前分支是main。已完成检查。新表场景'), 'wrong cross-row text')
    if (supported) {
      check(document.documentElement.classList.contains('timeline-selection') && CSS.highlights.get('work-text')?.has(selection.getRangeAt(0)),
        'highlight does not follow the native range')
    }
  }
  await select(first, 0, last, last.length)
  checkRange()
  state.revision++
  window.receiveWork({ type: 'update', state })
  checkRange()
  await select()
  check(!document.querySelector('.timeline-selection') && !CSS.highlights?.has('work-text'), 'stale selection')
  await select(last, last.length, first, 0)
  checkRange()
  await select()
  thread.messages = thread.messages.slice(0, 1)
  thread.status = 'failed'
  thread.error = '执行器拒绝初始化，请核对登录状态、版本与模型。'
  window.receiveWork({ type: 'update', state: structuredClone({ ...state, revision: ++state.revision }) })
  const error = document.getElementById('turnError').firstChild
  const text = messages.querySelector('.user p').firstChild
  for (const points of [[text, 0, error, error.length], [error, error.length, text, 0]]) {
    await select(...points)
    check(selection.toString().includes('检查分支') && selection.toString().includes('执行器拒绝初始化'), 'cross-panel copy')
    if (supported) {
      check(document.getElementById('feed').closest('.timeline-selection')?.contains(error) &&
        CSS.highlights.get('work-text')?.has(selection.getRangeAt(0)), 'composer gap is outside the selection override')
    }
    await select()
  }
  await select(error, error.length, text, 0)
  window.receiveWork({ type: 'update', state: structuredClone({ ...state, revision: ++state.revision }) })
  check(selection.toString().includes('执行器拒绝初始化'), 'refresh dropped error selection')
  return { expectedSelection: selection.toString() }
})()
