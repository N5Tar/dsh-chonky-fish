(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const get = id => document.getElementById(id)
  const query = selector => document.querySelector(selector)
  const channel = new MessageChannel()
  const tick = () => new Promise(resolve => { channel.port1.onmessage = resolve; channel.port2.postMessage(null) })
  const settle = async () => { for (let i = 0; i < 8; i++) await tick() }
  const click = async selector => {
    const btn = query(selector)
    check(btn && !btn.disabled, 'Missing control ' + selector)
    btn.click()
    await settle()
  }
  const next = action => {
    const command = window.calls.shift()
    check(command?.type === 'issues' && command.input.action === action, 'Expected ' + action + ', got ' + JSON.stringify(command))
    return command
  }
  const handlers = window.webkit.messageHandlers, reads = []
  Object.defineProperty(handlers, 'workFiles', { value: {
    async postMessage(m) {
      if (m.action === 'read') reads.push(m.href)
      return { kind: 'text', text: 'first\nsecond' }
    },
  } })
  Object.defineProperty(handlers, 'workBrowser', { value: {} })
  const report = ['别共享前文。**只共享这句话**。别共享后文。', '---', '### 评测对比',
    '| 指标 | `gpt-6-sol`<br/>对照 → 实验 |\n| --- | ---: |\n| **正确率** | 93.4% → 98.1% |',
    '[实现](src/run.js#L2) `scripts/test.py:8` result.csv [文档](https://example.org/guide)'].join('\n\n')
  const html = `<!doctype html><html><head><title>评测看板</title></head><body>
    <button onclick="parent.postMessage('已切换到实验组','*')">实验组</button>
    <script>addEventListener('message', e => { if (e.data === '切换') document.querySelector('button').click() })</script>
  </body></html>`
  const visuals = { before: [html], after: [] }
  const a = { id: 'a', projectId: 'p', provider: 'codex', title: '测试标准', turnId: 'turn', status: 'completed', draft: '后续草稿',
    worktreePath: '/tmp/tree', messages: [{ id: 'user', role: 'user', turnId: 'turn', text: '测试目标？' },
      { id: 'answer', role: 'assistant', turnId: 'turn', text: report }] }
  const b = { id: 'b', projectId: 'q', provider: 'agy', title: '方案 A', status: 'completed', draft: '', settledAt: '2026-12-10T08:20:00Z', messages: [] }
  const issue = { id: 24, title: '会话搜索提速', count: 0, threadIds: ['b'] }
  const state = { revision: 0, projects: [{ id: 'p', name: '工作台', path: '/tmp/a' }, { id: 'q', name: '另一个项目', path: '/tmp/b' }],
    providers: { codex: { available: true }, agy: { available: false } }, threads: [a, b], issues: [issue], supportsSettlement: true }
  async function ack(request, data) {
    state.revision++
    window.receiveWork({ requestId: request.requestId, ok: true, state: structuredClone(state), data })
    await settle()
  }
  async function push() {
    state.revision++
    window.receiveWork({ type: 'update', state: structuredClone(state) })
    await settle()
  }
  function reportLinks(container) {
    const body = query(container + ' .message > .body.chat-markdown:has(h3)')
    const file = body?.querySelector('.chat-markdown-file-link[href="file:///tmp/tree/src/run.js"][data-line="2"]')
    check(file?.querySelector('[data-pierre-icon]') &&
      body.querySelector('a[href="file:///tmp/tree/scripts/test.py"][data-line="8"]') &&
      body.querySelector('a[href="file:///tmp/tree/result.csv"]') &&
      body.querySelector('a[href="https://example.org/guide"]'), 'missing original message links in ' + container)
    return file
  }
  async function preview() {
    await click('.publish-answer')
    const request = next('preview')
    check(request.threadId === 'a' && request.input.issueId === 24 && request.input.messageId === 'answer' &&
      query('.issue-dialog [type=submit]').disabled, 'wrong preview target or publish allowed before preview')
    await ack(request, { visuals })
    reportLinks('.issue-preview')
    check(query('.issue-preview .chat-markdown strong')?.textContent === '只共享这句话' &&
      query('.issue-preview .visual-frame iframe')?.title === '评测看板' &&
      !query('.issue-preview .response-actions'), 'whole answer preview must include formatted text and chart')
  }
  await ack(window.calls.shift())
  reportLinks('#messages')
  const narrow = innerWidth <= 720
  const panel = get('issuePanel')
  check(!panel.hidden && !query('.bar #issuePanel') && !query('.publish-answer'), 'unlinked session has a publish control')
  const origin = get('conversation').getBoundingClientRect(), pos = panel.getBoundingClientRect()
  check(pos.top - origin.top === 12 && pos.left - origin.left === 12, 'the issue control must float at top left')
  await click('[aria-label="关联议题"]')
  check(!query('dialog:modal') && !window.calls.length, 'no modal, eager issue reads or draft writes')
  await click('[data-link-issue="24"]')
  const link = next('link')
  check(link.threadId === 'a' && link.input.issueId === 24, 'wrong link target')
  issue.threadIds.push('a')
  await ack(link, issue)
  check(query('[data-thread-id="a"] .thread-issue'), 'no link feedback')
  const publishButton = query('.response-actions .tool-icon.publish-answer')
  const replyButton = query('.response-actions [aria-label="回复这条回答"]')
  check(publishButton?.querySelector('svg') && !publishButton.textContent && publishButton.offsetWidth === replyButton.offsetWidth &&
    publishButton.offsetHeight === replyButton.offsetHeight, 'publish should use the same icon-only control as reply')
  check(publishButton.dataset.linkTooltip === '发布到 #24 会话搜索提速' &&
    publishButton.getAttribute('aria-label') === publishButton.dataset.linkTooltip, 'missing accessible publish target')
  await preview()
  issue.threadIds.pop()
  await push()
  check(!query('.issue-dialog') && !query('.publish-answer') && !window.calls.length, 'stale publish after unlink')
  issue.threadIds.push('a')
  await push()
  const selected = query('[data-assistant-citation-source="answer"] strong').firstChild
  selected.parentElement.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true }))
  getSelection().setBaseAndExtent(selected, 0, selected, selected.length)
  window.dispatchEvent(new MouseEvent('mouseup', { detail: 2 }))
  check(!get('publishSelection').hidden && !get('citeSelection').hidden, 'selection has both actions')
  await click('#publishSelection')
  check(query('.issue-preview .issue-excerpt').textContent === selected.data && !query('.issue-preview iframe') &&
    !window.calls.length, 'excerpt preview leaked context or fetched a chart')
  await click('.issue-dialog [type=submit]')
  const publish = next('publish')
  check(publish.threadId === 'a' && publish.input.issueId === 24 && publish.input.messageId === 'answer' &&
    publish.input.selection.text === selected.data && !window.calls.length, 'wrong excerpt or duplicate submission')
  issue.count = 1
  await ack(publish, issue)
  await preview()
  await click('.issue-dialog [type=submit]')
  const whole = next('publish')
  check(whole.threadId === 'a' && whole.input.messageId === 'answer' && whole.input.issueId === 24 &&
    Object.keys(whole.input).length === 3, 'publish must use the original message ID only')
  issue.count = 2
  await ack(whole, issue)
  const inspector = get('inspector')
  window.openWorkPreview('file:///tmp/tree/notes.txt')
  await settle()
  check(!inspector.hidden, 'missing original conversation preview')
  if (narrow) await click('#menu')
  get('findThread').value = '测试标准'
  get('findThread').dispatchEvent(new Event('input'))
  await click('.issue-row')
  check(!get('issuePage').hidden && get('draft').value === a.draft && !panel.offsetWidth && inspector.hidden,
    'opening an issue should preserve the draft and set aside the conversation preview')
  const read = next('read')
  check(!read.threadId && read.input.issueId === 24, 'issue read should not depend on a thread')
  const split = report.indexOf('正确率')
  await ack(read, { ...issue, next: '2:' + split, notes: [
    { id: 1, kind: 'selection', text: selected.data, threadId: 'a', messageId: 'answer' },
    { id: 2, kind: 'answer', createdAt: '2026-12-10T08:20:00Z', text: report.slice(0, split), hasVisuals: true, threadId: 'a', messageId: 'answer' },
  ] })
  const rest = next('read')
  check(rest.input.cursor === '2:' + split, 'missing continuation for a long report')
  await ack(rest, { ...issue, notes: [{ id: 2, text: report.slice(split) }] })
  const page = get('issuePage'), reader = get('issueReader')
  const tabs = query('.issue-strip [role=tablist]')
  const [first, second] = tabs.querySelectorAll('[role=tab]')
  const rect = el => el.getBoundingClientRect()
  const selectedTab = () => tabs.querySelector('[aria-selected=true]')
  const sessions = query('#issuePage .dt-card.issue-sessions')
  const sessionList = sessions.querySelector('.issue-session-list')
  check(first === selectedTab() && first.tabIndex === 0 && second.tabIndex === -1 &&
    rect(first).top === rect(second).top && rect(first).right < rect(second).left &&
    rect(second).bottom <= rect(reader).top, 'shared items need a horizontal strip above the reader')
  check(first.querySelector('.issue-thumbnail').textContent.includes(selected.data) &&
    second.querySelector('.issue-thumbnail').textContent.includes('评测对比') &&
    !tabs.querySelector('iframe, a, img, input') && !window.calls.length,
    'thumbnails must preview real content without starting charts, media, or links')
  check(reader.querySelectorAll('.issue-note').length === 1 && query('.issue-note .issue-excerpt').textContent === selected.data &&
    query('.issue-link').textContent.includes('已收尾') && query('.issue-link[data-source=true]').textContent.includes(a.title),
    'show just the selection and identify its source in the session list')
  function checkPanel() {
    const area = rect(query('.issue-stage'))
    const strip = query('.issue-strip')
    check(sessions.offsetWidth > 0 && sessions.querySelector('.issue-link').offsetHeight > 0 &&
      rect(sessions).top - area.top === 12 && area.right - rect(sessions).right === 12 &&
      (!strip || rect(strip).right <= rect(sessions).left) &&
      rect(tabs).right <= rect(sessions).left &&
      (rect(sessions).bottom <= rect(reader).top || rect(reader).right <= rect(sessions).left),
      'session card should stay visible at the upper right without covering the strip, thumbnails, or answer')
    check(sessionList.scrollHeight <= sessionList.clientHeight + 1, 'two linked sessions should fit without clipping')
  }
  checkPanel()
  check(parseFloat(getComputedStyle(first.querySelector('.issue-card-quote')).fontSize) >= 11 &&
    getComputedStyle(second.querySelector('.issue-card-headline')).transform === 'none',
    'digest cards must render human-readable optical typography instead of shrunken miniatures')
  reader.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await settle()
  checkPanel()
  await click('#issueTab-2')
  check(selectedTab() === second && document.activeElement === second && reader.getAttribute('aria-labelledby') === second.id &&
    !query('.issue-note .issue-excerpt') && reader.querySelectorAll('.issue-note').length === 1, 'tab did not replace excerpt')
  const chart = next('visuals')
  check(!chart.threadId && chart.input.issueId === 24 && chart.input.noteId === 2 && !window.calls.length, 'wrong chart lookup')
  await ack(chart, { visuals })
  const heading = rect(query('.issue-page-content'))
  const reportNote = reader.querySelector('.issue-note')
  const answer = reportNote.querySelector('.chat-markdown:has(h3)')
  const file = reportLinks('#issuePage')
  check(rect(reportNote.querySelector('.visual-card')).left === heading.left &&
    rect(answer).right === heading.right, 'shared text and dashboards should use the full reader width')
  const header = reportNote.firstElementChild
  check(header.matches('header.issue-source') && header.querySelector('.issue-origin').textContent === a.title &&
    header.querySelector('time').dateTime === '2026-12-10T08:20:00Z' && header.querySelector('.issue-remove svg') &&
    rect(header).top > rect(tabs).bottom &&
    reportNote.querySelector('.visual-card').getBoundingClientRect().top - header.getBoundingClientRect().bottom >= 10,
    'show the selected answer source and actions above the dashboard')
  check(reportNote.querySelector('.issue-outline')?.textContent.includes('评测对比'),
    'long or visual answers should expose a quick section jump bar above the dashboard')
  check(answer.querySelector('h3')?.textContent === '评测对比' && answer.querySelector('hr') &&
    answer.querySelector('th code')?.textContent === 'gpt-6-sol' && answer.querySelector('th br') &&
    answer.querySelector('td strong')?.textContent === '正确率' && answer.querySelector('.table-actions') &&
    !reportNote.querySelector('.response-actions'), 'issue must render the same Markdown as chat')
  const frame = reportNote.querySelector('.visual-frame iframe')
  check(frame?.title === '评测看板' && frame.sandbox.value === 'allow-scripts allow-forms' &&
    (frame.compareDocumentPosition(answer.querySelector('h3')) & Node.DOCUMENT_POSITION_FOLLOWING), 'missing or misplaced chart')
  let switched = false
  function receive(event) {
    if (event.source === frame.contentWindow && event.origin === 'null' && event.data === '已切换到实验组') switched = true
  }
  window.addEventListener('message', receive)
  for (let i = 0; i < 80 && !switched; i++) {
    frame.contentWindow.postMessage('切换', '*')
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  window.removeEventListener('message', receive)
  check(switched && frame.contentDocument === null && !reportNote.textContent.includes('postMessage'), 'chart not isolated and interactive')
  // Simulate a long answer above the link, then forward the click as the native bridge would.
  const paragraph = answer.querySelector('p')
  paragraph.textContent = '上方的正文会随右侧预览栏展开而重新换行。'.repeat(70)
  file.scrollIntoView({ block: 'center' })
  const beforeSplit = file.getBoundingClientRect().top
  file.addEventListener('click', e => e.preventDefault(), { once: true })
  file.click()
  window.openWorkPreview(file.href, Number(file.dataset.line))
  const deadline = performance.now() + 1600
  while ((!query('#inspector .preview-source .is-selected') ||
    Math.abs(file.getBoundingClientRect().top - beforeSplit) > 2) && performance.now() < deadline) await tick()
  check(Math.abs(file.getBoundingClientRect().top - beforeSplit) <= 2, 'lost place in a long answer on split')
  check(reads.at(-1) === file.href && query('#inspector .preview-source .is-selected')?.textContent === 'second',
    'issue file preview lost its path or line')
  check(!get('issuePage').hidden && !inspector.hidden && getComputedStyle(inspector).visibility === 'visible' &&
    getComputedStyle(inspector).pointerEvents !== 'none' && inspector.offsetWidth > 0 &&
    Math.abs(inspector.getBoundingClientRect().right - innerWidth) < 1, 'issue must keep the preview visible on the right')
  checkPanel()
  check(header.scrollWidth <= header.clientWidth && get('issuePage').scrollWidth <= get('issuePage').clientWidth,
    'source and actions must fit beside the preview')
  await click('#inspector [aria-label="关闭侧栏"]')
  check(inspector.hidden && !get('issuePage').hidden && frame.isConnected, 'closing preview left or remounted the issue')
  await click('.issue-note:has(.chat-markdown) .issue-source button:last-child')
  await ack(next('visuals'), { visuals })
  const previewFile = reportLinks('.issue-preview')
  check(query('.issue-preview table') && query('.issue-preview iframe'), 'missing rich remove preview')
  window.openWorkPreview(previewFile.href, Number(previewFile.dataset.line))
  await settle()
  check(!query('dialog.issue-dialog:modal') && !inspector.hidden && !window.calls.length && frame.isConnected,
    'following a link should dismiss the confirmation without removing the note')
  await click('#inspector [aria-label="关闭侧栏"]')
  // An update to this issue must not reset a still-open answer or remount its dashboard.
  const notes = [
    { id: 1, kind: 'selection', text: selected.data, threadId: 'a' },
    { id: 2, kind: 'answer', createdAt: '2026-12-10T08:20:00Z', text: report, hasVisuals: true, threadId: 'a' },
    ...Array.from({ length: 12 }, (_, i) => ({ id: i + 3, kind: 'selection', text: '补充 ' + i, threadId: 'b' })),
  ]
  const others = Array.from({ length: 20 }, (_, i) => ({ ...b, id: 'other-' + i, title: '更多关联会话 ' + i }))
  state.threads.push(...others)
  issue.threadIds.splice(1, 0, ...others.map(t => t.id))
  issue.count = notes.length
  await push()
  await ack(next('read'), { ...issue, notes })
  check(frame.isConnected && selectedTab() === second && !window.calls.length, 'adding items reset the current dashboard')
  check(sessionList.scrollHeight > sessionList.clientHeight && rect(sessions).bottom <= rect(page).bottom,
    'extra sessions must scroll inside the floating card')
  const key = async key => {
    selectedTab().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await settle()
  }
  await key('End')
  check(selectedTab() === tabs.lastElementChild && document.activeElement === selectedTab() && tabs.scrollLeft > 0 &&
    rect(selectedTab()).right <= rect(tabs).right + 1 && !frame.isConnected && reader.scrollTop === 0 &&
    query('.issue-note .issue-excerpt').textContent === '补充 11', 'End must reveal and display the last item')
  check(sessionList.scrollTop === 0 && query('.issue-link[data-source=true]').textContent.includes(b.title),
    'show the new source after switching items')
  await key('ArrowLeft')
  check(query('.issue-note .issue-excerpt').textContent === '补充 10', 'keyboard item navigation failed')
  await click('[aria-label="下一条共享内容"]')
  check(query('.issue-note .issue-excerpt').textContent === '补充 11' && query('.issue-strip-count')?.textContent === '14 / 14',
    'quick stepper did not advance')
  await click('[aria-label="上一条共享内容"]')
  check(query('.issue-note .issue-excerpt').textContent === '补充 10' && query('.issue-strip-count')?.textContent === '13 / 14',
    'quick stepper did not step back')
  await click('.issue-remove')
  await click('.issue-dialog [type=submit]')
  const remove = next('remove')
  check(remove.input.noteId === 13, 'wrong selected item removed')
  const remaining = notes.filter(item => item.id !== remove.input.noteId)
  issue.count = remaining.length
  await ack(remove, issue)
  await ack(next('read'), { ...issue, notes: remaining })
  check(selectedTab().id === 'issueTab-14' && query('.issue-note .issue-excerpt').textContent === '补充 11',
    'removing an item should reveal its neighbor')
  await key('Home')
  check(selectedTab() === first && tabs.scrollLeft === 0 && !window.calls.length, 'Home must reach first shared item')
  check(rect(query('.issue-link[data-source=true]')).bottom <= rect(sessionList).bottom + 1 && sessionList.scrollTop > 0,
    'the source of a shared item should be visible in a long session list')
  issue.threadIds = ['b', 'a']
  state.threads = [a, b]
  await push()
  checkPanel()
  await click('.issue-link')
  check(get('issuePage').hidden && get('title').textContent === b.title && query('[data-thread-id="b"][aria-current]') &&
    !get('restoreIssueFilters').hidden && b.settledAt && !window.calls.length, 'jump did not reveal settled thread independently of filter')
  if (narrow) await click('#menu')
  await click('#restoreIssueFilters')
  check(get('findThread').value === '测试标准' && !query('[data-thread-id="b"]'), 'could not restore the search')
  await click('[data-thread-id="a"]')
  check(get('draft').value === a.draft && !inspector.hidden && inspector.querySelectorAll('.inspector-tab').length === 1 &&
    inspector.querySelector('.file-tools strong').textContent === 'notes.txt', 'restore the draft and only its original tabs')
  await click('#inspector [aria-label="关闭侧栏"]')
  async function blank() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    await settle()
  }
  await blank()
  await click('[aria-label="关联议题"]')
  await click('[data-link-issue="24"]')
  const save = window.calls.shift()
  check(save?.type === 'saveSessionDraft' && save.draft === '' && !window.calls.length, 'must persist a blank draft before linking')
  state.threads.unshift({ id: save.threadId, projectId: save.projectId, provider: save.provider, isDraft: true,
    title: '新会话', draft: '', status: 'idle', messages: [] })
  await ack(save)
  const draftLink = next('link')
  check(draftLink.threadId === save.threadId && window.selections.at(-1).threadId === save.threadId, 'linking an unselected draft')
  issue.threadIds.push(save.threadId)
  await ack(draftLink, issue)
  check(query('[data-thread-id="' + save.threadId + '"] .thread-issue'), 'linked draft must stay reachable')
  await blank()
  check(query('[aria-label="关联议题"]') && !window.calls.length, 'new session reused a linked blank draft')

  // A draft save can finish after the user switches conversations.
  await click('[aria-label="关联议题"]')
  await click('[data-link-issue="24"]')
  const stale = window.calls.shift()
  if (narrow) await click('#menu')
  await click('[data-thread-id="a"]')
  state.threads.unshift({ ...state.threads[0], id: stale.threadId })
  await ack(stale)
  check(get('title').textContent === a.title && !window.calls.length, 'retargeted a late draft link')

  if (narrow) await click('#menu')
  await click('[aria-label="新建议题"]')
  query('.issue-dialog input').value = '  另一个验收目标  '
  await click('.issue-dialog [type=submit]')
  const create = next('create')
  check(!create.threadId && create.input.title === '另一个验收目标', 'sidebar creation implicitly linked a thread')
  const empty = { id: 25, title: create.input.title, count: 0, threadIds: [] }
  state.issues.unshift(empty)
  await ack(create, empty)
  await ack(next('read'), { ...empty, notes: [] })
  check(query('.issue-heading h1').textContent === empty.title && !query('.issue-link'), 'missing empty issue page')
  await click('[aria-label="删除议题"]')
  check(!window.calls.length, 'deleted before confirmation')
  await click('.issue-dialog [type=submit]')
  state.issues.shift()
  await ack(next('delete'))
  check(get('issuePage').hidden && get('title').textContent === a.title, 'deleting an issue lost the active thread')

  state.details = true
  issue.title = '会话搜索提速'.repeat(12)
  // A split inspector can leave less room than the minimum window width.
  if (narrow) get('conversation').style.maxWidth = '460px'
  await push()
  check(window.detailCalls?.length && !get('toggleDetails').hidden, 'missing independent thread details')
  if (!query('.dt-card')) await click('#toggleDetails')
  const left = panel.getBoundingClientRect(), right = query('.dt-card').getBoundingClientRect()
  check(left.right < right.left || left.bottom < right.top, 'floating panels overlap with a long issue title')
  check(query('.issue-pill').scrollWidth <= panel.clientWidth, 'issue title pushes out the menu')
  await click('[aria-label="管理关联议题"]')
  check(query('.issue-summary small').textContent.includes(issue.count + ' 条共享内容'), 'missing menu summary')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await settle()
  check(!query('.issue-popover'), 'Esc should dismiss the issue menu')
  delete state.issues
  await push()
  check(get('issueList').hidden && panel.hidden && !query('.publish-answer') && !query('.thread-issue'), 'stale plugin UI')
  return true
})()
