(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const later = (ms = 65) => new Promise(resolve => setTimeout(resolve, ms))
  const state = {
    revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp' }],
    threads: [{ id: 'a', title: '引用', projectId: 'p', provider: 'agy', status: 'running', turnId: 't', draft: '',
      messages: [{ role: 'assistant', id: 'ans', turnId: 't', text: '**第一段** 和 **第二段**' }] }],
    providers: { agy: { available: true } },
    issues: [{ id: 2, title: '测试议题', count: 0, threadIds: ['a'] }],
  }
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: structuredClone(state) })
  async function update() {
    state.revision++
    window.receiveWork({ type: 'update', state: structuredClone(state) })
    await later()
  }
  const button = document.getElementById('citeSelection')
  const [first, second] = [...document.querySelectorAll('[data-assistant-citation-source] strong')].map(el => el.firstChild)
  getSelection().setBaseAndExtent(first, 0, first, first.length)
  await later()
  check(!button.hidden, 'initial selection')
  const hover = node => {
    const rect = node.parentElement.getBoundingClientRect()
    node.parentElement.dispatchEvent(new MouseEvent('mousemove', { bubbles: true,
      clientX: rect.left + 4, clientY: rect.top + rect.height / 2 }))
  }
  document.getElementById('feed').dispatchEvent(new Event('scroll'))
  hover(second)
  check(button.hidden, 'do not show actions over unselected text')
  hover(first)
  check(!button.hidden, 'hover restores actions on the surviving highlight without a new selectionchange')
  window.dispatchEvent(new Event('resize'))
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Meta', bubbles: true }))
  await later(220)
  check(!button.hidden, 'resize repositions an existing selection')
  window.dispatchEvent(new Event('blur'))
  check(button.hidden, 'hide when the window loses focus')
  window.dispatchEvent(new Event('focus'))
  await later()
  check(!button.hidden, 'restore the selection on focus')
  second.parentElement.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true }))
  getSelection().setBaseAndExtent(second, 0, second, second.length)
  window.dispatchEvent(new PointerEvent('pointercancel', { isPrimary: true }))
  await later()
  check(!button.hidden, 'native selection survives pointer cancellation')
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  hover(second)
  window.dispatchEvent(new Event('resize'))
  window.dispatchEvent(new Event('focus'))
  await later(220)
  check(button.hidden, 'do not revive explicitly dismissed selection')
  getSelection().setBaseAndExtent(first, 0, first, first.length)
  await later()
  check(!button.hidden, 'a new native selection works without a matching pointerdown')
  second.parentElement.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true }))
  getSelection().setBaseAndExtent(second, 0, second, second.length)
  await later()
  check(button.hidden, 'keep the toolbar out of an active drag')
  window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0 }))
  await later()
  check(!button.hidden, 'release outside the web view then move back without a button held')
  const publish = document.getElementById('publishSelection')
  check(publish.hidden, 'only citation is available before completion')
  state.threads[0].status = 'completed'
  await update()
  check(!button.hidden && !publish.hidden && publish.textContent === '发布选段到 #2', 'completion updates the active toolbar')
  state.issues[0].threadIds = []
  await update()
  check(publish.hidden && !button.hidden, 'unlink removes only the publication action')
  return true
})()
