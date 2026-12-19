(async () => {
  const text = '### 测试状态\n\n- **服务状态**：测试回答中的临时改动已 `git checkout` 清零（`git diff` 为空），`demo-worker` 已原地重启并使用当前目录下的代码（PID `12345`，保留已有端口 `3000/8080`）。'
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: {
    revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp' }],
    threads: [{ id: 'a', title: '引用', projectId: 'p', provider: 'agy', status: 'completed', draft: '',
      messages: [{ role: 'user', id: 'q', text: '你好' }, { role: 'assistant', id: 'ans', text }] }],
    providers: { agy: { available: true } },
  } })
  document.getElementById('draft').focus()
  const item = document.querySelector('[data-assistant-citation-source] li')
  function point(node, offset) {
    const range = new Range()
    range.setStart(node, offset)
    range.setEnd(node, offset + 1)
    const rect = range.getBoundingClientRect()
    return [rect.left + 1, rect.top + rect.height / 2]
  }
  const start = point(item.querySelector('strong').nextSibling, 1)
  const end = point(item.querySelectorAll('code')[4].firstChild, 4)
  if (end[1] <= start[1]) throw new Error('Expected multiline selection')
  window.expectedDragEnd = '3000'
  return { citationDrag: [...start, ...end] }
})()
