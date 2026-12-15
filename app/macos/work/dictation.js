import { voiceBars } from './algorithms/voice-level.js'

function levelLine(canvas) {
  const context = canvas.getContext('2d')
  const history = []
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  return level => {
    if (level == null) history.length = 0
    else history.push(level)
    const width = canvas.clientWidth, height = canvas.clientHeight
    if (!width) return
    const scale = window.devicePixelRatio || 1
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    context.setTransform(scale, 0, 0, scale, 0, 0)
    context.fillStyle = getComputedStyle(canvas).color
    const bars = voiceBars(history, width, height, reduced.matches)
    if (history.length > bars.length) history.splice(0, history.length - bars.length)
    for (const { x, y, size, opacity } of bars) {
      context.globalAlpha = opacity
      context.beginPath()
      context.roundRect(x, y, 2, size, 1)
      context.fill()
    }
  }
}

// The recognizer never owns a draft. Bind its final result to the original
// selection and discard late events after navigation or cancellation.
export function createDictation(port, { editor, button, refresh, notice, submit, workspace }) {
  let take, held
  button.hidden = !port
  if (!port) return {}
  button.setAttribute('aria-keyshortcuts', 'Meta+Shift+D')
  const meter = document.getElementById('voiceLevel')
  const draw = levelLine(meter)
  const icon = button.querySelector('svg')
  const stopIcon = document.querySelector('#cancel svg').cloneNode(true)
  const labels = {
    preparing: '正在准备语音输入…', recording: '停止并转写（Esc 取消）',
    transcribing: '正在转写…', idle: '语音输入（⌘⇧D，按住说话或轻按切换）',
  }

  function paint() {
    const phase = take?.phase || 'idle'
    meter.hidden = phase !== 'recording'
    if (!meter.hidden) draw(null)
    button.dataset.phase = phase
    button.title = labels[phase]
    button.setAttribute('aria-label', labels[phase])
    button.setAttribute('aria-busy', String(['preparing', 'transcribing'].includes(phase)))
    button.replaceChildren(phase === 'idle' ? icon : phase === 'recording' ? stopIcon : document.createElement('span'))
    editor.readOnly = !!take
    if (!take) notice('')
    else notice(phase === 'recording' ? '正在听写 · Esc 取消' : labels[phase])
  }

  function end(message = '') {
    take = null
    paint()
    if (message) notice(message, true)
    refresh()
  }

  function send(action) {
    const id = take.id
    port.postMessage({ action, id }).catch(error => {
      if (id === take?.id) end(error.message || '无法启动语音输入。')
    })
  }

  function cancel() {
    if (!take) return
    send('cancel')
    end()
  }

  function stop(submitAfter = false, alternate = false) {
    if (take?.phase !== 'recording') return
    Object.assign(take, { phase: 'transcribing', submitAfter, alternate })
    paint()
    refresh()
    send('stop')
  }

  button.onclick = () => {
    if (take) return stop()
    held = null
    editor.focus({ preventScroll: true })
    take = { id: crypto.randomUUID(), phase: 'preparing', start: editor.selectionStart,
      end: editor.selectionEnd, original: editor.value }
    paint()
    refresh()
    send('start')
  }
  window.workSpeechEvent = async ({ id, phase, text, level }) => {
    if (!take || take.id !== id) return
    if (phase === 'level') {
      if (take.phase === 'recording') draw(level)
      return
    }
    if (phase === 'error') return end(text || '语音识别失败。')
    if (phase === 'cancelled') return end()
    if (phase === 'partial') {
      if (take.phase === 'recording') notice(text + ' · Esc 取消')
      return
    }
    if (phase === 'recording' || phase === 'transcribing') {
      take.phase = phase
      if (phase === 'recording' && take.released) return stop()
      paint()
      refresh()
      return
    }
    if (phase !== 'final') return
    const saved = take
    const { state, thread } = workspace.view()
    if (state.textGeneration?.cleanup && thread && text?.trim()) {
      notice('正在整理转写文本…')
      try {
        const result = await workspace.providers({ action:'textGenerators', op:'speech', threadId:thread.id,
          provider:thread.provider, projectId:thread.projectId, text })
        if (result.text && result.text.length + saved.original.length - (saved.end - saved.start) <= editor.maxLength) {
          text = result.text
        }
      } catch { /* Preserve the original transcript on failure. */ }
      if (take !== saved || workspace.view().thread?.id !== thread.id) return
    }
    end()
    if (!text?.trim() || editor.value !== saved.original) return
    if (editor.value.length + text.length - (saved.end - saved.start) > editor.maxLength) {
      return notice('转写结果超出草稿长度上限，请缩短内容。' + text, true)
    }
    editor.setRangeText(text, saved.start, saved.end, 'end')
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    editor.focus({ preventScroll: true })
    if (saved.submitAfter) submit(saved.alternate)
  }
  document.addEventListener('keydown', event => {
    if (!take || event.isComposing || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    cancel()
  }, true)
  // T3 Code's auto mode treats a quick press as a toggle and a held
  // shortcut as push-to-talk. Bind keyup to the original recording.
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || !event.metaKey || !event.shiftKey ||
        event.ctrlKey || event.altKey || event.code !== 'KeyD' || !button.offsetWidth ||
        document.querySelector('dialog:modal, #modelMenu:not([hidden]), main[inert]')) return
    event.preventDefault()
    if (event.repeat || button.disabled) return
    if (take) return stop()
    button.click()
    if (take) held = { take, time: performance.now() }
  })
  function release() {
    const press = held
    held = null
    if (!press || take !== press.take || performance.now() - press.time < __WORK_COMPOSER__.holdThresholdMs) return
    if (take.phase === 'preparing') take.released = true
    else stop()
  }
  window.addEventListener('keyup', event => {
    if (event.code === 'KeyD' || !event.metaKey || !event.shiftKey) release()
  })
  window.addEventListener('blur', release)
  window.addEventListener('pagehide', cancel)
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel() })
  paint()
  return { cancel, stop, get phase() { return take?.phase } }
}
