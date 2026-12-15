import { element } from './elements.js'

export function createComposerMenu({ editor, menu, attachments, voice, workspace, add, notice, newSession }) {
  let generation = 0, timer, selected = 0, items = [], token
  const commands = [
    ['compact', '压缩当前上下文', () => {
      editor.setRangeText('/compact', 0, 0, 'end')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    }],
    ['new', '新建会话', () => newSession(workspace.view().project.id)],
    ['model', '选择模型和思考强度', () => document.getElementById('modelPicker').click()],
    ...(attachments ? [['attach', '添加文件或文件夹', () => document.getElementById('attach').click()]] : []),
    ...(voice ? [['voice', '开始语音输入', () => document.getElementById('dictate').click()]] : []),
  ]
  function close() {
    generation++
    clearTimeout(timer)
    items = []
    token = null
    menu.hidden = true
    editor.removeAttribute('aria-activedescendant')
  }
  function choose(index) {
    const item = items[index]
    if (!item || !token) return
    const { start, end } = token
    if (editor.readOnly || editor.selectionStart !== end || editor.selectionEnd !== end) return close()
    close()
    editor.focus({ preventScroll: true })
    if (item.run) {
      editor.setRangeText('', start, end, 'end')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
      item.run()
    } else {
      const mention = (item.kind === 'skill' ? '$' : '@') + item.label
      add([{ ...item, mention }], start, end)
    }
  }
  function highlight(index) {
    selected = (index + items.length) % items.length
    for (const [i, row] of [...menu.children].entries()) row.setAttribute('aria-selected', String(i === selected))
    const row = menu.children[selected]
    editor.setAttribute('aria-activedescendant', row.id)
    row.scrollIntoView({ block: 'nearest' })
  }
  function show(rows, trigger) {
    items = rows
    if (!items.length) return close()
    menu.replaceChildren(...items.map(({ label, hint }, index) => {
      const option = element('button')
      option.type = 'button'
      option.id = 'completion-' + index
      option.tabIndex = -1
      option.setAttribute('role', 'option')
      option.append(element('span', trigger + label, 'truncate'))
      if (hint) option.append(element('small', hint))
      option.onmousedown = event => event.preventDefault()
      option.onclick = () => choose(index)
      option.onmousemove = () => { if (selected !== index) highlight(index) }
      return option
    }))
    menu.hidden = false
    highlight(0)
  }
  function update() {
    close()
    if (editor.readOnly || editor.selectionStart !== editor.selectionEnd) return
    const end = editor.selectionEnd
    const match = /(?:^|\s)([@$/])([^\s@$]*)$/.exec(editor.value.slice(0, end))
    if (!match) return
    const [, trigger, query] = match
    token = { start: end - query.length - 1, end }
    if (trigger === '/') {
      if (!token.start) show(commands.filter(([name]) => name.startsWith(query.toLowerCase()) &&
        (name !== 'compact' || workspace.view().thread?.canCompact))
        .map(([label, hint, run]) => ({ label, hint, run })), trigger)
      return
    }
    if (!attachments) return
    const { project, thread } = workspace.view()
    const revision = generation
    timer = setTimeout(async () => {
      try {
        const rows = await attachments.postMessage({ action: 'suggest', root: thread.worktreePath || project.path,
          trigger, query, provider: thread.provider })
        if (revision === generation) show(rows, trigger)
      } catch (error) {
        if (revision === generation) notice(error.message || '读取引用失败。', true)
      }
    }, 100)
  }
  editor.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || !items.length || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
    if (['ArrowDown', 'ArrowUp', 'Tab', 'Enter', 'Escape'].includes(event.key)) {
      event.preventDefault()
      if (event.key === 'Escape') close()
      else if (event.key === 'Enter' || event.key === 'Tab') choose(selected)
      else highlight(selected + (event.key === 'ArrowUp' ? -1 : 1))
    } else close()
  })
  editor.addEventListener('blur', close)
  editor.addEventListener('click', update)
  editor.addEventListener('compositionstart', close)
  editor.addEventListener('compositionend', update)
  return { update, close }
}
