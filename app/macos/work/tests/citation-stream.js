(async () => {
  const answer = { id: 'ans', role: 'assistant', turnId: 'turn', text: '还有一处测试回答笔误，需要继续说明。' }
  const state = {
    revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp' }],
    threads: [{ id: 'a', title: '引用', projectId: 'p', provider: 'agy', status: 'running', turnId: 'turn',
      draft: '', messages: [{ role: 'user', id: 'q', text: '你好' }, answer] }],
    providers: { agy: { available: true } },
  }
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: structuredClone(state) })
  document.getElementById('draft').focus()
  const node = document.querySelector('[data-assistant-citation-source] p').firstChild
  function point(offset) {
    const range = new Range()
    range.setStart(node, offset)
    range.setEnd(node, offset + 1)
    const rect = range.getBoundingClientRect()
    return [rect.left + 1, rect.top + rect.height / 2]
  }
  // Change the selected text node during a native drag, then grow the feed
  // past the bottom while moving from the selection to the action.
  let ticks = 0
  const timer = setInterval(() => {
    answer.text += ++ticks < 4 ? '字' : '\n\n后续段落。'.repeat(3)
    state.revision++
    window.receiveWork({ type: 'update', state: structuredClone(state) })
    if (ticks === 10) clearInterval(timer)
  }, 60)
  window.expectedDragEnd = '测试回答'
  return { citationDrag: [...point(1), ...point(8)] }
})()
