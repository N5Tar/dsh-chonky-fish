(async () => {
  const get = id => document.getElementById(id)
  const check = (value, msg) => { if (!value) throw new Error(msg) }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const editor = get('draft'), mic = get('dictate'), strip = get('attachedFiles')
  const key = key => editor.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  function input(text) {
    editor.value = text
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const a = { id: 'a', projectId: 'p', title: '附件', provider: 'codex', draft: '', messages: [], status: 'idle' }
  const b = { ...a, id: 'b', title: '另一条', draft: '原草稿' }
  const state = { revision: 1, providerSettings: true, projects: [{ id: 'p', name: '项目', path: '/tmp/repo' }], threads: [a, b],
    providers: { codex: { available: true }, agy: { available: true } }, followUpMode: 'steer' }
  function reply(type) {
    const request = calls.shift()
    check(request?.type === type, 'expected ' + type + ', got ' + JSON.stringify(request))
    if (type === 'saveDraft') a.draft = request.draft
    state.revision++
    window.receiveWork({ requestId: request.requestId, ok: true, state: structuredClone(state) })
    return request
  }
  reply('snapshot')
  check(!get('attach').hidden && !mic.hidden && editor.placeholder.includes('@ 引用文件'), 'missing composer actions')
  check(get('attach').getBoundingClientRect().left < get('modelPicker').getBoundingClientRect().left &&
    mic.getBoundingClientRect().right < get('send').getBoundingClientRect().left, 'toolbar order')
  get('attach').click()
  await wait(10)
  check(!strip.hidden && strip.children.length === 1 && !get('send').disabled && !editor.value, 'attachment-only input')
  get('attach').click()
  await wait(10)
  check(strip.children.length === 1, 'duplicate file')
  strip.querySelector('.tool-icon').click()
  check(strip.hidden && get('send').disabled, 'remove attachment')
  for (const type of ['paste', 'drop']) {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer',
      { value: { types: ['Files'], items: [], files: [new File(['abc'], type + '.txt')] } })
    editor.dispatchEvent(event)
    check(event.defaultPrevented && get('send').disabled, 'send during import')
    await wait(30)
    check(strip.textContent.includes(type + '.txt') && imported.at(-1).data === 'YWJj', type + ' bytes')
  }
  const clipboard = () => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => '文'.repeat(11000) } })
    editor.dispatchEvent(event)
    return event.defaultPrevented
  }
  editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', shiftKey: true, metaKey: true }))
  check(!clipboard(), 'plain text override')
  editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'V' }))
  check(clipboard(), 'byte-based paste threshold')
  await wait(40)
  check(strip.textContent.includes('pasted-text.txt'), 'paste attachment')
  strip.lastElementChild.querySelector('.tool-icon').click()
  input('阅读 @doc')
  await wait(150)
  key('Enter')
  check(editor.value === '阅读 @doc.md ' && strip.textContent.includes('doc.md'), 'file completion')
  input(editor.value + '$rev')
  await wait(150)
  key('Tab')
  check(strip.textContent.includes('$review') && editor.value === '阅读 @doc.md $review ', 'skill completion')
  input('/mo')
  check(get('composerMenu').textContent.includes('/model'), 'slash commands')
  key('Escape')
  check(get('composerMenu').hidden, 'dismiss completion')
  check(strip.children.length === 2, 'removed inline references should detach')
  input('前后')
  editor.setSelectionRange(1, 1)
  mic.click()
  const emit = (phase, text, id = voice.at(-1)?.id) => window.workSpeechEvent({ id, phase, text })
  check(voice.at(-1)?.action === 'start', 'mic start')
  emit('recording')
  emit('partial', '中间')
  check(editor.readOnly && get('composerNotice').textContent.includes('中间'), 'partial speech')
  mic.click()
  check(voice.at(-1)?.action === 'stop' && get('send').disabled, 'stop for insertion')
  emit('final', '中间')
  check(!editor.readOnly && editor.value === '前中间后', 'dictation at cursor')
  mic.click()
  emit('recording')
  key('Escape')
  emit('final', '丢弃')
  check(voice.at(-1)?.action === 'cancel' && editor.value === '前中间后', 'cancelled speech')
  mic.click()
  emit('error', '权限不足')
  check(!editor.readOnly && get('composerNotice').textContent === '权限不足', 'permission error')
  const dictation = type => editor.dispatchEvent(new KeyboardEvent(type, { key: 'D', code: 'KeyD',
    shiftKey: true, metaKey: true, bubbles: true, cancelable: true }))
  dictation('keydown')
  dictation('keyup')
  check(editor.readOnly && voice.at(-1).action === 'start', 'dictation shortcut')
  emit('recording')
  window.workSpeechEvent({ id: voice.at(-1).id, phase: 'level', level: .1 })
  check(!get('voiceLevel').hidden && get('voiceLevel').width > 1, 'voice level')
  dictation('keydown')
  check(voice.at(-1).action === 'stop', 'dictation toggle')
  emit('cancelled')
  state.textGeneration = {cleanup:true}
  window.flushWorkDrafts()
  const saved = reply('saveDraft')
  check(saved.draft.includes('paste.txt') && !saved.draft.includes('YWJj'), 'metadata-only draft')
  const select = index => {
    if (window.innerWidth <= 720) get('menu').click()
    document.querySelectorAll('.thread')[index].click()
  }
  mic.click()
  emit('recording')
  select(1)
  emit('final', '迟到')
  check(editor.value === b.draft && strip.hidden && !editor.readOnly, 'recording leaked into another conversation')
  select(0)
  check(strip.children.length === 2 && editor.value === '前中间后', 'restored draft')
  input(editor.value + ' @doc')
  await wait(150)
  key('Tab')
  mic.click()
  emit('recording')
  key('Enter')
  check(voice.at(-1).action === 'stop', 'Enter while speaking')
  const pending = emit('final', '呃完成')
  const cleanup = calls.shift()
  check(cleanup?.input?.op === 'speech' && cleanup.input.text === '呃完成' &&
    cleanup.input.threadId === 'a' && editor.readOnly, 'wrong post-processing request')
  window.receiveWork({requestId:cleanup.requestId,ok:true,data:{text:'完成'}})
  await pending
  reply('saveDraft')
  const sent = a.draft
  check(sent.includes('完成') && sent.includes('doc.md'), 'lost dictation or files')
  a.draft = ''
  a.messages = [{ role: 'user', id: 'message', text: sent }]
  check(reply('startTurn').draft === sent, 'wrong prompt')
  check(!editor.value && strip.hidden && get('messages').querySelector('.sent-files')?.textContent.includes('doc.md') &&
    !get('messages').textContent.includes('fish-files'), 'sent files or reset')
  return true
})()
