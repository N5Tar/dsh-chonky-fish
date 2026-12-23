(async () => {
  const get = id => document.getElementById(id)
  const check = (condition, message) => { if (!condition) throw new Error(message) }
  const feed = get('feed')
  const gap = () => feed.scrollHeight - feed.clientHeight - feed.scrollTop
  const wait = () => new Promise(resolve => setTimeout(resolve, 40))
  async function waitFor(predicate, message) {
    const deadline = performance.now() + 1400
    while (!predicate()) {
      check(performance.now() < deadline, message)
      await wait()
    }
  }
  function select(id) {
    document.querySelector('.thread[data-thread-id="' + id + '"]').click()
    check(get('title').textContent === id, 'could not switch to ' + id)
  }
  function bottom(reason) {
    check(Math.abs(gap()) <= 1 && get('latest').hidden, reason + ' gap=' + gap() + ' height=' + feed.scrollHeight + ' top=' + feed.scrollTop)
  }
  function thread(id) {
    const messages = []
    for (let i = 0; i < 9; i++) {
      const turnId = id + i
      messages.push({ id: turnId + 'u', role: 'user', turnId, text: '提问 ' + turnId },
        { id: turnId + 'a', role: 'assistant', turnId, text: '答复 ' + turnId + '\n\n' + '这是会换行的长消息。'.repeat(24) })
    }
    return { id, projectId: 'p', title: id, provider: 'codex', status: 'completed', draft: '', messages }
  }
  Object.defineProperty(window.webkit.messageHandlers, 'workFiles', { value: { postMessage: async () => ({}) } })
  const a = thread('a'), b = thread('b')
  const state = { revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp/project' }], threads: [a, b],
    providers: { codex: { available: true }, agy: { available: true } } }
  function update() {
    state.revision++
    window.receiveWork({ type: 'update', state: structuredClone(state) })
  }
  a.status = 'running'
  a.turnId = 'a8'
  a.startedAt = new Date().toISOString()
  a.messages.splice(-1, 0, { id: 'working', role: 'assistant', turnId: a.turnId, text: '正在检查…', phase: 'commentary' })
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: structuredClone(state) })
  a.status = 'completed'
  a.completedTurns = { a8: { startedAt: a.startedAt, completedAt: new Date().toISOString() } }
  update()
  bottom('completion')
  select('b')
  feed.scrollTop = 174
  select('a')
  bottom('return to completed conversation')
  get('toggleInspector').click()
  check(!get('inspector').hidden, 'inspector unavailable')
  get('latest').click()
  bottom('before switching')
  select('b')
  await wait()
  check(Math.abs(feed.scrollTop - 174) <= 1, 'B lost its reading position ' + feed.scrollTop)
  select('a')
  await wait()
  bottom('return with inspector')
  // The details card and rich replies may finish layout after the thread switch.
  const last = get('messages').lastElementChild
  last.style.paddingBottom = '160px'
  await wait()
  await waitFor(() => Math.abs(gap()) <= 1 && get('latest').hidden, 'late message layout not settled')
  bottom('late message layout')
  feed.scrollTop = 280
  last.style.paddingBottom = '340px'
  await wait()
  check(Math.abs(feed.scrollTop - 280) <= 1, 'late resize overrode manual scrolling')
  const expand = async () => {
    const button = () => document.querySelector('#inspectorTabs [data-action=expand]')
    await waitFor(button, 'missing expand button')
    button().click()
  }
  await expand()
  check(!feed.clientHeight, 'inspector did not cover the feed')
  select('b')
  select('a')
  await expand()
  await waitFor(() => feed.scrollTop === 280, 'feed not restored after revealing the conversation')
  check(Math.abs(feed.scrollTop - 280) <= 1, 'hidden feed lost reading position ' + feed.scrollTop)
  get('latest').click()
  select('b')
  const readingTop = () => [...get('messages').querySelectorAll('.user')].find(row => row.textContent === '提问 b1').getBoundingClientRect().top
  const before = readingTop()
  select('a')
  b.messages.unshift({ id: 'older', role: 'assistant', text: '旧内容\n\n'.repeat(5) })
  update()
  select('b')
  check(Math.abs(readingTop() - before) <= 1, 'background history moved the reading position')
  const loaded = height => get('messages').querySelector('iframe[title]') &&
    get('messages').lastElementChild.querySelector('iframe')?.offsetHeight >= height
  a.messages.splice(5, 0, { id: 'preview', role: 'visual', text: '<html><body style="height:500px">预览</body></html>' })
  update()
  select('a')
  await waitFor(() => get('messages').querySelector('iframe')?.offsetHeight >= 500, 'preview not loaded')
  bottom('return with embedded preview')
  a.messages.push({ id: 'dashboard', role: 'visual', text: '<html><body style="height:950px">看板</body></html>' })
  update()
  await waitFor(() => loaded(950), 'dashboard not loaded')
  check(gap() > 20, 'new dashboard skipped the header')
  get('latest').click()
  bottom('end of dashboard')
  select('b')
  select('a')
  await waitFor(() => loaded(950), 'dashboard not restored')
  bottom('return to end of dashboard')
  return true
})()
