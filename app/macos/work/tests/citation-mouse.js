(async () => {
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: {
    revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp' }],
    threads: [{ id: 'a', title: '标题', projectId: 'p', provider: 'codex', status: 'completed', draft: '',
      messages: [{ role: 'user', id: 'q', text: '你好' },
        { role: 'assistant', id: 'ans', text: '前文\n\n| 表头 | 内容 |\n|---|---|\n| 测试回答，测试选取一段文字和引用操作。| 其他 |' }] }],
    providers: { codex: { available: true } },
  } })
  document.getElementById('draft').focus()
  const cell = document.querySelector('[data-assistant-citation-source] td').getBoundingClientRect()
  return { citationDrag: [cell.left + 2, cell.top + cell.height / 2] }
})()
