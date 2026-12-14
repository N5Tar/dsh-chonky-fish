// Clipboard writes originate only in the renderer's own copy controls.
export async function copyText(text, html) {
  try {
    if (html && window.ClipboardItem && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })])
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const copy = event => {
        event.preventDefault()
        event.clipboardData.setData('text/plain', text)
        if (html) event.clipboardData.setData('text/html', html)
      }
      document.addEventListener('copy', copy, true)
      try { return document.execCommand('copy') }
      finally { document.removeEventListener('copy', copy, true) }
    }
    return true
  } catch { return false }
}
