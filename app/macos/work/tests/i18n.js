(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const get = id => document.getElementById(id)
  const query = selector => document.querySelector(selector)
  const channel = new MessageChannel()
  const tick = () => new Promise(resolve => { channel.port1.onmessage = resolve; channel.port2.postMessage(null) })
  check(Array.isArray(window.detailCalls), 'workDetails bridge missing')

  const original = {
    id: 'orig', title: '原始会话', projectId: 'p', provider: 'codex', status: 'completed', turnId: 't0', draft: '',
    messages: [
      { id: 'q0', role: 'user', turnId: 't0', text: '旧问题' },
      { id: 'r0', role: 'assistant', turnId: 't0', text: '旧回答' },
    ],
  }
  const active = {
    id: 'a', title: '多语言测试', projectId: 'p', provider: 'codex', status: 'completed', turnId: 't1', draft: '未发送草稿',
    forkedFrom: { threadId: 'orig', turnId: 't0' },
    completedTurns: { t1: { startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:00:05Z' } },
    messages: [
      ...original.messages,
      { id: 'q1', role: 'user', turnId: 't1', text: '请帮我检查' },
      { id: 'ag1', role: 'agent', turnId: 't1', title: 'Worker Running', status: 'running' },
      { id: 'ag2', role: 'agent', turnId: 't1', title: 'Worker Done', status: 'completed' },
      { id: 'r1', role: 'assistant', turnId: 't1', text: '检查已完成' },
    ],
  }
  const state = {
    revision: 1,
    locale: 'zh-CN',
    resolvedLocale: 'zh-CN',
    details: true,
    noticeEnabled: false,
    followUpMode: 'steer',
    projects: [{ id: 'p', name: '项目', path: '/tmp/i18n-test' }],
    threads: [active, original],
    providers: { codex: { available: true, name: 'Codex', models: [] } },
  }

  const seen = []
  function answer() {
    for (const msg of window.calls.splice(0)) {
      seen.push(msg)
      if (msg.type === 'snapshot') {
        window.receiveWork({ requestId: msg.requestId, ok: true, state: structuredClone(state) })
      } else if (msg.type === 'threadDetails') {
        const data = msg.input.action === 'shortcuts' ? { scripts: [] }
          : msg.input.action === 'info' ? { cwd: '/tmp/i18n-test', scripts: [] }
          : { jobs: [], servers: [] }
        window.receiveWork({ requestId: msg.requestId, ok: true, data })
      } else if (msg.type === 'historyIndex') {
        window.receiveWork({ requestId: msg.requestId, ok: true, items: [] })
      } else if (msg.type === 'loadRefs') {
        window.receiveWork({ requestId: msg.requestId, ok: true, git: { isRepo: false, refs: [], worktrees: [] } })
      } else if (msg.type === 'setLocale') {
        state.revision++
        state.locale = msg.locale
        state.resolvedLocale = msg.locale === 'en' ? 'en' : 'zh-CN'
        window.receiveWork({ requestId: msg.requestId, ok: true, state: structuredClone(state) })
      }
    }
  }
  async function settle() {
    for (let i = 0; i < 12; i++) { answer(); await tick() }
  }

  await settle()

  // Verify initial Chinese state.
  check(document.documentElement.lang === 'zh-CN', 'initial html lang should be zh-CN')
  check(document.title === '工作台 · 大肥鱼', 'initial title should be Chinese')
  check(get('draft').value === '未发送草稿', 'initial draft should load')
  check(query('#projects .inbox-heading')?.textContent.startsWith('最近会话'), 'sidebar heading should be Chinese')
  check(query('.user-actions button[aria-label="复制消息"]'), 'user copy button should be Chinese')
  check(query('.user-actions button[aria-label="纠错"]'), 'user correct button should be Chinese')
  check(query('.response-actions button[aria-label="复制回复"]'), 'reply copy button should be Chinese')
  check(query('.timeline-divider button[aria-label="打开原对话"]')?.textContent.includes('从对话分叉'), 'fork divider should be Chinese')

  // Open Thread Details panel and check Chinese labels.
  if (!query('.dt-card')) { get('toggleDetails').click(); await settle() }
  check(query('.dt-card')?.getAttribute('aria-label') === '会话详情', 'details card aria-label should be Chinese')
  check(query('.dt-agents h4')?.textContent === '子智能体', 'details agents heading should be Chinese')
  check(query('.dt-agent-group[data-group="running"] .dt-agent-toggle')?.textContent.includes('运行中'), 'running agent group should be Chinese')
  check(query('.dt-agent-group[data-group="finished"] .dt-agent-toggle')?.textContent.includes('已结束'), 'finished agent group should be Chinese')

  // Open Settings -> General: available even with noticeEnabled: false.
  get('settings').click()
  await settle()
  check(get('workSettings').open, 'settings dialog should open')
  const generalPanel = query('[data-panel="general"]')
  check(generalPanel && !generalPanel.hidden, 'general panel must stay visible when noticeEnabled is false')
  check(get('noticeSettingsGroup').hidden, 'notice group must hide when noticeEnabled is false')
  const langSelect = get('settingsLanguage')
  check(langSelect && langSelect.value === 'zh-CN', 'language select should reflect zh-CN')

  // Switch language to English via #settingsLanguage.
  seen.length = 0
  langSelect.value = 'en'
  langSelect.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
  check(seen.some(c => c.type === 'setLocale' && c.locale === 'en'), 'changing language select should send setLocale(en)')

  // Verify live English update without losing draft.
  check(document.documentElement.lang === 'en', 'html lang should update to en')
  check(document.title === 'Workbench · ChonkyFish', 'document title should update to English')
  check(get('draft').value === '未发送草稿', 'unsent draft must survive language switch')
  check(query('#workSettings .prefs-crumb')?.textContent === 'Settings', 'settings crumb should be English')
  check(get('settingsTitle')?.textContent === 'General', 'settings active title should be English')
  check(query('#workSettings button[data-setting="general"]')?.textContent === 'General', 'settings nav General should be English')
  check(query('#settingsLanguage')?.closest('label')?.textContent.includes('Interface language'), 'language label should be English')

  // Search settings by English keyword.
  const search = query('#workSettings .prefs-search input')
  search.value = 'language'
  search.dispatchEvent(new Event('input', { bubbles: true }))
  check(!query('#workSettings button[data-setting="general"]').hidden, 'English search should match General section')
  search.value = ''
  search.dispatchEvent(new Event('input', { bubbles: true }))
  get('closeSettings').click()
  await settle()

  // Verify Workbench main view & details in English.
  check(query('#projects .inbox-heading')?.textContent.startsWith('Recent'), 'sidebar heading should switch to English')
  check(query('.user-actions button[aria-label="Copy message"]'), 'user copy button should switch to English')
  check(query('.user-actions button[aria-label="Edit & fork"]'), 'user correct button should switch to English')
  check(query('.response-actions button[aria-label="Copy reply"]'), 'reply copy button should switch to English')
  check(query('.response-actions button[aria-label="Fork from this reply"]'), 'fork button should switch to English')
  check(query('.response-actions button[aria-label="Reply to this answer"]'), 'reply button should switch to English')
  check(query('.timeline-divider button[aria-label="Open original conversation"]')?.textContent.includes('Forked conversation'), 'fork divider should switch to English')
  if (!query('.dt-card')) { get('toggleDetails').click(); await settle() }
  check(query('.dt-card')?.getAttribute('aria-label') === 'Session details', 'details card aria-label should switch to English')
  check(query('.dt-agents h4')?.textContent === 'Subagents', 'details agents heading should switch to English')
  check(query('.dt-agent-group[data-group="running"] .dt-agent-toggle')?.textContent.includes('Running'), 'running group should switch to English')
  check(query('.dt-agent-group[data-group="finished"] .dt-agent-toggle')?.textContent.includes('Finished'), 'finished group should switch to English')

  // Switch back to zh-CN.
  state.revision++
  state.locale = 'zh-CN'
  state.resolvedLocale = 'zh-CN'
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  check(document.documentElement.lang === 'zh-CN', 'html lang should switch back to zh-CN')
  check(document.title === '工作台 · 大肥鱼', 'title should switch back to Chinese')
  check(query('#projects .inbox-heading')?.textContent.startsWith('最近会话'), 'sidebar heading should switch back to Chinese')
  check(query('.dt-agents h4')?.textContent === '子智能体', 'details agents heading should switch back to Chinese')
  return true
})()
