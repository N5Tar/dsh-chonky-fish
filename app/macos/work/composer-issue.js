import { element } from './elements.js'
import { issueSources, mountIssueReference } from './issue-content.jsx'

const label = issue => '#' + issue.id + ' ' + issue.title

// A reference stays removable when the plugin is off. Load the shared text
// only on demand and never copy the preview back into the saved draft.
export function issueReference(workspace, editor, remove) {
  const chip = element('div', '', 'issue-reference')
  const show = element('button', '', 'truncate')
  const cancel = element('button', '×', 'tool-icon')
  const reason = element('small')
  show.type = cancel.type = 'button'
  cancel.setAttribute('aria-label', '移除议题引用')
  cancel.onclick = remove
  chip.append(show, cancel, reason)
  chip.hidden = true
  editor.before(chip)

  let dialog, current
  show.onclick = async () => {
    if (!current || dialog?.open) return
    const issueId = current.id
    const preview = dialog = element('dialog', '', 'issue-dialog issue-reference-preview')
    const heading = element('h3', label(current), 'cf-dialog-title')
    const close = element('button', '关闭', 'cf-btn is-ghost is-sm')
    const content = element('div', '正在读取…', 'issue-reference-content')
    const bar = element('header')
    bar.append(heading, close)
    preview.setAttribute('aria-label', '议题引用预览')
    preview.append(bar, element('small', '仅发送议题编号和查询方式。模型可在本轮按需读取最新正文，独立图表仅在本机展示。'), content)
    let dispose
    preview.onclose = () => {
      dispose?.()
      preview.remove()
      if (dialog === preview) dialog = null
    }
    close.onclick = () => preview.close()
    document.body.append(preview)
    preview.showModal()
    try {
      const result = await workspace.issues({ action: 'read', issueId })
      if (!preview.open || result.id !== issueId) return
      if (result.notes.length) dispose = mountIssueReference(content, result, issueSources(workspace.view()), workspace.issues)
      else content.textContent = '议题暂无共享内容。'
    } catch (error) {
      content.textContent = error.message || '无法读取议题。'
    }
  }

  return {
    render({ issue, invalidIssue }, view, switched) {
      const issues = view.state.issues
      const next = issue && issues?.find(row => row.id === issue.id)
      if (switched || next?.id !== current?.id || next?.count !== current?.count) dialog?.close()
      current = next
      chip.hidden = !issue && !invalidIssue
      if (chip.hidden) return
      show.textContent = invalidIssue ? '无效的议题引用' : label(current || issue)
      show.title = '预览 ' + show.textContent
      show.disabled = !current || !view.ready
      cancel.disabled = view.sending
      reason.textContent = invalidIssue ? '请移除后重选' :
        !issues ? '议题插件已停用' : !current ? '议题已删除' : !current.count ? '暂无共享内容' : ''
      reason.hidden = !reason.textContent
    },
    get blocked() { return !chip.hidden && !current?.count },
  }
}
