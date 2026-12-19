(async () => {
  const check = (result, message) => { if (!result) throw new Error(message) }
  const get = id => document.getElementById(id)
  const later = (ms = 65) => new Promise(resolve => setTimeout(resolve, ms))
  const key = (node, name, extra) => node.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra }))
  const thread = { id: 'a', projectId: 'p', title: '引用', provider: 'codex', status: 'completed', draft: '前后', turnId: 'turn',
    messages: [
      { id: 'q', role: 'user', text: '问题' },
      { id: 'answer', role: 'assistant', turnId: 'turn', text: '开头 **相同文字**。\n\n后段 **相同文字** 加上 `SQL`。' },
    ] }
  const state = { revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp/project' }], threads: [thread],
    providers: { codex: { available: true } }, followUpMode: 'steer' }
  function ack(type) {
    const call = window.calls.shift()
    check(call?.type === type, 'expected ' + type + ', got ' + JSON.stringify(call))
    if (type === 'saveDraft') thread.draft = call.draft
    state.revision++
    window.receiveWork({ requestId: call.requestId, ok: true, state: structuredClone(state) })
    return call
  }
  ack('snapshot')
  const editor = get('draft'), button = get('citeSelection'), popup = get('citationComment'), input = popup.querySelector('textarea')
  const source = () => document.querySelector('[data-assistant-citation-source=answer]')
  const first = source().querySelector('strong').firstChild, second = source().querySelectorAll('strong')[1].firstChild
  async function select(a, b = a, backwards = false, pointerOnly = false) {
    a.parentElement.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true }))
    if (backwards) getSelection().setBaseAndExtent(b, b.length, a, 0)
    else getSelection().setBaseAndExtent(a, 0, b, b.length)
    window.dispatchEvent(new PointerEvent('pointerup', { isPrimary: true }))
    if (pointerOnly) await later()
    else window.dispatchEvent(new MouseEvent('mouseup', { detail: 2 }))
  }
  await select(document.querySelector('.user p').firstChild, first)
  check(button.hidden, 'no quote across messages')
  await select(first, first, false, true)
  check(!button.hidden, 'pointer release without compatibility mouseup')
  key(document.body, 'Escape')
  editor.setSelectionRange(1, 1)
  await select(second)
  check(!button.hidden && button.textContent.trim() === '引用' && button.getBoundingClientRect().right <= innerWidth - 7, 'toolbar in viewport')
  key(document.body, 'Escape')
  check(button.hidden && getSelection().toString() === '相同文字', 'dismiss preserves native copy')
  await select(first, second, true)
  check(!button.hidden, 'backward across paragraphs')
  button.click()
  check(!popup.hidden && document.activeElement === input && get('citedDraft').querySelector('.citation-chip'), 'insert, then ask for comment')
  check(get('citedDraft').textContent.includes('相同文字。 后段 相同文字'), 'selected rendered text')
  document.execCommand('insertText', false, '退出前的批注')
  const flushed = window.flushWorkDrafts()
  while (window.calls[0]?.type === 'saveDraft') ack('saveDraft')
  check(await flushed && thread.draft.includes('退出前的批注') && !popup.hidden, 'flush while editing a new quote')
  key(input, 'Escape')
  check(popup.hidden && editor.value === '前后' && !document.querySelector('.citation-chip'), 'cancel restores original text and spacing')
  await select(second)
  key(document.body, 'Tab')
  check(document.activeElement === button, 'keyboard toolbar access')
  button.click()
  input.value = '解释这里'
  key(input, 'Enter', { isComposing: true })
  check(!popup.hidden, 'IME does not save')
  key(input, 'Enter')
  check(popup.hidden && document.activeElement === get('citedDraft') && get('citedDraft').textContent.includes('解释这里'), 'comment stored in chip')
  check(editor.value === '前 \uFFFC 后', 'insert at cursor, keep surrounding text ' + editor.value)
  document.execCommand('insertText', false, '追问')
  await later()
  check(editor.value === '前 \uFFFC 追问后', 'type after chip at cursor ' + editor.value)
  const cursor = getSelection().focusOffset, node = getSelection().focusNode
  const atCursor = () => document.activeElement === get('citedDraft') &&
    getSelection().focusNode === node && getSelection().focusOffset === cursor
  get('attach').click()
  await later()
  check(!get('attachedFiles').hidden && atCursor(), 'restore rich cursor after attachment')
  get('attachedFiles').querySelector('.tool-icon').click()
  check(atCursor(), 'restore rich cursor after removing attachment')
  document.querySelector('.response-actions [aria-label="回复这条回答"]').click()
  check(!get('replyBanner').hidden && atCursor(), 'restore rich cursor after replying')
  get('cancelReply').click()
  get('dictate').click()
  const mainId = window.voice.at(-1).id
  await window.workSpeechEvent({ id: mainId, phase: 'recording' })
  get('dictate').click()
  await window.workSpeechEvent({ id: mainId, phase: 'final', text: '正文转写' })
  check(document.activeElement === get('citedDraft'), 'dictation restores focus to the visible editor')
  document.execCommand('insertText', false, '继续')
  await later()
  check(editor.value === '前 \uFFFC 追问正文转写继续后', 'type after dictated text at rich cursor ' + editor.value)
  document.querySelector('.citation-source').click()
  const flash = () => CSS.highlights?.get('fish-response')?.values().next().value
  check(!CSS.highlights || flash()?.startContainer === second, 'highlight exact second occurrence')
  document.querySelector('.citation-edit').click()
  check(input.value === '解释这里', 'edit existing comment')
  get('citationVoice').click()
  const id = window.voice.at(-1).id
  await window.workSpeechEvent({ id, phase: 'recording' })
  key(input, 'Enter')
  await window.workSpeechEvent({ id, phase: 'final', text: '语音' })
  check(popup.hidden && get('citedDraft').textContent.includes('解释这里语音'), 'dictate into comment only')
  await select(first)
  button.click()
  input.value = '另一处'
  key(input, 'Enter', { metaKey: true })
  while (window.calls[0]?.type === 'saveDraft') ack('saveDraft')
  const saved = thread.draft
  const refs = JSON.parse(saved.split('\x1efish-files:')[1]).citations
  check(refs.length === 2 && refs[0].citation.prefix.endsWith('后段 ') && refs[1].citation.prefix === '开头 ', 'two anchored excerpts')
  thread.messages.push({ id: 'q2', role: 'user', text: saved })
  thread.draft = ''
  thread.turnId = 'new'
  thread.status = 'running'
  check(ack('startTurn').draft === saved, 'save and send')
  const cards = document.querySelectorAll('.sent-citation .response-card')
  check(!get('citedDraft') && cards.length === 2 && cards[0].querySelector('mark').textContent === '相同文字' &&
    cards[1].nextElementSibling.textContent === '另一处' && !get('messages').textContent.includes('fish-files:'), 'sent quotation cards')
  cards[1].click()
  check(!CSS.highlights || flash()?.startContainer === first, 'jump to earlier excerpt')
  const another = { ...thread, title: '另一个', id: 'b', messages: [], draft: '其他草稿' }
  thread.draft = saved
  state.threads.push(another)
  function refresh() {
    state.revision++
    window.receiveWork({ type: 'update', state: structuredClone(state) })
  }
  function switchTo(title) {
    if (window.innerWidth <= 720) get('menu').click()
    ;[...document.querySelectorAll('.thread')].find(el => el.textContent.includes(title)).click()
  }
  refresh()
  switchTo('另一个')
  check(!get('citedDraft') && editor.value === '其他草稿' && popup.hidden, 'no citations in other thread')
  switchTo('引用')
  check(get('citedDraft')?.querySelectorAll('.citation-chip').length === 2 && editor.value.includes('追问'), 'restore quote draft and text')
  const chip = get('citedDraft').querySelector('.citation-chip')
  chip.querySelector('.citation-edit').click()
  input.value = '外部点击保存'
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true }))
  check(popup.hidden && get('citedDraft').textContent.includes('外部点击保存'), 'click outside commits comment')
  get('citedDraft').focus()
  await later(150)
  const lead = get('citedDraft').firstChild
  getSelection().setBaseAndExtent(lead, 0, lead, 0)
  await later()
  document.execCommand('insertText', false, '@doc')
  for (let i = 0; i < 10 && get('composerMenu').hidden; i++) await later()
  check(!get('composerMenu').hidden, 'file completion still opens')
  key(get('citedDraft'), 'Enter')
  check(editor.value.startsWith('@doc.md ') && get('citedDraft').querySelectorAll('.citation-chip').length === 2,
    'keep both quotes when inserting a reference before them')
  thread.messages.push({ id: 'long-answer', role: 'assistant', turnId: 'new', text: '长'.repeat(8001) })
  refresh()
  const long = document.querySelector('[data-assistant-citation-source=long-answer] p').firstChild
  await select(long)
  await later(180)
  check(!button.hidden && button.disabled && button.textContent.includes('缩短选区'), 'length limit')
  return true
})()
