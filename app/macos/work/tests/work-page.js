(async () => {
  const get = id => document.getElementById(id)
  const query = selector => document.querySelector(selector)
  const check = (ok, detail) => { if (!ok) throw new Error(detail) }
  const next = type => {
    const message = window.calls.shift()
    check(message?.type === type, 'expected ' + type + ', got ' + JSON.stringify(message))
    return message
  }
  const remembered = (projectId, threadId) => {
    const message = window.selections.shift()
    check(message?.projectId === projectId && message?.threadId === threadId &&
      Object.keys(message).length === 3 && !window.selections.length, 'unexpected selection ' + JSON.stringify(message))
  }
  const key = (target, key, options) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...options }))
  const narrow = window.innerWidth <= 720
  const stacked = window.innerWidth <= 1040
  const a = {
    id: 'a', projectId: 'p', title: '评审访谈', provider: 'codex',
    draft: '', messages: [], status: 'idle',
  }
  const b = { id: 'b', projectId: 'p', title: '汇总', provider: 'agy', draft: '本机草稿', messages: [], status: 'idle' }
  const state = {
    projects: [{ id: 'p', name: '项目', path: '/δοκιμή/文档' }], threads: [b, a], revision: 0,
    noticeEnabled: true, noticeLevel: 'off', followUpMode: 'steer',
    providers: { codex: { available: true, model: '工作模型' }, agy: { available: false, reason: '未启用' } },
  }
  const reply = (command, fields) => window.receiveWork({ requestId: command.requestId, ok: true, state: structuredClone(state), ...fields })
  const push = fields => {
    if (fields) Object.assign(a, fields)
    state.revision++
    window.receiveWork({ type: 'update', state: structuredClone(state) })
  }
  const choose = index => {
    if (narrow) get('menu').click()
    document.querySelectorAll('.thread')[index].click()
  }
  reply(next('snapshot'))
  check(!get('settings').hidden, 'chat and notification settings unavailable without worktrees')
  check(get('title').textContent === a.title && !window.selections.length, 'did not restore the saved selection')
  check(get('readiness').hidden && !get('login') && !window.calls.length, 'unexpected per-session login')
  check(get('permission').textContent === '本机 CLI · 默认全权限' && !get('reminder').hidden, 'local CLI and notice controls')
  if (narrow) get('menu').click()
  const rail = query('.activity-rail').getBoundingClientRect()
  const listBox = query('#projects').getBoundingClientRect()
  check(rail.width && rail.right <= listBox.left + 1 &&
    query('.activity-rail #companion') && query('.activity-rail #notice') && query('.activity-rail #refresh'), 'global tools not in activity rail')
  const bell = query('#reminder .cf-dropdown-trigger')
  check(bell?.offsetWidth && bell.querySelector('svg'), 'missing reminder menu')
  bell.click()
  key(bell, 'Escape')
  check(!document.body.classList.contains('show-nav') === !narrow && bell.getAttribute('aria-expanded') === 'false', 'Escape escaped reminder menu')
  if (narrow) get('scrim').click()
  const draft = get('draft')
  draft.dispatchEvent(new CompositionEvent('compositionstart'))
  draft.value = '整理访谈'
  draft.dispatchEvent(new Event('input'))
  key(draft, 'Enter', { metaKey: true })
  check(!window.calls.length, 'sent during IME composition')
  draft.dispatchEvent(new CompositionEvent('compositionend'))
  key(draft, 'Enter', { metaKey: true })
  const save = next('saveDraft')
  a.draft = save.draft
  reply(save)
  const start = next('startTurn')
  check(start.draft === '整理访谈' && start.threadId === a.id, 'wrong thread or draft')
  const injection = '<img src="https://example.invalid" onerror="alert(1)"><button>允许</button>'
  const user = { id: 'u', role: 'user', text: start.draft }
  const replyText = { id: 'r', role: 'assistant', text: injection }
  push({ draft: '', turnId: 't', status: 'running', messages: [user, replyText] })
  reply(start)
  check(!draft.value && !get('cancel').hidden && get('remove').disabled, 'send acknowledgement')
  check(!get('modelPicker').disabled, 'cannot select the next model while running')
  for (const mode of ['steer', 'queue']) {
    draft.value = '补充 ' + mode
    draft.dispatchEvent(new Event('input'))
    check(!get('send').hidden && get('send').dataset.action === 'steer' && get('cancel').hidden,
      'steer did not replace stop')
    check(key(draft, 'Enter', { shiftKey: true }) && !window.calls.length, 'line break sent a steer')
    key(draft, 'Enter', { metaKey: mode === 'queue' })
    const save = next('saveDraft')
    a.draft = save.draft
    reply(save)
    const extra = next('followUp')
    check(extra.turnId === 't' && extra.threadId === a.id && extra.draft === a.draft && extra.mode === mode,
      'wrong follow-up mode or target')
    a.followUps = [{ id: extra.inputId, text: extra.draft, state: mode === 'queue' ? 'queued' : 'steering' }]
    a.draft = ''
    reply(extra)
    check(!draft.value && !get('followUps').hidden && get('followUps').textContent.includes(extra.draft), 'missing pending input')
    if (mode === 'queue') {
      key(draft, 'ArrowUp', { altKey: true })
      const edit = next('manageFollowUp')
      check(edit.action === 'edit' && edit.inputId === extra.inputId, 'did not edit latest queued message')
      a.followUps[0].savedDraft = ''
      a.draft = extra.draft
      reply(edit)
      check(draft.value === extra.draft && get('send').dataset.action === 'update', 'missing queued editor')
      draft.value = '改好的指令'
      draft.dispatchEvent(new Event('input'))
      key(draft, 'Enter')
      const saveEdit = next('saveDraft')
      a.draft = saveEdit.draft
      reply(saveEdit)
      const update = next('manageFollowUp')
      check(update.action === 'update' && update.inputId === extra.inputId, 'queued edit sent as steer')
      a.followUps[0].savedDraft = null
      a.followUps[0].text = a.draft
      a.draft = ''
      reply(update)
      key(draft, 'Enter', { ctrlKey: true })
      const promote = next('manageFollowUp')
      check(promote.inputId === extra.inputId && promote.action === 'promote', 'did not promote oldest message')
      a.followUps = []
      reply(promote)
    }
    push({ followUps: [] })
  }
  check(get('followUps').hidden && !get('cancel').hidden && get('send').hidden, 'empty running composer')
  state.followUpMode = 'queue'
  push({ draft: '/Users/me/file 用这个文件' })
  check(get('send').dataset.action === 'queue', 'did not honor queue setting')
  key(draft, 'Meta', { metaKey: true })
  check(get('send').dataset.action === 'steer', 'did not offer alternate action for an absolute path')
  push({ draft: '/compact' })
  check(get('send').dataset.action === 'queue', 'slash commands should start a turn')
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta' }))
  state.followUpMode = 'steer'
  push({ draft: '' })
  check(!query('#messages .chat-markdown img, #messages .chat-markdown button, #messages [onerror]') &&
    !query('#messages .chat-markdown a') &&
    query('#messages .chat-markdown span[data-link-tooltip="https://example.invalid/ · 「内嵌浏览器」未启用"]') &&
    get('messages').textContent.includes('允许') && !get('messages').textContent.includes('onerror'), 'message injection')
  const checkMessageEdges = layout => {
    const card = query('#composer .cf-card').getBoundingClientRect()
    const assistant = query('#messages .message:not(.user) > .body').getBoundingClientRect()
    const bubble = query('#messages .message.user').getBoundingClientRect()
    check(card.width > 0 && Math.abs(assistant.left - card.left) < 1 && Math.abs(assistant.right - card.right) < 1 &&
      Math.abs(bubble.right - card.right) < 1, layout + ' messages misaligned with composer')
  }
  checkMessageEdges('inline')
  const first = query('#messages article')
  replyText.text += '\n\n内容'.repeat(80)
  push({ messages: [user, replyText] })
  checkMessageEdges('scrolling')
  check(first === query('#messages article'), 'stream replaced an unaffected row')
  const feed = get('feed')
  check(feed.scrollHeight - feed.scrollTop - feed.clientHeight < 5, 'bottom follow')
  feed.scrollTop = 140
  replyText.text += '\n更多内容'
  push({ messages: [user, replyText] })
  check(Math.abs(feed.scrollTop - 140) < 5, 'lost reading position')
  const changes = { id: 'file', role: 'diff', title: '记录.txt', text: '--- a\n+++ b\n@@\n-旧内容\n+新内容' }
  const step = { id: 'step', role: 'step', title: '核对资料', text: injection }
  push({ messages: [user, replyText, changes, step], historyTruncated: true })
  check(query('#messages .added') && query('#messages .removed') && !query('details.step').open, 'inline file diff and steps')
  const indexRequest = next('historyIndex')
  window.receiveWork({ ok: true, requestId: indexRequest.requestId, items: [] })
  get('earlier').click()
  const earlier = next('history')
  check(earlier.before === 'u', 'wrong history cursor')
  const notice = { id: 'old', role: 'system', text: '旧会话提示 <a>本机 CLI</a>' }
  window.receiveWork({ ok: true, requestId: earlier.requestId, messages: [notice] })
  const system = query('#messages .system')
  check(system?.textContent === notice.text && !system.childElementCount, 'system notice rendered as a CLI reply or markup')
  check(get('earlier').hidden && first === query('#messages article:nth-child(2)'), 'history replaced the active user row')
  key(draft, '3')
  check(get('review').hidden, 'typed digit changed layout')
  key(document.body, '2')
  check(!get('review').hidden && get('conversation').hidden === stacked, 'split layout did not adapt')
  const alignedHeader = panel => query(panel + ' header').getBoundingClientRect().bottom === query('.bar').getBoundingClientRect().bottom
  check(alignedHeader('#review'), 'split review added a second title bar')
  if (!stacked) {
    checkMessageEdges('split review')
    const picker = get('modelPicker').getBoundingClientRect()
    const send = get('cancel').getBoundingClientRect()
    check(picker.right < send.left && Math.abs(send.y - picker.y) < 2, 'split composer tools wrapped')
  }
  key(document.body, '3')
  check(get('conversation').hidden && query('#changes .added'), 'full review')
  check(alignedHeader('#review') && get('changes').offsetHeight && get('return').offsetWidth, 'full review title or return control missing')
  choose(1)
  remembered('p', 'b')
  check(get('review').hidden && draft.value === b.draft && get('send').disabled, 'offline draft')
  choose(0)
  remembered('p', 'a')
  check(get('conversation').hidden, 'thread review state not restored')
  get('return').click()
  const operation = (id, kind, title, summary, text) => ({ id, kind, title, summary, text,
    turnId: 't', provider: 'codex', role: 'step', status: 'completed' })
  const read = operation('read', 'read', '读取文件', 'src/counter.js', injection)
  const command = { ...operation('cmd', 'command', '执行命令', 'node check.js', '第一行'), status: 'running' }
  const plan = { ...operation('todo', 'plan', '执行计划', '检查测试', '- [x] 定位问题\n- [>] 检查测试\n- [ ] 写报告'), status: 'running' }
  const thought = { ...operation('thought', 'reasoning', '分析', '第一段', '第一段'), status: 'running' }
  const batch = Array.from({ length: 95 }, (_, index) => ({ ...read, id: 'batch-' + index }))
  push({ status: 'running', messages: [user, ...batch, thought] })
  const progress = query('.work-toggle .work-preview')
  check(progress.offsetHeight && progress.textContent === '第一段' &&
    query('.work-progress').textContent.includes('正在分析'), 'missing live reasoning in collapsed group')
  thought.text = '检查 [文档](https://example.invalid) 的 `配置`。后半段。'
  push()
  check(progress.textContent === '检查 文档 的 配置。' && !progress.querySelector('a'), 'stale preview or raw markdown')
  thought.status = 'completed'
  const newer = { ...thought, id: 'newer', text: '**运行测试**\n详细说明' }
  push({ messages: [user, ...batch, thought, newer, command] })
  check(progress.textContent === '运行测试' && query('.work-progress .work-subject').textContent === 'node' && query('.work-progress').title.includes(command.summary),
    'latest analysis and tool must be visible together')
  progress.click()
  check(!progress.offsetHeight && !query('.work-list').hidden, 'expanded group duplicated the preview')
  query('[data-kind="reasoning"] summary').click()
  check(query('.work-prose')?.textContent.includes('后半段'), 'missing full analysis after expansion')
  query('.work-toggle').click()
  check(progress.offsetHeight, 'preview not restored')
  const comment = { id: 'comment', turnId: 't', role: 'assistant', provider: 'agy', status: 'start', text: '进度报告' }
  push({ messages: [user, ...batch, thought, comment, { ...comment, id: 'final', text: '最终回复' }] })
  check(!progress.offsetHeight && Array.from(document.querySelectorAll('#messages .message:not(.user) > .body'),
    el => el.textContent).join('|') === '进度报告|最终回复', 'commentary merged with final answer or stale preview')
  check(!query('#messages .message > strong'), 'unexpected CLI headings on adjacent replies')
  push({ messages: [user, comment, { ...comment, id: 'final', provider: 'codex', turnId: 'next', text: '接手工作' }] })
  check(!/agy|Codex/.test(get('messages').textContent), 'provider switch added CLI headings')
  push({ status: 'completed', messages: [user, ...batch, thought] })
  check(!progress.offsetHeight, 'completed turn retained live preview')
  const completedTurns = { t: { startedAt: '2026-12-15T01:00:00Z', completedAt: '2026-12-15T01:02:06Z' } }
  const finalAnswer = { ...comment, id: 'final', text: '最终回复' }
  const initial = { ...user, turnId: 't' }
  const longProgress = { ...comment, phase: 'commentary', text: '进度报告\n\n'.repeat(36) }
  push({ status: 'running', historyTruncated: false, messages: [initial, ...batch, thought, longProgress, finalAnswer] })
  const finalRow = get('messages').lastElementChild
  check(!query('.turn-fold-toggle') && get('messages').textContent.includes('进度报告'), 'folded before completion')
  push({ status: 'completed', completedTurns })
  const fold = query('.turn-fold-toggle')
  check(fold?.textContent === '工作了 2 分 6 秒' && fold.getAttribute('aria-expanded') === 'false' &&
    !query('.work-toggle') && !get('messages').textContent.includes('进度报告') &&
    get('messages').lastElementChild === finalRow && finalRow.textContent === '最终回复', 'wrong collapsed rows')
  const foldTop = fold.getBoundingClientRect().top
  fold.click()
  check(fold.getAttribute('aria-expanded') === 'true' && query('.work-toggle') &&
    get('messages').textContent.includes('进度报告') && Math.abs(fold.getBoundingClientRect().top - foldTop) < 2,
    'expansion lost the anchor or intermediate output')
  push()
  check(query('.work-toggle') && finalRow.isConnected, 'snapshot reset a manually expanded turn')
  fold.click()
  check(!query('.work-toggle') && !get('messages').textContent.includes('进度报告'), 'could not collapse again')
  const compressionItem = { ...thought, id:'compressionItem', title:'压缩上下文', kind:'compaction', text:'保留任务目标', status:'completed' }
  push({ messages:[initial, ...batch, compressionItem, longProgress, finalAnswer] })
  check(query('.compaction')?.textContent.includes('上下文已压缩') && !query('.work-toggle') &&
    finalRow.isConnected, 'compaction disappeared into folded work')
  query('.compaction summary').click()
  check(query('.compaction details').open && query('.compaction details').textContent.includes('保留任务目标'), 'summary lost')
  push({ messages:[initial, ...batch, { ...compressionItem, kind:'tool', provider:'codex', text:'' }, finalAnswer] })
  check(query('.compaction details').hidden, 'old compaction item not recognized')
  const steer = { ...initial, id: 'steer', text: '追加要求', steeredAt: '2026-12-15T01:00:30Z' }
  push({ messages: [initial, ...batch, steer, comment, thought, finalAnswer] })
  const segment = document.querySelectorAll('.turn-fold-toggle')[1]
  check(segment?.textContent === '继续工作了 1 分 36 秒' && segment.closest('.message').previousSibling.textContent === steer.text,
    'steer and elapsed time misplaced')
  segment.click()
  check(fold.getAttribute('aria-expanded') === 'false' && !query('.grouped') && query('[data-kind="reasoning"]') &&
    get('messages').textContent.includes('进度报告') && finalRow.isConnected, 'steer folds are not independent')
  push({ completedTurns: {}, messages: [user, plan, read, command] })
  const toggle = query('#messages .grouped button')
  check(toggle.textContent.includes(command.summary) && toggle.getAttribute('aria-expanded') === 'false', 'live group preview')
  check(query('.work-plan .done') && query('.work-plan .current') && query('.work-plan .todo'), 'plan states')
  toggle.click()
  check(toggle.getAttribute('aria-expanded') === 'true' && query('.step .read'), 'missing tool icon')
  query('[data-kind="read"] summary').click()
  check(!query('.work-detail img,.work-detail button') && query('.work-detail samp').textContent === injection, 'unsafe tool output')
  const log = query('details[data-kind="command"]')
  log.querySelector('summary').click()
  check(log.querySelector('code').textContent === command.summary && log.querySelector('samp').textContent === command.text, 'missing command/output')
  command.text += '\n第二行'.repeat(100)
  push()
  const scroller = log.querySelector('pre')
  check(scroller.scrollTop > 0, 'live command did not follow the last line')
  scroller.scrollTop = 45
  command.text += '\n最后一行'
  Object.assign(command, { status: 'completed', exitCode: 0, durationMs: 1234 })
  push()
  check(log === query('details[data-kind="command"]') && log.open && Math.abs(log.querySelector('pre').scrollTop - 45) < 2,
    'lost reading position on completion')
  check(log.textContent.includes('1.2 s') && log.textContent.includes('退出码 0') &&
    toggle.textContent.includes('执行 1 条命令'), 'missing result summary')
  choose(0)
  remembered('p', 'b')
  choose(1)
  remembered('p', 'a')
  check(query('.grouped button').getAttribute('aria-expanded') === 'true' && query('details[data-kind="command"]').open,
    'lost activity disclosure state')
  const failed = { ...command, status: 'failed', exitCode: 2 }
  const old = { id: 'legacy', role: 'step', title: '旧版步骤', text: '', status: 'completed' }
  const edit = operation('edit', 'edit', '文件修改', '目录/记录.txt', changes.text)
  push({ messages: [user, old, failed, edit, { ...changes, turnId: 't' }], status: 'completed' })
  check(!query('.activity .step[data-kind="tool"] summary'), 'empty disclosure')
  check(query('[data-status="failed"] .error') && query('[data-status="failed"]').textContent.includes('退出码 2'), 'failed step')
  check(!query('#messages .change') && !get('layouts').hidden, 'repeated edit or missing review')
  query('[data-kind="edit"] summary').click()
  check(query('[data-kind="edit"] .patch .added'), 'edit detail')
  push({ messages: [user, edit, { ...changes, turnId: 't', text: changes.text + '\n+再加一行' }] })
  check(!query('.change').open && query('.change .plus').textContent === '+2' && query('.change .minus').textContent === '−1', 'file totals')
  const long = operation('long', 'search', '搜索', '搜索词'.repeat(200), null)
  push({ messages: [user, long, changes] })
  check(!window.calls.length && get('feed').scrollWidth <= get('feed').clientWidth, 'eager log read or horizontal overflow')
  query('[data-kind="search"] summary').click()
  const output = next('stepOutput')
  check(output.threadId === 'a' && output.messageId === 'long', 'output request context')
  window.receiveWork({ requestId: output.requestId, ok: true, text: '远端日志' })
  await Promise.resolve()
  check(query('.work-detail samp')?.textContent === '远端日志', 'missing remote output')
  const history = ['联系子智能体', '等待子智能体', '子智能体完成'].map((title, index) => ({
    ...operation('child-' + index, 'agent', title, index === 1 ? '' : '/root/helper', '重复回复'), role: 'agent', agentHistory: true,
  }))
  push({ messages: [user, operation('empty', undefined, '分析', '', ''), ...history, { ...replyText, text: '已委派' }] })
  const agentPane = get('agentPane'), childFeed = get('agentFeed'), group = () => query('.agent-group > button')
  const answerChild = async (request, agents) => {
    window.receiveWork({ requestId: request.requestId, ok: !!agents, agents })
    await Promise.resolve()
  }
  const agentData = (name, text) => ({ name, status: 'completed', messages: [
    { id: '0', role: 'user', text: '委派内容' }, { ...command, id: '1', status: 'completed' },
    { id: '2', role: 'assistant', text },
  ] })
  check(group() && !window.calls.length && !query('.step') && document.querySelectorAll('.agent-link').length === 1 &&
    !/分析|重复回复|等待子智能体|联系子智能体/.test(get('messages').textContent), 'agent rendered as steps')
  group().click()
  const childRead = next('agentThread')
  check(childRead.messageId === 'child-0' && !agentPane.hidden && agentPane.textContent.includes('正在读取'), 'open single child')
  check(alignedHeader('#agentPane'), 'child pane added a second title bar')
  checkMessageEdges('agent pane')
  await answerChild(childRead, null)
  check(!get('retryAgent').hidden, 'missing retry feedback')
  get('retryAgent').click()
  await answerChild(next('agentThread'), [agentData('helper', injection)])
  check(!query('#agentFeed .message > strong'), 'unexpected child reply heading')
  check(!agentPane.querySelector('img, textarea, input, [contenteditable], .composer') &&
    childFeed.textContent.includes('允许') && !childFeed.textContent.includes('onerror') && childFeed.textContent.includes('委派内容') &&
    agentPane.textContent.includes('只读') && !get('messages').textContent.includes(injection), 'unsafe or editable child reply')
  check(agentPane.getBoundingClientRect().right <= window.innerWidth && agentPane.clientWidth > 275 &&
    agentPane.scrollWidth <= agentPane.clientWidth && childFeed.scrollWidth <= childFeed.clientWidth, 'child layout overflow')
  query('#agentFeed .step summary').click()
  check(query('#agentFeed .step[open] samp')?.textContent === command.text, 'missing child tool output')
  key(get('closeAgent'), 'Escape')
  check(agentPane.hidden && document.activeElement === group(), 'restore parent focus')
  group().click()
  check(!agentPane.hidden && childFeed.textContent.includes('允许') && !childFeed.textContent.includes('onerror') && !window.calls.length, 'reopened history queried twice')
  get('closeAgent').click()
  const childA = { id: 'a1', role: 'agent', title: '检查代码', status: 'running', provider: 'codex', turnId: 't', agentRevision: 1 }
  const childB = { ...childA, id: 'b1', title: '运行测试', status: 'completed' }
  push({ messages: [user, childA, childB] })
  group().click()
  const links = () => document.querySelectorAll('.agent-list .agent-link')
  check(group().getAttribute('aria-expanded') === 'true' && links().length === 2 &&
    agentPane.hidden && !window.calls.length, 'agent disclosure fetched output or opened prematurely')
  links()[0].click()
  const staleChild = next('agentThread')
  links()[1].click()
  const childBRead = next('agentThread')
  check(staleChild.messageId === childA.id && childBRead.messageId === childB.id, 'wrong child binding')
  await answerChild(childBRead, [agentData(childB.title, '**B 的回复**')])
  await answerChild(staleChild, [agentData(childA.title, 'A 的回复')])
  check(childFeed.querySelector('.chat-markdown strong')?.textContent === 'B 的回复' &&
    !childFeed.textContent.includes('A 的回复'), 'child markdown or late child result replaced selection')
  links()[0].click()
  await answerChild(next('agentThread'), [{ name: childA.title, status: 'running', messages: [] }])
  check(agentPane.textContent.includes('等待子智能体消息'), 'missing in-progress hint')
  push({ messages: [user, { ...childA, agentRevision: 2, status: 'completed' }, childB] })
  await answerChild(next('agentThread'), [agentData(childA.title, 'A 已完成')])
  check(childFeed.textContent.includes('A 已完成') && !childFeed.textContent.includes('B 的回复'), 'live child updates')
  get('closeAgent').click()
  check(agentPane.hidden && !window.calls.length, 'agent close')
  push({ messages: [user, ...history] })
  group().click()
  await answerChild(next('agentThread'), [agentData('旧任务一', '旧结果一'), agentData('旧任务二', '旧结果二')])
  check(agentPane.hidden && links().length === 2, 'legacy children did not resolve to list')
  links()[1].click()
  check(childFeed.textContent.includes('旧结果二') && !window.calls.length, 'wrong cached history')
  push({ messages: [user, replyText, changes, step] })
  const options = [{ id: 'once', label: '允许本次' }, { id: 'deny', label: '拒绝' }]
  push({ status: 'waiting', approvals: ['a1', 'a2'].map(id => ({ id, title: '确认改动',
    detail: id === 'a1' ? changes.text : injection, options })) })
  check(!query('#approvals img') && document.querySelectorAll('#approvals button').length === 4, 'unsafe approval content')
  check(query('#approvals .added') && query('#approvals .removed'), 'proposed diff missing')
  key(document.body, '3')
  check(get('changes').textContent.includes('待确认'), 'proposed review missing')
  get('return').click()
  const stale = query('#approvals button')
  stale.click()
  const answer = next('answer')
  check(answer.turnId === 't' && answer.approvalId === 'a1' && answer.optionId === 'once', 'wrong approval identity')
  push({ status: 'running', approvals: [] })
  reply(answer)
  stale.click()
  get('cancel').click()
  const cancel = next('cancel')
  check(cancel.turnId === 't', 'missed cancellation')
  push({ status: 'unknown', draft: '继续' })
  reply(cancel)
  check(!get('remove').disabled && !get('send').disabled, 'unknown result lock')
  window.receiveWork({ type: 'disconnected' })
  check(!get('reconnect').hidden && get('send').disabled, 'disconnected controls')
  check(document.documentElement.scrollWidth === innerWidth, 'page overflow')

  // Reconnect to an empty store, then exercise a first project as a user would.
  state.projects = []
  state.threads = []
  state.providers = { codex: { available: false, checking: true, modelsStatus: 'idle' },
    agy: { available: false, checking: true, modelsStatus: 'idle' } }
  state.revision++
  get('reconnect').click()
  reply(next('snapshot'))
  remembered(null, null)
  const sidebar = () => {
    if (narrow && get('menu').getAttribute('aria-expanded') !== 'true') get('menu').click()
  }
  const type = text => {
    draft.value = text
    draft.dispatchEvent(new Event('input'))
  }
  const checkBlank = () => {
    check(document.body.classList.contains('draft-mode'), 'not in draft mode')
    check(document.activeElement === draft && !draft.value && !draft.disabled, 'empty composer did not receive focus')
    check(!get('createThread') && !window.calls.length, 'empty draft created a thread')
  }
  function persistDraft() {
    const save = next('saveSessionDraft')
    check(save.projectId === 'new-project', 'saved draft in wrong project')
    check(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(save.threadId), 'draft id must pass the native bridge')
    let item = state.threads.find(thread => thread.id === save.threadId)
    if (!item) {
      item = { id: save.threadId, projectId: save.projectId, status: 'idle', isDraft: true, messages: [], turnId: null }
      state.threads.unshift(item)
    }
    check(item.isDraft, 'session save overwrote sent history')
    Object.assign(item, { title: save.draft, draft: save.draft, provider: save.provider,
      model: save.model ?? (item.provider === save.provider ? item.model : ''),
      effort: save.effort ?? (item.provider === save.provider ? item.effort : '') })
    state.revision++
    reply(save, { threadId: item.id })
    return item
  }
  sidebar()
  get('choose').click()
  const pick = next('chooseProject')
  state.projects.push({ id: 'new-project', name: '新项目', path: '/工作/新项目' })
  state.revision++
  reply(pick, { projectId: 'new-project' })
  remembered('new-project', null)
  checkBlank()
  const viewport = get('conversation').getBoundingClientRect()
  const card = draft.closest('.cf-card').getBoundingClientRect()
  const offset = Math.abs((card.top + card.bottom) - (viewport.top + viewport.bottom)) / 2
  check(card.width > 260 && card.height > 0 && offset < viewport.height * 0.2, 'draft is not centered')
  check(card.left >= viewport.left && card.right <= viewport.right && card.bottom <= viewport.bottom, 'draft is clipped')
  check(document.documentElement.scrollWidth === innerWidth, 'project composer overflows page')
  check(!query('.thread') && !query('.draft-row'), 'empty composer leaked to sidebar')
  const trigger = get('modelPicker'), search = get('modelSearch'), menu = get('modelMenu')
  const tab = cli => query('#modelGroups [data-cli="' + cli + '"]')
  const option = (cli, model) => query('#modelList [data-provider="' + cli + '"][data-model="' + model + '"]')
  const filter = text => { search.value = text; search.dispatchEvent(new Event('input')) }
  const openPicker = () => {
    trigger.click()
    const rect = menu.getBoundingClientRect()
    check(!menu.hidden && document.activeElement === search, 'model search did not focus')
    check(rect.top >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth && rect.height > 100, 'model menu clipped')
  }
  openPicker()
  check(!window.calls.length && get('modelList').textContent.includes('验证'), 'loaded CLI before signature verification')
  Object.assign(state.providers.codex, { available: true, checking: false })
  Object.assign(state.providers.agy, { available: true, checking: false })
  push()
  const loading = next('loadModels')
  state.providers.codex.modelsStatus = state.providers.agy.modelsStatus = 'loading'
  reply(loading)
  check(get('refreshModels').disabled && get('modelList').textContent.includes('正在读取'), 'missing loading state')
  state.providers.codex = { available: true, modelsStatus: 'ready', models: [
    { id: 'codex/pro', name: '专业模型', isDefault: true, efforts: ['low', 'medium', 'high', 'xhigh', 'ultra'], defaultEffort: 'medium' },
    { id: 'codex/fast', name: '<img onerror=alert(1)>' },
  ] }
  push()
  check(!query('#modelList img') && option('codex', 'codex/pro').offsetWidth > 0, 'unsafe or missing Codex row')
  tab('agy').click()
  check(tab('agy').getAttribute('aria-pressed') === 'true' && trigger.dataset.provider === 'codex', 'browsing changed the draft')
  filter('专业')
  check(get('modelGroups').hidden && option('codex', 'codex/pro').offsetWidth > 0, 'search did not cross CLI groups')
  state.providers.agy = { available: true, modelsStatus: 'ready', models: [
    { id: 'agy-a', name: '轻量模型' }, { id: 'agy-b', name: '专业模型' },
    ...['high', 'xhigh', 'medium', 'low'].map(effort => ({ id: 'neon-' + effort, name: 'Neon (' + effort + ')',
      familyName: 'Neon', familyId: 'neon', effort })),
  ] }
  push()
  check(search.value === '专业' && document.activeElement === search && !!option('agy', 'agy-b'), 'push reset model search')
  filter('no-results')
  check(!query('.model-row') && get('modelList').textContent.includes('没有匹配'), 'missing empty search state')
  key(search, 'Escape')
  check(menu.hidden && document.activeElement === draft && !window.calls.length, 'dismissal changed selection')
  Object.assign(state.providers.codex, { available: false, checking: true })
  push()
  openPicker()
  check(!window.calls.length && option('codex', 'codex/pro').offsetWidth, 'cached list blocked on signature validation')
  Object.assign(state.providers.codex, { available: true, checking: false })
  push()
  check(!window.calls.length, 'warm menu issued unnecessary refresh')
  get('refreshModels').click()
  reply(next('refreshModels'))
  key(search, 'Escape')
  const level = id => query('#effortList [data-effort="' + id + '"]')
  openPicker()
  key(search, 'ArrowDown')
  key(search, 'ArrowRight')
  check(!menu.hidden && document.activeElement === level('medium') && trigger.dataset.effort === 'medium', 'model did not focus default effort')
  check(get('effortModel').textContent === '专业模型' && level('medium').getAttribute('aria-checked') === 'true', 'wrong effort column')
  key(level('medium'), 'ArrowDown')
  check(document.activeElement === level('high') && trigger.dataset.effort === 'medium', 'navigation changed effort')
  level('high').click()
  check(!menu.hidden && trigger.dataset.effort === 'high' && query('#effortGlyph .filled'), 'missing effort scale')
  check(get('effortGlyph').querySelectorAll('.filled').length === 3, 'wrong effort scale')
  key(level('high'), 'u')
  check(document.activeElement === level('ultra'), 'effort typeahead failed')
  level('ultra').click()
  check(trigger.textContent.includes('Ultra') && !get('effortGlyph').childElementCount, 'special effort lost label')
  key(level('ultra'), 'ArrowLeft')
  check(document.activeElement === search, 'left did not return to search')
  key(search, 'ArrowLeft')
  key(tab('codex'), 'ArrowDown')
  check(document.activeElement === tab('agy'), 'left rail keyboard navigation failed')
  key(tab('agy'), 'ArrowRight')
  check(query('#modelList [data-model="neon-high"]') && !option('agy', 'neon-low'), 'duplicated agy model')
  option('agy', 'neon-high').click()
  check(get('effortList').firstElementChild === level('low') && !level('ultra'), 'mixed provider efforts')
  level('xhigh').click()
  check(trigger.dataset.model === 'neon-xhigh' && trigger.dataset.effort === 'xhigh' && get('modelLabel').textContent === 'Neon', 'wrong agy invocation ID')
  push()
  check(document.activeElement === level('xhigh') && !menu.hidden, 'snapshot interrupted level selection')
  option('agy', 'agy-b').click()
  check(!query('#effortList button') && !trigger.dataset.effort, 'unadjustable model inherited levels')
  tab('codex').click()
  option('codex', '').click()
  key(search, 'Escape')
  check(!window.calls.length && !trigger.dataset.effort && !trigger.dataset.model, 'empty selection created history or retained effort')
  type('交给 agy 整理')
  openPicker()
  tab('agy').click()
  check(option('agy', 'agy-a').offsetWidth && !option('codex', 'codex/pro').offsetWidth, 'models were not grouped')
  key(search, 'ArrowDown')
  key(search, 'Enter')
  key(search, 'Escape')
  check(trigger.dataset.provider === 'agy' && trigger.dataset.model === 'agy-a' && trigger.textContent.includes('轻量模型'), 'wrong model choice')
  check(draft.value === '交给 agy 整理', 'switching provider erased draft')
  check(key(draft, 'Enter', { shiftKey: true }), 'Shift+Enter blocked the default line break')
  key(draft, 'Enter', { repeat: true })
  draft.dispatchEvent(new CompositionEvent('compositionstart'))
  key(draft, 'Enter')
  draft.dispatchEvent(new CompositionEvent('compositionend'))
  check(!window.calls.length, 'Shift+Enter, repeat or IME triggered send')
  key(draft, 'Enter')
  const firstDraft = persistDraft()
  remembered('new-project', firstDraft.id)
  check(firstDraft.provider === 'agy' && firstDraft.model === 'agy-a' && firstDraft.draft === '交给 agy 整理', 'wrong provider or first prompt')
  const submit = next('startTurn')
  check(submit.threadId === firstDraft.id && submit.draft === firstDraft.draft, 'first send lost draft identity')
  check(!query('.thread:not(.draft-row)'), 'unaccepted draft appears in sent history')
  window.receiveWork({ requestId: submit.requestId, ok: false, cancelled: true })
  check(draft.value === submit.draft && document.body.classList.contains('draft-mode'), 'cancelled send lost draft')
  key(draft, 'Enter')
  const accepted = next('startTurn')
  check(accepted.threadId === firstDraft.id && accepted.draft === submit.draft, 'resend switched thread')
  Object.assign(firstDraft, {
    isDraft: false, draft: '', turnId: 'first', status: 'completed',
    lastProvider: 'agy', messages: [{ id: 'first-user', role: 'user', text: accepted.draft },
      { id: 'first-answer', role: 'assistant', provider: 'agy', text: '已整理' }],
  })
  state.revision++
  reply(accepted, { threadId: firstDraft.id, turnId: firstDraft.turnId })
  check(!document.body.classList.contains('draft-mode') && !draft.value, 'accepted draft did not enter conversation')
  check(query('.thread')?.textContent.includes(accepted.draft) && !query('.draft-row'), 'draft was not promoted in place')
  check(get('messages').textContent.includes(accepted.draft), 'first user message missing')
  firstDraft.messages.push({ ...changes, id: 'review-change' })
  push()
  if (!stacked) key(document.body, '2')
  openPicker()
  check(!tab('codex').disabled && option('codex', 'codex/pro'), 'sent session cannot cross providers')
  filter('专业')
  check(option('codex', 'codex/pro') && option('agy', 'agy-b'), 'could not search both CLIs after first turn')
  option('codex', 'codex/pro').click()
  check(trigger.dataset.provider === 'codex' && !get('handoff').hidden, 'missing switch notice')
  check(!query('#messages .message > strong') && get('messages').textContent.includes('已整理'),
    'pending switch changed the historical reply')
  filter('')
  tab('agy').click()
  option('agy', 'agy-a').click()
  check(get('handoff').hidden && !window.calls.length, 'browsing or reverting sent a request')
  check(option('agy', 'agy-a').getAttribute('aria-selected') === 'true', 'sent model not marked')
  option('agy', 'neon-high').click()
  level('medium').click()
  key(level('medium'), '3')
  check(!get('conversation').hidden, 'effort key triggered full review')
  key(level('medium'), 'Escape')
  check(get('review').hidden === stacked, 'closing the menu also closed split review')
  check(trigger.dataset.model === 'neon-medium' && get('draft').value === '', 'could not change same-provider effort')
  key(draft, 's', { metaKey: true })
  const updated = next('saveDraft')
  check(updated.model === 'neon-medium' && !updated.effort, 'full agy model ID was not saved to sent thread')
  firstDraft.model = updated.model
  reply(updated)
  if (!stacked) get('return').click()

  sidebar()
  get('new').click()
  checkBlank()
  get('quickNew').click()
  checkBlank()
  key(draft, 'n', { metaKey: true })
  checkBlank()
  check(trigger.dataset.effort === 'medium', 'new draft did not reuse agy effort')
  const shortHeight = draft.offsetHeight
  type('长任务\n'.repeat(20))
  check(draft.offsetHeight > shortHeight && get('send').getBoundingClientRect().bottom <= innerHeight, 'draft did not grow within viewport')
  type('未发送的第二份草稿')
  check(draft.offsetHeight === shortHeight && get('save').hidden, 'short draft did not contract or showed redundant save button')
  key(draft, 'n', { metaKey: true })
  const parked = persistDraft()
  check(parked.id !== firstDraft.id && parked.draft === '未发送的第二份草稿', 'new draft replaced first session')
  checkBlank()
  sidebar()
  const parkedRow = query('.draft-row')
  check(parkedRow?.textContent.includes(parked.draft), 'parked draft missing from sidebar')
  parkedRow.click()
  check(draft.value === parked.draft, 'could not resume parked draft')
  state.projects.push({ id: 'another', name: '另一份工作', path: '/工作/另一份工作' })
  push()
  const picker = get('draftProject')
  check(picker.value === parked.projectId && !picker.disabled, 'draft project selection unavailable')
  const projectButton = query('.project-picker .cf-dropdown-trigger')
  check(projectButton?.offsetWidth && projectButton.contains(get('projectName')), 'native draft project selection')
  projectButton.click()
  const projectMenu = get(projectButton.getAttribute('aria-controls'))
  Array.from(projectMenu.querySelectorAll('[role=option]')).find(b => b.textContent === '另一份工作').click()
  const move = next('moveSessionDraft')
  check(move.threadId === parked.id && move.projectId === parked.projectId && move.targetProjectId === 'another', 'move lost scope')
  parked.projectId = move.targetProjectId
  state.revision++
  reply(move, { threadId: parked.id, projectId: parked.projectId })
  check(picker.value === 'another' && draft.value === parked.draft, 'moving a draft lost its text or project')
  sidebar()
  get('choose').click()
  check(!get('projectScope').hidden && !query('.project'), 'project scope should open outside the flat list')
  get('findProject').value = '新项目'
  get('findProject').dispatchEvent(new Event('input'))
  check(document.querySelectorAll('.project-new').length === 1, 'project search failed')
  query('.project-new').click()
  checkBlank()
  check(picker.value === firstDraft.projectId, 'project button opened a draft in the wrong folder')
  check(document.querySelectorAll('.draft-row').length === 1, 'project new lost or duplicated parked draft')

  // Availability is per provider. Refresh must preserve the draft without sending it.
  state.providers.agy = { available: false, reason: '执行器未启用' }
  push()
  openPicker()
  tab('agy').click()
  option('agy', '').click()
  key(search, 'Escape')
  type('使用本机已有的登录状态')
  check(get('send').disabled && !get('readiness').hidden && get('reason').textContent === '执行器未启用', 'disabled CLI offered send')
  get('retry').click()
  const saved = persistDraft()
  state.providers.agy = { available: true }
  reply(next('snapshot'))
  check(!get('send').disabled && !window.calls.length && draft.value === saved.draft, 'refresh lost or sent the draft')
  check(get('readiness').hidden && !get('login') && get('send').getBoundingClientRect().bottom <= innerHeight, 'local CLI cannot send')
  get('send').click()
  const work = next('startTurn')
  check(work.threadId === saved.id && !window.calls.length, 'saved draft required extra preparation or changed threads')
  Object.assign(saved, { isDraft: false, status: 'failed', draft: '', turnId: 'expired',
    canRetry: true, error: '请在本机 agy 中重新登录。', messages: [{ id: 'prompt', role: 'user', text: work.draft }] })
  state.revision++
  reply(work)
  check(!get('attention').hidden && get('turnError').textContent === saved.error, 'missing CLI authentication error')
  type('重新发送')
  check(!get('send').disabled && !window.calls.length && get('readiness').hidden, 'stale session login gate or automatic retry')

  const retryTurn = get('retryTurn')
  check(!retryTurn.hidden && !retryTurn.disabled && retryTurn.offsetWidth > 0, 'retry available on failed turn')
  retryTurn.click()
  retryTurn.click()
  const keep = next('saveDraft')
  saved.draft = keep.draft
  state.revision++
  reply(keep)
  const retried = next('retryTurn')
  check(retried.threadId === saved.id && retried.turnId === 'expired' && !('draft' in retried) && !window.calls.length,
    'only the failed turn is retried once')
  Object.assign(saved, { status: 'completed', canRetry: false, error: '', turnId: 'retried' })
  state.revision++
  reply(retried)
  check(draft.value === '重新发送' && retryTurn.hidden && get('attention').hidden, 'retry preserved next draft')

  // An ACP executor warning can arrive as a completed reply, with no error field.
  const warning = '⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found'
  saved.messages.push({ id: 'warning', turnId: 'retried', role: 'assistant', text: warning })
  Object.assign(saved, { canRetry: true, retrySuggested: 1 })
  push()
  const inline = document.querySelector('.response-actions .retry-reply')
  check(inline?.offsetWidth && !inline.disabled && inline.textContent.includes('重试'), 'missing retry at agy warning')
  inline.click()
  inline.click()
  retryTurn.click()
  const resend = next('retryTurn')
  check(resend.threadId === saved.id && resend.turnId === 'retried' && !window.calls.length, 'one retry for the warning')
  Object.assign(saved, { canRetry: false, retrySuggested: 0, turnId: 'done' })
  state.revision++
  reply(resend)
  check(!document.querySelector('.retry-reply') && draft.value === '重新发送', 'obsolete warning retry or lost draft')
  saved.messages.pop()

  // A Git-enabled host reports refs separately from work snapshots. The
  // branch popup has a different meaning for an unsent new worktree.
  check(get('branchToolbar').hidden, 'Git toolbar leaked into a plain folder')
  type('')
  const treePath = '/工作/工作树/审阅'
  Object.assign(firstDraft, { worktreePath: treePath, branch: 'topic/review' })
  const repo = {
    isRepo: true, currentBranch: 'develop', defaultBranch: 'main', hasRemote: true,
    refs: [
      { name: 'develop', isRemote: false, current: true, worktreePath: '/工作/新项目' },
      { name: 'main', isRemote: false, isDefault: true },
      { name: 'topic/review', isRemote: false, worktreePath: treePath },
      { name: 'origin/fix', isRemote: true },
      { name: '<img/src=x>' },
    ],
    worktrees: [{ path: treePath, branch: 'topic/review' }],
  }
  const refsReply = () => {
    const cmd = next('loadRefs')
    check(cmd.projectId === 'new-project' && !cmd.path, 'unscoped Git query')
    window.receiveWork({ ok: true, requestId: cmd.requestId, git: structuredClone(repo) })
  }
  const drainRefs = () => { while (window.calls[0]?.type === 'loadRefs') refsReply() }
  const workspacePicker = get('workspacePicker'), branchPicker = get('branchPicker')
  const mode = value => query('#workspaceMenu [data-mode="' + value + '"]')
  const branchSearch = get('branchSearch')
  const ref = value => query('#branchList [data-ref="' + value + '"]')
  const chooseRefs = () => {
    branchPicker.click()
    drainRefs()
    const rect = get('branchMenu').getBoundingClientRect()
    check(!get('branchMenu').hidden && document.activeElement === branchSearch &&
      rect.top >= 0 && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight, 'branch picker clipped')
    check(!query('#branchList img') && get('branchList').textContent.includes('<img/src=x>'), 'branch markup execution')
  }
  const searchRef = value => { branchSearch.value = value; branchSearch.dispatchEvent(new Event('input')) }
  state.supportsWorktrees = true
  push()
  await Promise.resolve()
  refsReply()
  check(!workspacePicker.disabled && !branchPicker.disabled && branchPicker.textContent.includes('develop'), 'wrong started checkout controls')
  check(query('.worktree-indicator')?.title.includes('topic/review'), 'sidebar lost worktree indicator')
  key(draft, 'n', { metaKey: true })
  check(get('newThreadPicker').open && !window.calls.length, 'multi-project shortcut must await a choice')
  key(get('threadProjectSearch'), 'Enter')
  const clearAfterRetry = next('saveDraft')
  saved.draft = clearAfterRetry.draft
  state.revision++
  reply(clearAfterRetry)
  await Promise.resolve()
  drainRefs()
  check(!workspacePicker.disabled && workspacePicker.textContent.includes('当前工作副本'), 'missing workspace choice')
  key(draft, 'x', { metaKey: true, shiftKey: true })
  drainRefs()
  key(mode('local'), 'ArrowDown')
  check(document.activeElement === mode('worktree'), 'workspace menu keyboard navigation')
  key(mode('worktree'), 'Escape')
  check(get('workspaceMenu').hidden && document.activeElement === workspacePicker, 'workspace menu did not restore focus')
  type('测试新工作树')
  workspacePicker.click()
  drainRefs()
  check(!get('workspaceMenu').hidden && !mode('previous').hidden && mode('previous').textContent.includes('topic/review'),
    'previous worktree missing')
  mode('worktree').click()
  const worktreeDraft = persistDraft()
  const setTree = next('setWorkspace')
  check(setTree.threadId === worktreeDraft.id && setTree.envMode === 'worktree' && setTree.branch === 'main',
    'new worktree should start from default branch')
  const acceptScope = (cmd, changes) => {
    Object.assign(worktreeDraft, changes)
    state.revision++
    reply(cmd)
    drainRefs()
  }
  acceptScope(setTree, { envMode: 'worktree', branch: 'main', startFromOrigin: true })
  check(branchPicker.textContent.includes('基于 main（远程）') && draft.value === '测试新工作树', 'base or draft missing')
  chooseRefs()
  check(!get('originOption').hidden && get('startFromOrigin').checked, 'missing remote toggle')
  get('startFromOrigin').click()
  const localBase = next('setWorkspace')
  check(!localBase.startFromOrigin && localBase.branch === 'main', 'remote toggle changed branch')
  acceptScope(localBase, { startFromOrigin: false })
  check(!get('branchMenu').hidden && !branchPicker.textContent.includes('（远程）'), 'toggle dismissed branch menu or kept remote label')
  searchRef('topic')
  check(ref('topic/review') && !ref('main') && !query('#branchList [data-create]'), 'unexpected worktree base creation')
  key(branchSearch, 'Enter', { isComposing: true })
  check(!window.calls.length, 'IME enter checked out a branch')
  key(branchSearch, 'Enter')
  const base = next('setWorkspace')
  check(base.branch === 'topic/review' && base.envMode === 'worktree' && !base.previousThreadId, 'base was checked out')
  acceptScope(base, { branch: base.branch })
  key(draft, 'l', { metaKey: true, shiftKey: true })
  const reuse = next('setWorkspace')
  check(reuse.previousThreadId === firstDraft.id && !reuse.worktreePath, 'previous worktree must be selected by thread')
  acceptScope(reuse, { envMode: 'local', worktreePath: treePath, branch: 'topic/review' })
  chooseRefs()
  check(get('originOption').hidden && ref('topic/review').textContent.includes('当前'), 'current checkout not indicated')
  searchRef('new topic')
  check(query('#branchList [data-create]')?.textContent.includes('new-topic'), 'new branch name not sanitized')
  key(branchSearch, 'Escape')
  check(get('branchMenu').hidden && !window.calls.length, 'dismissal created a branch')
  chooseRefs()
  ref('develop').click()
  const checkout = next('switchBranch')
  check(checkout.branch === 'develop' && !checkout.create && !checkout.isRemote && checkout.threadId === worktreeDraft.id,
    'wrong branch switch')
  acceptScope(checkout, { worktreePath: '', branch: 'develop' })
  chooseRefs()
  searchRef('new topic')
  key(branchSearch, 'Enter')
  const create = next('switchBranch')
  check(create.create && create.branch === 'new-topic' && !create.isRemote, 'wrong create branch command')
  repo.currentBranch = create.branch
  acceptScope(create, { branch: create.branch })
  Object.assign(worktreeDraft, { isDraft: false, status: 'starting', envMode: 'worktree', preparingWorktree: true, turnId: 'tree' })
  push()
  check(get('status').textContent.includes('准备工作树') && workspacePicker.disabled && branchPicker.disabled &&
    workspacePicker.textContent.includes('新工作树'), 'worktree setup state')
  Object.assign(worktreeDraft, { status: 'completed', envMode: 'local', preparingWorktree: false, worktreePath: treePath, worktreeUnavailable: true })
  push()
  check(get('send').disabled && get('reason').textContent.includes('工作树不可用') &&
    workspacePicker.title.includes(treePath), 'missing worktree failed open')
  branchPicker.click()
  drainRefs()
  check(ref('develop') && !ref('main') && !ref('topic/review'), 'recovery may only select another registered checkout')
  ref('develop').click()
  const recover = next('switchBranch')
  check(recover.branch === 'develop', 'explicit checkout recovery')
  acceptScope(recover, { worktreeUnavailable: false, worktreePath: '', branch: 'develop' })

  // Settings is a sheet in this same work window. Walking projects and live
  // updates do not trigger an inventory, and the current draft stays intact.
  const settings = get('settings'), dialog = get('workSettings'), all = get('selectWorktrees')
  const bulk = get('cleanWorktrees'), refresh = get('refreshWorktrees')
  const message = () => get('treeFeedback').textContent
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); drainRefs() }
  const inventory = async (worktrees, skippedProjects = 0) => {
    const call = next('listWorktrees')
    check(Object.keys(call).length === 2, 'page supplied a directory for scanning')
    window.receiveWork({ requestId: call.requestId, ok: true, worktrees, skippedProjects, maxSelection: 5 })
    await settle()
  }
  const tree = (status, count, branch = 'fix/settings') => ({
    id: crypto.randomUUID(), projectName: '资料', projectId: 'p', path: '/工作/fish-' + status, branch,
    status, threadCount: count, canClean: ['linked', 'clean'].includes(status),
  })
  const free = tree('clean', 0)
  const linked = { ...tree('linked', 1, 'topic/review'), projectName: '新项目', projectId: 'new-project', path: treePath }
  const dirty = { ...tree('dirty', 0, '<img/src=x>'), path: '/工作/t3-很久以前/' + '长目录'.repeat(60) }
  const settingsRows = [free, linked, dirty, tree('running', 1), tree('shared', 2), tree('locked', 0)]
  Object.assign(worktreeDraft, { worktreePath: treePath, branch: linked.branch })
  push()
  drainRefs()
  check(!window.calls.length && !settings.hidden, 'scanned trees before opening settings')
  type('清理后保留我的草稿')
  if (narrow) get('menu').click()
  check(settings.getBoundingClientRect().top >= get('health').getBoundingClientRect().bottom &&
    settings.getBoundingClientRect().bottom <= innerHeight, 'settings escaped sidebar footer')
  settings.click()
  check(!window.calls.length && !query('[data-panel=general]').hidden && query('[data-setting=appearance]').hidden, 'inactive appearance or eager worktree scan')
  const prefsFilter = query('.prefs-search input')
  key(get('closeSettings'), '/')
  check(document.activeElement === prefsFilter, 'settings search shortcut')
  prefsFilter.value = '插话'
  prefsFilter.dispatchEvent(new Event('input'))
  key(prefsFilter, 'Enter')
  check(!query('[data-panel=chat]').hidden && get('followUpMode').value === 'steer', 'settings keyboard search')
  query('[data-setting=worktrees]').click()
  const written = next('saveDraft')
  worktreeDraft.draft = written.draft
  reply(written)
  await settle()
  check(dialog.open && refresh.disabled && !document.body.classList.contains('show-nav'), 'settings not loading')
  await inventory(settingsRows, 1)
  key(get('closeSettings'), 'n', { metaKey: true })
  key(get('closeSettings'), 'g', { metaKey: true, shiftKey: true })
  check(!window.calls.length && get('branchMenu').hidden, 'workbench shortcuts escaped the settings dialog')
  check(dialog.contains(document.activeElement) && !refresh.disabled && bulk.disabled && message().includes('未能检查'), 'settings focus or skipped projects')
  check(dialog.scrollWidth === dialog.clientWidth && dialog.getBoundingClientRect().bottom <= innerHeight &&
    get('treeList').scrollWidth === get('treeList').clientWidth && get('treeList').clientHeight > 40 &&
    bulk.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().bottom, 'settings overflow')
  check(document.querySelectorAll('.tree-group').length === 2 && document.querySelectorAll('.tree-row button:enabled').length === 2,
    'grouping or cleanup eligibility')
  check(!query('#treeList img') && get('treeList').textContent.includes(dirty.branch), 'unsafe branch in settings')
  const firstTree = query('.tree-row')
  firstTree.querySelector('input').click()
  check(all.indeterminate && !bulk.disabled, 'single tree selection')
  firstTree.querySelector('button').click()
  const singleCleanup = next('cleanWorktrees')
  check(singleCleanup.worktreeIds.length === 1 && singleCleanup.worktreeIds[0] === free.id &&
    Object.keys(singleCleanup).length === 3 && refresh.disabled && bulk.disabled, 'cleanup should only submit ids once')
  window.receiveWork({ requestId: singleCleanup.requestId, ok: false, cancelled: true })
  await settle()
  check(!window.calls.length && all.indeterminate && !bulk.disabled && message().includes('未能检查'), 'cancellation lost selection or scanned again')
  all.click()
  check(all.checked && document.querySelectorAll('.tree-row :checked').length === 2, 'selected a protected tree')
  bulk.click()
  const removeTrees = next('cleanWorktrees')
  check(removeTrees.worktreeIds.length === 2 && removeTrees.worktreeIds.includes(linked.id) &&
    removeTrees.worktreeIds.includes(free.id), 'batch cleanup ids')
  worktreeDraft.worktreeCleaned = true
  state.revision++
  reply(removeTrees, { removed: 1, failures: [{ id: free.id, error: '工作树已变化' }] })
  await settle()
  await inventory([dirty])
  check(message().includes('已清理 1 个') && message().includes('工作树已变化') && all.disabled && bulk.disabled, 'partial cleanup result')
  refresh.click()
  window.receiveWork({ requestId: next('listWorktrees').requestId, ok: false, error: '无法读取目录。' })
  await settle()
  check(!refresh.disabled && !query('.tree-row') && get('treeList').textContent.includes('无法读取目录'), 'inventory failure')
  refresh.click()
  await inventory([])
  check(!message() && get('treeList').textContent.includes('暂无工作树'), 'empty inventory')
  key(get('closeSettings'), 'Escape')
  check(!dialog.open && document.activeElement === (narrow ? get('menu') : settings) &&
    draft.value === worktreeDraft.draft && !get('send').disabled && get('handoff').textContent.includes('原分支'),
    'leaving settings lost the draft, focus or recovery hint')
  branchPicker.click()
  drainRefs()
  check(ref('develop') && !ref('main') && !ref('topic/review'), 'cleaned tree offered an unregistered switch')
  searchRef('another-ref')
  check(!query('#branchList [data-create]'), 'cleaned tree offered in-place branch creation')
  key(branchSearch, 'Escape')
  // Real sidebar rows across projects, with interactive search, scope and lifecycle.
  sidebar()
  state.deviceName = '本机的 MacBook Pro'
  state.supportsSettlement = true
  const age = minutes => new Date(Date.now() - minutes * 60000).toISOString()
  const recent = { id: 'recent', projectId: 'another', title: '检查 <img src=x> 代码', provider: 'agy',
    usedProviders: ['agy', 'codex'], updatedAt: age(3), status: 'completed', messages: [], draft: '下一步' }
  const working = { ...recent, id: 'running', status: 'running', title: '正在整理', draft: '', startedAt: age(7) }
  const archived = Array.from({ length: 13 }, (_, i) => ({ ...recent, id: 'old-' + i, title: '归档 ' + i,
    draft: '', settledAt: age(60 + i) }))
  state.threads.unshift(recent, working, ...archived)
  push()
  const currentRow = () => query('[data-thread-id="recent"]')
  const compact = () => document.querySelectorAll('[data-section="settled"] .thread')
  const item = currentRow()
  check(!query('#projects .project') && item.children.length === 3 && item.offsetHeight === 78 &&
    item.querySelector('.thread-project').textContent === '另一份工作' &&
    item.querySelector('.thread-title').textContent === recent.title && !item.querySelector('.thread-title img') &&
    item.querySelector('time').textContent === '3 分钟' && item.querySelector('.thread-environment').textContent === state.deviceName &&
    item.querySelector('.draft-mark') && Array.from(item.querySelectorAll('img'), img => img.alt).join() === 'Codex,agy',
    'inbox should show three real metadata lines and provider history')
  check(query('[data-section="running"] time').textContent === '7 分钟' &&
    !query('[data-section="running"] .settle-thread') &&
    (query('[data-section="running"]').compareDocumentPosition(item.parentElement) & Node.DOCUMENT_POSITION_FOLLOWING),
    'running duration, unexpected settlement or ordering above idle threads')
  query('[data-group="running"]').click()
  check(!query('[data-section="running"]'), 'running collapse')
  query('[data-group="running"]').click()
  check(compact().length === 10 && compact()[0].offsetHeight === 36 && !compact()[0].querySelector('.thread-environment'),
    'settled rows must be compact and paged')
  query('.inbox-more').click()
  check(compact().length === 13 && !query('.inbox-more'), 'settled paging')
  query('[data-group="settled"]').click()
  check(!compact().length, 'settled collapse')
  const inboxSearch = get('findThread')
  inboxSearch.value = '归档 12'
  inboxSearch.dispatchEvent(new Event('input'))
  check(compact().length === 1 && !currentRow(), 'search did not include older settled records')
  key(inboxSearch, 'Escape')
  check(!inboxSearch.value && currentRow() && !compact().length && get('sidebar').offsetWidth, 'clear search')
  query('[data-group="settled"]').click()
  get('choose').click()
  query('.scope-row .scope-option').click()
  check(!currentRow() && get('choose').classList.contains('filtered'), 'project filter')
  get('choose').click()
  document.querySelectorAll('.scope-row .scope-option')[1].dispatchEvent(new MouseEvent('click', { shiftKey: true }))
  check(!get('projectScope').hidden && currentRow() && query('[aria-current]'), 'multiple projects')
  query('.scope-option').click()
  check(get('projectScope').hidden && !get('choose').classList.contains('filtered'), 'clear scope')
  const markSettled = settled => {
    currentRow().nextElementSibling.click()
    const cmd = next('setSettled')
    check(cmd.threadId === recent.id && cmd.settled === settled, 'wrong settlement target')
    recent.settledAt = settled ? age(0) : null
    state.revision++
    reply(cmd)
  }
  markSettled(true)
  check(compact()[0] === currentRow() && currentRow().offsetHeight === 36, 'manual settlement')
  markSettled(false)
  check(currentRow().offsetHeight === 78 && draft.value === worktreeDraft.draft, 'restore changed active draft')
  get('showHealth').click()
  check(!get('health').hidden && get('codexHealth').textContent.includes('Codex'), 'provider menu')
  key(get('showHealth'), 'Escape')
  check(get('health').hidden, 'provider menu escape')
  inboxSearch.value = '检查 代码'
  inboxSearch.dispatchEvent(new Event('input'))
  key(inboxSearch, 'ArrowDown')
  key(inboxSearch, 'Enter', { isComposing: true })
  check(currentRow().classList.contains('highlighted') && inboxSearch.value, 'IME selected a result')
  // This fixture runs in an offscreen WKWebView. Simulate an active work window.
  let focused = true, hidden = false
  Object.defineProperty(document, 'hasFocus', { value: () => focused })
  Object.defineProperty(document, 'hidden', { get: () => hidden })
  Object.assign(recent, { turnId: 'first', unread: true })
  push()
  const badge = () => currentRow().querySelector('.thread-stamp[data-tone="completed"]')
  check(badge()?.textContent === '完成' && badge().querySelector('svg circle') && !currentRow().querySelector('time') &&
    currentRow().querySelector('.draft-mark'), 'unread completion should replace the age without hiding the draft')
  key(inboxSearch, 'ArrowDown')
  key(inboxSearch, 'Enter')
  check(!inboxSearch.value && get('title').textContent === recent.title && draft.value === recent.draft &&
    !document.body.classList.contains('show-nav'), 'open search result')
  const confirmRead = () => {
    drainRefs()
    const receipt = next('markRead')
    check(receipt.threadId === recent.id && receipt.turnId === recent.turnId, 'wrong completion receipt')
    delete recent.unread
    state.revision++
    reply(receipt)
    check(!badge() && currentRow().querySelector('time') && draft.value === recent.draft, 'read should restore the age and preserve the draft')
  }
  confirmRead()
  focused = false
  Object.assign(recent, { turnId: 'second', unread: true })
  push()
  check(badge() && !window.calls.some(m => m.type === 'markRead'), 'inactive window consumed a completion')
  focused = hidden = true
  window.dispatchEvent(new Event('focus'))
  check(!window.calls.some(m => m.type === 'markRead'), 'hidden workbench consumed a completion')
  hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  confirmRead()
  check(!window.calls.some(m => m.type === 'markRead'), 'duplicate read acknowledgement')
  return true
})()
