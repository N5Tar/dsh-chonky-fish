(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const get = id => document.getElementById(id)
  const popup = get('citationComment'), input = popup.querySelector('textarea')
  const status = popup.querySelector('[role=status]'), send = get('send')
  const edit = () => document.querySelector('.citation-edit').click()
  const key = (key, extra) => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
  function type(value) {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const citation = { version: 1, messageId: 'answer', threadId: 'a', text: '原文', prefix: '', suffix: '',
    start: 0, end: 2, comment: '原批注' }
  // A saved draft may contain files even if the attachment plugin is now off.
  const files = [{ path: '/tmp/file.txt', kind: 'file' }]
  const draft = '\uFFFC ' + 'a'.repeat(get('draft').maxLength - 500) + '\x1efish-files:' +
    JSON.stringify({ files, citations: [{ offset: 0, citation }] })
  const thread = { id: 'a', projectId: 'p', title: '引用', provider: 'codex', status: 'completed', draft,
    messages: [{ id: 'answer', role: 'assistant', text: '原文' }] }
  const other = { ...thread, id: 'b', title: '另一个会话', messages: [], draft: '' }
  const state = { revision: 1, projects: [{ id: 'p', name: '项目', path: '/tmp/project' }], threads: [thread, other],
    providers: { codex: { available: true } } }
  function ack(type) {
    const call = window.calls.shift()
    check(call?.type === type, 'expected ' + type + ', got ' + call?.type)
    if (type === 'saveDraft') thread.draft = call.draft
    state.revision++
    window.receiveWork({ requestId: call.requestId, ok: true, state: structuredClone(state) })
    return call
  }
  async function flush(expected) {
    const result = window.flushWorkDrafts()
    while (window.calls[0]?.type === 'saveDraft') ack('saveDraft')
    check(!window.calls.length && await result === expected, 'unexpected send or wrong flush result')
  }
  ack('snapshot')
  check(send.disabled && !get('attachedFiles').hidden, 'attachment unavailable')
  for (const modifier of ['metaKey', 'ctrlKey']) {
    edit()
    type(modifier)
    key('Enter', { [modifier]: true })
    await flush(true)
    check(popup.hidden && thread.draft.includes(modifier) && send.disabled, 'save without sending with disabled plugin')
  }
  get('attachedFiles').querySelector('.tool-icon').click()
  check(!send.disabled, 'ready after removing file')
  edit()
  type('临时修改')
  await flush(true)
  check(!popup.hidden && thread.draft.includes('临时修改'), 'flush active comment')
  key('Escape')
  await flush(true)
  check(thread.draft.includes('ctrlKey') && !thread.draft.includes('临时修改'), 'cancel restores persisted comment')

  edit()
  input.select()
  const long = 'x'.repeat(8000) + '文末要求'
  document.execCommand('insertText', false, long)
  check(input.value === long && !status.hidden && status.textContent.includes('8000'), 'keep entire paste and show limit')
  key('Enter', { metaKey: true })
  check(!popup.hidden && get('saveCitation').disabled && send.disabled, 'no truncated send')
  await flush(false)
  type('长'.repeat(900))
  check(!status.hidden && status.textContent.includes('草稿') && send.disabled, 'combined draft limit')
  const next = [...document.querySelectorAll('.thread')].find(el => el.textContent.includes(other.title))
  for (const target of [send, next]) {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, cancelable: true }))
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  }
  check(!popup.hidden && input.value.length === 900 && get('title').textContent === thread.title, 'retain invalid edit on outside click')
  await flush(false)
  check(get('saveStatus').textContent === '批注未保存', 'do not report an invalid comment as saved')
  key('Escape')
  check(get('composerNotice').hidden && !send.disabled && !get('saveStatus').classList.contains('problem'), 'clear errors on cancel')
  edit()
  type('长'.repeat(900))
  type('已精简')
  check(status.hidden && !send.disabled && !get('saveCitation').disabled, 'recover after correction')
  key('Enter', { metaKey: true })
  while (window.calls[0]?.type === 'saveDraft') ack('saveDraft')
  const sent = ack('startTurn')
  check(sent.draft === thread.draft && sent.draft.includes('已精简') && !window.calls.length, 'send corrected draft once')
  return true
})()
