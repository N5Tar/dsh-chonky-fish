// T3 Code AssistantCitationChip and AssistantCitationCommentEditor (MIT).
import { resolveAssistantCitationRange } from './algorithms/assistant-selection.ts'

const get = id => document.getElementById(id)
export function citationComments({ speech, submit, focus, refresh }) {
  const popup = get('citationComment'), input = popup.querySelector('textarea')
  const status = popup.querySelector('[role=status]'), mic = get('citationVoice')
  const feed = get('feed')
  const limit = __WORK_COMPOSER__.citationCommentChars
  const save = get('saveCitation')
  let current, anchor, problem = ''
  function notice(text) {
    status.hidden = !text && !problem
    status.textContent = problem || text
  }
  function validation(error) {
    const changed = !!error !== !!problem
    problem = error
    input.setAttribute('aria-invalid', String(!!problem))
    save.disabled = !!problem
    notice('')
    if (changed) refresh()
    return !problem
  }
  // Keep a reversible draft while the popup owns focus. Native quit/close
  // can flush the page without a pointer or focus change.
  function commit() {
    if (!current) return true
    if (input.value.length > limit) return validation('批注最多可输入 ' + limit + ' 个字符，请缩短后保存。')
    if (!current.save(input.value.trim())) return validation('草稿过长，请精简批注。')
    return validation('')
  }
  input.addEventListener('input', event => { if (!event.isComposing) commit() })
  input.addEventListener('compositionend', commit)
  function place() {
    if (!current) return
    const rects = anchor?.source.isConnected && !anchor.range.collapsed && anchor.range.getClientRects()
    const last = rects?.[rects.length - 1]
    const bounds = feed.getBoundingClientRect()
    const nearSource = last && last.top < bounds.bottom && last.bottom > bounds.top
    const rect = nearSource ? last : current.chip.getBoundingClientRect()
    const width = popup.offsetWidth, height = popup.offsetHeight
    const right = nearSource ? Math.min(rect.right, anchor.source.getBoundingClientRect().right) : rect.right
    const above = rect.top - height - 6, below = rect.bottom + 6
    const top = (nearSource ? below + height > innerHeight - 8 : above > 8) ? above : below
    popup.style.left = Math.max(8, Math.min(right - width, innerWidth - width - 8)) + 'px'
    popup.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px'
  }
  new ResizeObserver(place).observe(popup)
  feed.addEventListener('scroll', place, true)
  window.addEventListener('resize', place)
  function reset() {
    if (!current) return
    current = anchor = null
    popup.hidden = true
    input.value = ''
    CSS.highlights?.delete('fish-citing')
    if (speech.phase) speech.cancel()
    validation('')
  }
  function close(cancel, send = false, restore = true) {
    if (!current) return
    if (!cancel && speech.finish?.(() => close(false, send, restore))) return
    if (!cancel && !commit()) {
      input.focus({ preventScroll: true })
      return
    }
    const action = current
    reset()
    if (cancel) action.cancel()
    if (restore) focus()
    if (send) submit()
    return true
  }
  function open(target) {
    current = target
    const { citation } = current
    anchor = target.anchor
    if (!anchor) {
      const source = [...feed.querySelectorAll('[data-assistant-citation-source]')].find(el =>
        el.dataset.assistantCitationSource === citation.messageId)
      const range = source && resolveAssistantCitationRange(source, citation)
      if (range) anchor = { source, range }
    }
    if (anchor && window.Highlight && CSS.highlights) CSS.highlights.set('fish-citing', new Highlight(anchor.range))
    notice('')
    input.value = citation.comment || ''
    popup.hidden = false
    place()
    input.focus({ preventScroll: true })
    input.setSelectionRange(input.value.length, input.value.length)
    input.scrollTop = input.scrollHeight
  }
  if (speech.start) {
    mic.hidden = false
    mic.append(get('dictate').querySelector('svg').cloneNode(true))
    mic.onclick = () => speech.start(input, mic, notice)
  }
  get('discardCitation').onclick = () => close(true)
  save.onclick = () => close(false)
  popup.addEventListener('keydown', event => {
    event.stopPropagation()
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      close(true)
    } else if (event.key === 'Enter' && event.target === input && !event.shiftKey) {
      event.preventDefault()
      if (!event.repeat) close(false, event.metaKey || event.ctrlKey)
    } else if (event.code === 'KeyD' && event.metaKey && event.shiftKey && !mic.hidden) {
      event.preventDefault()
      if (!event.repeat) mic.click()
    }
  })
  function outside(event) {
    if (!current || popup.contains(event.target)) return
    if (!close(false, false, false)) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('focusin', outside, true)
  // WebKit can deliver a click even when pointerdown was cancelled.
  document.addEventListener('click', outside, true)
  return {
    open, reset,
    flush: () => !current || (!speech.phase && commit()),
    get invalid() { return !!problem },
  }
}
