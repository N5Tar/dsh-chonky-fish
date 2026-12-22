(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const find = selector => document.querySelector(selector)
  const channel = new MessageChannel()
  const tick = () => new Promise(resolve => { channel.port1.onmessage = resolve; channel.port2.postMessage(null) })
  const state = {
    revision: 1, locale: 'zh-CN', resolvedLocale: 'zh-CN', details: true, providerSettings: true, followUpMode: 'steer',
    projects: [{ id: 'p', name: '项目', path: '/tmp/memory-ui' }],
    providers: { codex: { driver: 'codex', enabled: true, available: true, name: 'Codex', models: [{ id: 'gpt-5' }] } },
    memoryStatus: { enabled: true, useMemories: true, generateMemories: true, modelConfigured: false,
      phase1: { failedCount: 1, sampleError: 'Model returned unusable text.' },
      stage1Count: 12, selectedCount: 8, phase2: { status: 'succeeded', lastSuccessAt: '2026-12-21T10:30:00Z', lastError: '' },
      files: { basePath: '/private/test/work/memories', hasMemoryMd: true, hasSummaryMd: true, bytes: 2048 } },
    threads: [{ id: 'a', projectId: 'p', title: '记忆测试', provider: 'codex', status: 'completed', memoryMode: 'enabled', draft: '',
      messages: [
        { id: 'q', role: 'user', text: '请继续' },
        { id: 'answer', role: 'assistant', turnId: 'turn', completedAt: '2026-12-21T10:30:00Z', text: '已参考历史记忆。',
          memoryCitations: { entries: [{ path: 'MEMORY.md', startLine: 12, endLine: 14, note: '会话结构与审查约定' }], threadIds: ['11111111-1111-4111-8111-111111111111'] } },
      ] }],
  }
  const seen = []
  const textSettings = { generators: [],
    selections: { title: null, git: null, memory: null, speech: null }, cleanup: false }
  function reply(msg, extra = {}) {
    window.receiveWork({ requestId: msg.requestId, ok: true, state: structuredClone(state), ...extra })
  }
  function answerOthers() {
    for (const msg of [...window.calls]) {
      if (msg.type === 'memories' || msg.type === 'setThreadMemoryMode') continue
      const index = window.calls.indexOf(msg)
      if (index >= 0) window.calls.splice(index, 1)
      seen.push(msg)
      if (msg.type === 'snapshot') reply(msg)
      else if (msg.type === 'loadRefs') window.receiveWork({ requestId: msg.requestId, ok: true, git: { isRepo: false, refs: [], worktrees: [] } })
      else if (msg.type === 'threadDetails') {
        const data = msg.input.action === 'shortcuts' ? { scripts: [] }
          : msg.input.action === 'info' ? { cwd: '/tmp/memory-ui', scripts: [] }
          : { jobs: [], servers: [] }
        window.receiveWork({ requestId: msg.requestId, ok: true, data })
      } else if (msg.type === 'providerSettings') {
        let data
        if (msg.input.op === 'test') data = { ok: true }
        else {
          if (msg.input.op === 'select') {
            textSettings.selections[msg.input.name] = msg.input.provider
              ? { provider: msg.input.provider, model: msg.input.model } : null
            state.memoryStatus.modelConfigured = !!(textSettings.selections.memory || textSettings.selections.title)
          }
          data = structuredClone(textSettings)
        }
        window.receiveWork({ requestId: msg.requestId, ok: true, state: structuredClone(state), data })
      } else if (msg.type === 'setLocale') {
        state.locale = msg.locale
        state.resolvedLocale = msg.locale === 'en' ? 'en' : 'zh-CN'
        state.revision++
        reply(msg)
      }
    }
  }
  async function settle() {
    for (let i = 0; i < 14; i++) { answerOthers(); await tick() }
  }
  async function respondMemory(action, change) {
    await settle()
    const index = window.calls.findIndex(msg => msg.type === 'memories' && msg.input.action === action)
    check(index >= 0, 'missing memories ' + action + ' request: ' + JSON.stringify(window.calls))
    const msg = window.calls.splice(index, 1)[0]
    seen.push(msg)
    let data
    if (action === 'readFile') data = { path: msg.input.path, text: '# Workbench memories\n\n1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n13\n14\n' }
    else {
      if (action === 'setSettings') {
        if (Object.hasOwn(msg.input, 'useMemories')) state.memoryStatus.useMemories = msg.input.useMemories
        if (Object.hasOwn(msg.input, 'generateMemories')) state.memoryStatus.generateMemories = msg.input.generateMemories
      }
      if (change) change(msg)
      data = structuredClone(state.memoryStatus)
    }
    state.revision++
    reply(msg, { data })
    await settle()
  }
  async function click(selector) {
    const node = find(selector)
    check(node, 'missing ' + selector)
    node.click()
    await settle()
  }
  async function waitFor(selector, message) {
    for (let i = 0; i < 40; i++) {
      answerOthers()
      if (find(selector)) return
      await tick()
    }
    check(false, message)
  }

  const initial = window.calls.shift()
  check(initial?.type === 'snapshot', 'missing initial snapshot')
  reply(initial)
  await settle()
  check(Array.isArray(window.detailCalls), 'details bridge missing')
  check(find('.memory-citations-toggle')?.textContent === '引用了 1 条记忆', 'memory citation badge missing')

  // First-ever citation click opens the settings pane and reads via the restricted memories command.
  await click('.memory-citations-toggle')
  await click('.memory-citation-entry')
  check(find('#workSettings').open && !find('[data-panel=memories]').hidden, 'citation did not open Memories settings')
  await respondMemory('status')
  await respondMemory('readFile')
  await waitFor('.memory-preview .preview-source [data-line="12"].is-selected', 'memory preview did not jump to cited line')
  check(seen.some(msg => msg.type === 'memories' && msg.input.action === 'readFile' && msg.input.path === 'MEMORY.md'),
    'citation preview bypassed memories/readFile')
  check(find('.memory-preview')?.textContent.includes('MEMORY.md'), 'memory preview title missing')

  check(find('.memory-plugin-state strong')?.textContent === '已启用' && find('.memory-status')?.textContent.includes('12'),
    'memory settings status did not render in Chinese')
  check(find('.memory-model-selector .cf-dropdown-trigger')?.textContent.includes('跟随文本生成'),
    'memory model did not default to Text Generation: ' + find('.memory-model-selector')?.textContent)
  check(find('.memory-status')?.textContent.includes('当前提炼失败') &&
    find('.memory-status')?.textContent.includes('Model returned unusable text.'), 'phase-one failure status did not render')
  check(find('.memory-actions .is-primary').disabled, 'manual consolidation should start disabled without a configured model')

  // A live host snapshot updates the already-open pane without an extra status command.
  // If an older status request is still pending, its reply must not replace the push.
  find('.memory-actions button:last-child').click()
  await settle()
  const staleStatusIndex = window.calls.findIndex(msg => msg.type === 'memories' && msg.input.action === 'status')
  check(staleStatusIndex >= 0, 'refresh did not start a status request for the stale-response check')
  const staleStatusRequest = window.calls.splice(staleStatusIndex, 1)[0]
  const staleState = structuredClone(state)
  const staleStatus = structuredClone(state.memoryStatus)
  seen.push(staleStatusRequest)
  const statusReadCount = () => seen.filter(msg => msg.type === 'memories' && msg.input.action === 'status').length +
    window.calls.filter(msg => msg.type === 'memories' && msg.input.action === 'status').length
  const statusReadsBeforePush = statusReadCount()
  state.memoryStatus.phase1 = { failedCount: 3, sampleError: 'Background extraction sample.' }
  state.revision++
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  check(find('#workSettings').open && !find('[data-panel=memories]').hidden, 'background status update closed Memories settings')
  check(find('.memory-status')?.textContent.includes('3') &&
    find('.memory-status')?.textContent.includes('Background extraction sample.'), 'pushed phase-one failure status did not update the open pane')
  check(statusReadCount() === statusReadsBeforePush,
    'background status update triggered a status fetch')
  window.receiveWork({ requestId: staleStatusRequest.requestId, ok: true, state: staleState, data: staleStatus })
  await settle()
  check(find('.memory-status')?.textContent.includes('3') &&
    find('.memory-status')?.textContent.includes('Background extraction sample.'), 'an older status response replaced the newer pushed status')
  state.memoryStatus.phase1 = { failedCount: 4, sampleError: 'Same-revision extraction sample.' }
  window.receiveWork({ type: 'update', state: structuredClone(state) })
  await settle()
  check(find('.memory-status')?.textContent.includes('4') &&
    find('.memory-status')?.textContent.includes('Same-revision extraction sample.'), 'fresh same-revision status snapshot was ignored')
  check(statusReadCount() === statusReadsBeforePush, 'same-revision status update triggered a status fetch')
  const generatorReadsBeforeRefresh = seen.filter(msg => msg.type === 'providerSettings' && msg.input.op === 'read').length
  find('.memory-actions button:last-child').click()
  await settle()
  const sameRevisionStatusIndex = window.calls.findIndex(msg => msg.type === 'memories' && msg.input.action === 'status')
  check(sameRevisionStatusIndex >= 0, 'refresh did not start the same-revision stale-response check')
  const sameRevisionStatusRequest = window.calls.splice(sameRevisionStatusIndex, 1)[0]
  seen.push(sameRevisionStatusRequest)
  window.receiveWork({ requestId: sameRevisionStatusRequest.requestId, ok: true, state: structuredClone(state), data: staleStatus })
  await settle()
  check(find('.memory-status')?.textContent.includes('4') &&
    find('.memory-status')?.textContent.includes('Same-revision extraction sample.'),
  'same-revision older status response replaced a newer snapshot')
  check(seen.filter(msg => msg.type === 'providerSettings' && msg.input.op === 'read').length > generatorReadsBeforeRefresh,
    'refreshing Memories settings did not refresh generator choices')
  check(find('.memory-actions .is-primary').disabled, 'manual consolidation should stay disabled without a configured model')

  const memoryModel = find('.memory-model-selector select')
  memoryModel.value = JSON.stringify(['codex', 'gpt-5'])
  memoryModel.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
  check(seen.some(msg => msg.type === 'providerSettings' && msg.input.op === 'select' && msg.input.name === 'memory'),
    'selecting a memory model did not reach provider settings')
  await respondMemory('status')
  check(!find('.memory-actions .is-primary').disabled &&
    find('.memory-model-selector .cf-dropdown-trigger')?.textContent.includes('gpt-5'),
    'model selection did not refresh the parent model-available status')
  find('.memory-model-selector .pr-value > button').click()
  await settle()
  check(seen.some(msg => msg.type === 'providerSettings' && msg.input.op === 'test'), 'memory model test was not sent')
  check(find('.memory-model-selector .cf-dropdown-trigger')?.textContent.includes('gpt-5'),
    'successful model test discarded the selected memory configuration')
  const statusReadsBeforeActions = statusReadCount()
  const use = find('.memory-toggle input')
  use.click()
  await respondMemory('setSettings')
  check(state.memoryStatus.useMemories === false, 'Use memories did not turn off')
  use.click()
  await respondMemory('setSettings')
  check(state.memoryStatus.useMemories === true, 'Use memories did not turn back on')
  const generate = findAll('.memory-toggle input')[1]
  generate.click()
  await respondMemory('setSettings')
  check(state.memoryStatus.generateMemories === false, 'Generate memories did not turn off')
  check(!find('.memory-actions .is-primary').disabled, 'manual consolidation should work with automatic generation off')
  find('.memory-actions .is-primary').click()
  await respondMemory('runNow')
  generate.click()
  await respondMemory('setSettings')
  check(state.memoryStatus.generateMemories === true, 'Generate memories did not turn back on')
  check(statusReadCount() === statusReadsBeforeActions, 'setSettings/runNow sent a redundant second status RPC')
  check(find('.memory-preview'), 'preview should remain visible while MEMORY.md exists')
  await click('.memory-actions button:last-child')
  await respondMemory('status', () => { state.memoryStatus.files.hasMemoryMd = false })
  check(!find('.memory-preview'), 'preview should clear when MEMORY.md is no longer present')
  await click('.memory-actions button:last-child')
  await respondMemory('status', () => { state.memoryStatus.enabled = false })
  check(find('.memory-plugin-state strong')?.textContent === '插件未启用' && find('.memory-toggle input')?.disabled,
    'disabled plugin status or controls missing')
  await click('.memory-actions button:last-child')
  await respondMemory('status', () => { state.memoryStatus.enabled = true; state.memoryStatus.files.hasMemoryMd = true })

  const language = document.getElementById('settingsLanguage')
  language.value = 'en'
  language.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
  check(seen.some(msg => msg.type === 'setLocale' && msg.locale === 'en'), 'language switch did not reach host')
  check(find('[data-setting="memories"]')?.textContent.trim() === 'Memories' &&
    find('.memory-settings > h2')?.textContent === 'Workbench memories' &&
    find('.memory-toggle')?.textContent.includes('Use memories') &&
    find('.memory-model-selector .cf-dropdown-trigger')?.textContent.includes('gpt-5') &&
    find('.memory-status')?.textContent.includes('Current extraction failures') &&
    find('.memory-status')?.textContent.includes('An extraction failed.'), 'memory UI did not switch to English: ' +
      [document.documentElement.lang, find('[data-setting="memories"]')?.textContent, find('.memory-settings > h2')?.textContent,
        find('.memory-toggle')?.textContent].join(' / '))

  // The per-thread switch is independent of the two global switches.
  find('#closeSettings').click()
  await settle()
  if (!find('.dt-card')) await click('#toggleDetails')
  const memorySwitch = find('.dt-memory-toggle input')
  check(memorySwitch, 'per-thread memory switch missing')
  memorySwitch.click()
  await settle()
  const mode = window.calls.find(msg => msg.type === 'setThreadMemoryMode')
  check(mode?.threadId === 'a' && mode.mode === 'disabled', 'wrong per-thread command')
  window.calls.splice(window.calls.indexOf(mode), 1)
  state.threads[0].memoryMode = 'disabled'
  state.revision++
  reply(mode)
  await settle()
  check(!find('.dt-memory-toggle input').checked, 'per-thread setting did not update')
  return true

  function findAll(selector) { return [...document.querySelectorAll(selector)] }
})()
