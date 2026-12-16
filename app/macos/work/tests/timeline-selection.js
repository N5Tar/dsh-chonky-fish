(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const thread = { id: 'a', projectId: 'p', title: '选区', provider: 'codex', status: 'completed', draft: '', messages: [
    { id: 'q', role: 'user', text: '检查分支' },
    { id: 's1', role: 'step', kind: 'reasoning', status: 'completed', title: '分析' },
    { id: 's2', role: 'step', kind: 'command', status: 'completed', title: '执行命令', summary: 'git status' },
    { id: 'a', role: 'assistant', text: '当前分支是 `main`。\n\n已完成检查。' },
  ] }
  const state = { revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp/project' }], threads: [thread],
    providers: { codex: { available: true } } }
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: structuredClone(state) })
  const messages = document.getElementById('messages')
  const first = messages.querySelector('.user p').firstChild
  const last = messages.querySelector('article:last-child p:last-child').lastChild
  const selection = getSelection()
  function select(...points) {
    const changed = new Promise(resolve => document.addEventListener('selectionchange', resolve, { once: true }))
    if (points.length) selection.setBaseAndExtent(...points)
    else selection.removeAllRanges()
    return changed
  }
  const supported = window.Highlight && CSS.highlights && CSS.supports('selector(::highlight(work-text))')
  function checkRange() {
    check(selection.toString().replace(/\s/g, '') === '检查分支分析1次、执行1条命令2步当前分支是main。已完成检查。', 'wrong cross-row text')
    if (supported) {
      check(messages.classList.contains('timeline-selection') && CSS.highlights.get('work-text')?.has(selection.getRangeAt(0)),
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
  return { expectedSelection: selection.toString() }
})()
