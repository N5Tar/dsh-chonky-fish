(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const tooltip = () => document.querySelector('[role="tooltip"]')
  const pointer = (target, type, x, y, relatedTarget = null) =>
    target.dispatchEvent(new PointerEvent(type, {
      pointerType: 'mouse', clientX: x, clientY: y, relatedTarget, bubbles: !/enter|leave/.test(type), cancelable: true,
    }))
  for (const name of ['workFiles', 'workBrowser']) {
    Object.defineProperty(window.webkit.messageHandlers, name, { value: {
      postMessage() { throw new Error('hover attempted to open the sidebar') },
    } })
  }
  const commit = 'ce93ce107c70b3a385073b91cea71647c750bdc4'
  const url = 'https://github.com/N5Tar/dsh-chonky-fish/commit/' + commit
  const thread = { id: 'a', projectId: 'p', title: '链接', status: 'completed', provider: 'codex', draft: '', messages: [
    { id: 'm', role: 'assistant', text: '最新提交 [`ce93ce1`](' + url + ')\n\n查看 [源码](src/app.js:82)' },
    { id: 's', role: 'step', kind: 'read', title: '读取文件', summary: 'src/说明.md', text: 'ok' },
  ] }
  const state = { revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp/project' }], threads: [thread],
    providers: { codex: { available: true }, agy: { available: true } } }
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: structuredClone(state) })
  const link = document.querySelector('#messages a[href^="https:"]')
  const file = document.querySelector('#messages .chat-markdown-file-link')
  const step = document.querySelector('#messages .step-file')
  check(link?.querySelector('code') && link.href === url && !link.title && !file.title && !step.title, 'native title or wrong link')
  const rect = link.getBoundingClientRect()
  const x = rect.left + rect.width / 2
  pointer(link, 'pointerenter', x, rect.top + 3)
  check(!tooltip(), 'opened without a hover delay')
  await wait(680)
  const popup = tooltip()
  check(popup?.textContent === url && link.getAttribute('aria-describedby') === popup.id, 'missing full URL')
  const box = popup.getBoundingClientRect()
  check(box.left >= 4 && box.right <= innerWidth - 4 && box.width <= 320 &&
    popup.scrollWidth <= popup.clientWidth && box.top > rect.bottom, 'long link failed to wrap or flip')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  check(!tooltip() && !link.hasAttribute('aria-describedby'), 'escape left tooltip open')
  pointer(file, 'pointerenter', 0, 0)
  check(tooltip() === popup && popup.textContent === '/tmp/project/src/app.js' && file.dataset.line === '82',
    'file link tooltip or line changed')
  pointer(file, 'pointerdown', 0, 0)
  check(!tooltip(), 'press left tooltip covering link')
  const stepRect = step.getBoundingClientRect()
  const stepX = stepRect.left + stepRect.width / 2
  pointer(step, 'pointerenter', stepX, stepRect.top + 2)
  await wait(680)
  check(tooltip()?.textContent === '/tmp/project/src/说明.md' && popup.dataset.side === 'top', 'missing tool path above link')
  pointer(step, 'pointerleave', stepX, stepRect.top, document.body)
  pointer(document.body, 'pointermove', stepX, stepRect.top - 2)
  pointer(popup, 'pointerenter', stepX, stepRect.top - 6)
  await wait(140)
  check(tooltip() === popup, 'tooltip above link did not stay open')
  thread.messages.pop()
  state.revision++
  window.receiveWork({ type: 'update', state })
  await Promise.resolve()
  check(!tooltip() && !window.calls.length, 'detached link kept its tooltip or triggered work')
  pointer(link, 'pointerenter', x, rect.top)
  document.getElementById('feed').dispatchEvent(new Event('scroll'))
  check(!tooltip(), 'scroll left stale popup')
  pointer(link, 'pointerenter', x, rect.top)
  check(tooltip() === popup, 'immediate reopen window')
  pointer(link, 'pointerleave', x, rect.bottom, document.body)
  pointer(document.body, 'pointermove', x, rect.bottom + 2)
  await wait(140)
  check(tooltip() === popup && document.elementFromPoint(x, box.top + 6) === popup, 'popup lost while crossing the gap')
  pointer(popup, 'pointerenter', x, box.top + 6)
  check(getComputedStyle(popup).webkitUserSelect === 'text' && pointer(popup, 'pointerdown', x, box.top + 6),
    'selection blocked')
  const selection = getSelection()
  const range = document.createRange()
  const expectedSelection = innerWidth === 720 ? url : commit
  range.setStart(popup.firstChild, url.indexOf(expectedSelection))
  range.setEnd(popup.firstChild, url.length)
  selection.removeAllRanges()
  selection.addRange(range)
  pointer(popup, 'pointerleave', box.right, box.bottom, document.body)
  await wait(140)
  pointer(document.body, 'pointerup', box.right + 1, box.bottom)
  check(tooltip() === popup && selection.toString() === expectedSelection &&
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, cancelable: true })),
    'drag or Command-C lost the selected text')
  return { expectedSelection }
})()
