// Adapted from T3 Code's MarkdownTable.tsx (MIT, see ../T3-LICENSE.txt).
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { copyText } from './actions.js'
import { tableClipboard } from './algorithms/table.js'
import { tablePng } from './algorithms/table-png.js'

const formats = [
  ['markdown', '复制为 Markdown'], ['csv', '复制为 CSV'], ['tsv', '复制为 TSV'],
  ['html', '复制为 HTML 富文本'], ['chat', '复制到聊天应用'], ['png', '复制为 PNG'],
]

function CopyMenu({ trigger, onClose, onCopy }) {
  const menu = useRef(null)
  useLayoutEffect(() => {
    const popup = menu.current, button = trigger.current
    const rect = button.getBoundingClientRect()
    const above = rect.top - popup.offsetHeight - 5
    popup.style.left = Math.max(6, Math.min(rect.right - popup.offsetWidth, innerWidth - popup.offsetWidth - 6)) + 'px'
    popup.style.top = Math.max(6, Math.min(above >= 6 ? above : rect.bottom + 5, innerHeight - popup.offsetHeight - 6)) + 'px'
    popup.firstElementChild.focus({ preventScroll: true })
    function dismiss(event) {
      if (event.target === window || (!popup.contains(event.target) && !button.contains(event.target))) onClose()
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('focusin', dismiss)
    document.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('focusin', dismiss)
      document.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [])
  function navigate(event) {
    event.stopPropagation()
    const items = Array.from(menu.current.children)
    const index = items.indexOf(document.activeElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      trigger.current.focus({ preventScroll: true })
    } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
        (index + items.length + (event.key === 'ArrowUp' ? -1 : 1)) % items.length
      items[next].focus()
    }
  }
  const canCopyPng = typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function'
  return createPortal(
    <div ref={menu} role="menu" aria-label="复制表格" className="table-copy-menu" onKeyDown={navigate}>
      {formats.map(([id, label]) => id === 'png' && !canCopyPng ? null :
        <button key={id} type="button" role="menuitem" tabIndex={-1} data-format={id} onClick={() => onCopy(id)}>{label}</button>)}
    </div>, trigger.current?.closest('dialog') ?? document.body)
}

export function MarkdownTable({ node, children, ...props }) {
  const table = useRef(null), trigger = useRef(null), timer = useRef()
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => () => clearTimeout(timer.current), [])
  async function copy(format) {
    setOpen(false)
    trigger.current.focus({ preventScroll: true })
    let ok
    try {
      if (format === 'png') {
        // WKWebView requires the clipboard call in the click, before encoding resolves.
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': tablePng(table.current) })])
        ok = true
      } else {
        const { text, html } = tableClipboard(table.current, format)
        ok = await copyText(text, html)
      }
    } catch { ok = false }
    if (!trigger.current) return
    setStatus(ok ? '已复制' : '复制失败')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setStatus(''), 1200)
  }
  const label = status || '复制表格'
  return <div className="chat-markdown-table-container">
    <div className="table-scroll">
      <table {...props} ref={table}>{children}</table>
    </div>
    <div className="table-actions">
      <button ref={trigger} type="button" className="tool-icon" aria-label={label} title={label}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={status === '已复制' ? 'M4 12l5 5L20 6' :
          status ? 'M5 5l14 14M5 19L19 5' : 'M9 9h12v12H9zM5 15H3V3h12v2'} /></svg>
      </button>
      {open && <CopyMenu trigger={trigger} onClose={() => setOpen(false)} onCopy={copy} />}
    </div>
  </div>
}
