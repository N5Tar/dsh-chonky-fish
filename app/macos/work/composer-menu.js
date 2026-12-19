import { workspacePath } from './workspace-path.js'
import { element } from './elements.js'

export function createComposerMenu({ editor, menu, attachments, voice, workspace, add, citeIssue, notice, newSession, draftEditor }) {
  let generation = 0, timer, selected = 0, items = [], token
  const commands = [
    ['compact', '压缩当前上下文', () => draftEditor().replace('/compact', 0, 0)],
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
    const cursor = draftEditor().selection()
    if (editor.readOnly || cursor.start !== end || cursor.end !== end) return close()
    close()
    if (item.issue) {
      citeIssue(item.issue, start, end)
    } else if (item.run) {
      if (draftEditor().replace('', start, end)) item.run()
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
      if (trigger !== '#') option.onmousemove = () => { if (selected !== index) highlight(index) }
      return option
    }))
    menu.hidden = false
    // A typed or pasted #24 is ordinary text. Require a click, Tab or an
    // explicit keyboard selection before Enter can insert a reference.
    if (trigger === '#') selected = -1
    else highlight(0)
  }
  function update() {
    close()
    const { start, end } = draftEditor().selection()
    if (editor.readOnly || start !== end) return
    const match = /(?:^|\s)([@$/#])([^\s@$]*)$/.exec(editor.value.slice(0, end))
    if (!match) return
    const [, trigger, query] = match
    token = { start: end - query.length - 1, end }
    if (trigger === '#') {
      const { issues } = workspace.view().state
      if (!issues || query.includes('#')) return
      const term = query.toLowerCase()
      const matches = issues.filter(issue => String(issue.id).startsWith(term) || issue.title.toLowerCase().includes(term))
      const exact = matches.findIndex(issue => String(issue.id) === term)
      if (exact > 0) matches.unshift(...matches.splice(exact, 1))
      show(matches.slice(0, __WORK_COMPOSER__.maxSuggestions)
        .map((issue, i) => ({ issue, label: issue.id + ' ' + issue.title,
          hint: issue.count + ' 条共享内容' + (i ? '' : ' · Tab 引用') })), trigger)
      return
    }
    if (trigger === '/') {
      if (!token.start) show(commands.filter(([name]) => name.startsWith(query.toLowerCase()))
        .map(([label, hint, run]) => ({ label, hint, run })), trigger)
      return
    }
    if (!attachments) return
    const { project, thread } = workspace.view()
    const root = workspacePath(project, thread)
    if (!root) return
    const revision = generation
    timer = setTimeout(async () => {
      try {
        const rows = await attachments.postMessage({ action: 'suggest', root,
          trigger, query, provider: thread.provider })
        if (revision === generation) show(rows, trigger)
      } catch (error) {
        if (revision === generation) notice(error.message || '读取引用失败。', true)
      }
    }, 100)
  }
  editor.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || !items.length || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
    if (selected < 0 && event.key === 'Enter') return close()
    if (['ArrowDown', 'ArrowUp', 'Tab', 'Enter', 'Escape'].includes(event.key)) {
      event.preventDefault()
      if (event.key === 'Escape') close()
      else if (event.key === 'Enter' || event.key === 'Tab') choose(Math.max(0, selected))
      else highlight(event.key === 'ArrowUp' ? Math.max(0, selected) - 1 : selected + 1)
    } else close()
  })
  editor.addEventListener('blur', close)
  editor.addEventListener('click', update)
  editor.addEventListener('compositionstart', close)
  editor.addEventListener('compositionend', update)
  return { update, close }
}
