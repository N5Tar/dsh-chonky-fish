// AssistantSelectionToolbar, T3 Code v0.1.13 (MIT). See T3-LICENSE.txt.
import { t } from '../i18n.js'
import { captureAssistantTextSelection, citationPosition, resolveAssistantCitationRange } from './algorithms/assistant-selection.ts'
import { observeSelectionActions } from './algorithms/selection-actions.ts'

export function selectionToolbar(feed, onCite, onPublish) {
  const toolbar = document.getElementById('selectionActions')
  const publish = document.getElementById('publishSelection')
  const button = document.getElementById('citeSelection')
  let selected
  function hide() {
    selected = null
    button.hidden = toolbar.hidden = publish.hidden = true
  }
  function syncPublication() {
    if (!selected) return
    if (!feed.contains(selected.source)) return hide()
    const issueId = Number(selected.source.dataset.publishIssue) || null
    if (issueId === selected.issueId) return
    selected.issueId = issueId
    publish.hidden = button.disabled || !onPublish || !issueId
    if (!publish.hidden) {
      publish.textContent = t('message.publishSelection', { id: issueId })
      const right = toolbar.getBoundingClientRect().right
      if (right > innerWidth - 8) toolbar.style.left = Math.max(8, innerWidth - toolbar.offsetWidth - 8) + 'px'
    }
  }
  const actions = observeSelectionActions({
    element: feed,
    getActionElement: () => toolbar.hidden ? null : toolbar,
    restoreAfterScroll: true,
    immediateMultiClick: true,
    onDismiss: hide,
    onSelection(pointer) {
      const captured = captureAssistantTextSelection(feed, document.getSelection())
      if (!captured || document.querySelector('dialog[open]')) return hide()
      const point = citationPosition(feed, captured, pointer)
      if (!point) return hide()
      // Keep the hit target still while the user moves from the quote to a button.
      if (selected?.source === captured.source && selected.selector.start === captured.selector.start &&
          selected.selector.text === captured.selector.text && toolbar.matches(':hover')) {
        selected.range = captured.range
        return syncPublication()
      }
      selected = captured
      const long = captured.selector.text.length > __WORK_COMPOSER__.citationTextChars
      button.disabled = long
      button.setAttribute('aria-label', long ? t('message.citeTooLong') : t('message.citeSelection'))
      button.querySelector('span').textContent = long ? t('message.shortenSelection') : t('message.cite')
      button.hidden = toolbar.hidden = false
      syncPublication()
      toolbar.style.left = Math.max(8, Math.min(point.x, innerWidth - toolbar.offsetWidth - 8)) + 'px'
      toolbar.style.top = Math.max(8, Math.min(point.y, innerHeight - toolbar.offsetHeight - 8)) + 'px'
    },
  })
  function dismiss() {
    actions.cancel()
    hide()
  }
  // React can reset both offsets to zero when it appends to a text node in
  // WebKit. Preserve the native selection, including its direction, across
  // that single synchronous render. Never move it to a different response.
  function beforeUpdate(row) {
    const selection = document.getSelection()
    if (!selection || selection.isCollapsed || !row.contains(selection.anchorNode) ||
        !row.contains(selection.focusNode)) return
    const captured = captureAssistantTextSelection(row, selection)
    if (!captured) return
    const text = selection.toString()
    const original = selection.getRangeAt(0)
    const dismissed = actions.wasDismissed(original)
    const backwards = original.startContainer === selection.focusNode && original.startOffset === selection.focusOffset
    return () => {
      if (selection.toString() === text || !feed.contains(captured.source)) return
      const range = resolveAssistantCitationRange(captured.source, captured.selector)
      if (!range) return hide()
      if (selected?.source === captured.source) selected.range = range
      const { startContainer, startOffset, endContainer, endOffset } = range
      if (backwards) selection.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset)
      else selection.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset)
      if (dismissed) actions.cancel()
    }
  }
  document.addEventListener('selectionchange', actions.selectionChanged)
  document.addEventListener('keydown', event => {
    if (!selected || event.isComposing || event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    } else if (event.key === 'Tab' && (!button.disabled || !publish.hidden) && !event.shiftKey && !event.metaKey &&
        !event.ctrlKey && !event.altKey && !toolbar.contains(event.target)) {
      event.preventDefault()
      event.stopPropagation()
      ;(button.disabled ? publish : button).focus({ preventScroll: true })
    }
  }, true)
  toolbar.onpointerdown = event => event.preventDefault()
  publish.onclick = () => {
    if (!selected?.issueId || !feed.contains(selected.source)) return dismiss()
    const { issueId, source, selector } = selected
    dismiss()
    onPublish(issueId, source.dataset.assistantCitationSource, selector.text, selector)
  }
  button.onclick = () => {
    if (!selected || !feed.contains(selected.source)) return dismiss()
    const { source, selector, range } = selected
    if (onCite({ version: 1, messageId: source.dataset.assistantCitationSource, ...selector }, { source, range })) {
      // Don't clear the new selection in the comment field.
      if (feed.contains(getSelection()?.anchorNode)) getSelection().removeAllRanges()
      dismiss()
    }
  }
  return {
    dismiss, beforeUpdate, syncPublication,
    get selecting() {
      const selection = document.getSelection()
      return actions.dragging || (selection && !selection.isCollapsed && feed.contains(selection.anchorNode))
    },
  }
}
