import { trackSafePolygon } from './algorithms/safe-polygon.ts'
import { tooltipPlacement } from './algorithms/link-tooltip.js'

// T3 Code's SharedTooltipProvider, shared across independent Markdown roots
// and the plain DOM links in tool steps and diffs. See T3-LICENSE.txt.
const OPEN_DELAY_MS = 600, REOPEN_WINDOW_MS = 400, CLOSE_GRACE_MS = 100

export function installLinkTooltip() {
  const popup = document.createElement('div')
  popup.id = 'work-link-tooltip'
  popup.dir = 'ltr'
  popup.setAttribute('role', 'tooltip')
  let anchor, timer, guard, pending, dragging = false, closedAt = -Infinity

  // Folding a turn or switching threads can remove the link without a pointerleave.
  const changes = new MutationObserver(() => {
    if (!anchor?.isConnected || anchor.closest('[hidden]') || anchor.dataset.linkTooltip !== popup.textContent) close()
  })

  function hold() {
    clearTimeout(timer)
    guard?.stop()
    guard = pending = null
  }

  function close() {
    hold()
    changes.disconnect()
    if (popup.isConnected) {
      closedAt = performance.now()
      anchor.removeAttribute('aria-describedby')
      popup.remove()
    }
    dragging = false
    anchor = null
  }

  function open() {
    if (!anchor?.isConnected || !anchor.dataset.linkTooltip) return close()
    const rect = anchor.getBoundingClientRect()
    if (!rect.width || !rect.height) return close()
    popup.textContent = anchor.dataset.linkTooltip
    popup.classList.toggle('path', anchor.protocol === 'file:')
    popup.style.maxHeight = ''
    const layer = anchor.closest('dialog:modal') || document.body
    layer.append(popup)
    const toolbarHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--work-toolbar-height'))
    const position = tooltipPlacement(rect, popup.getBoundingClientRect(), innerWidth, innerHeight, toolbarHeight)
    if (!position) return close()
    popup.dataset.side = position.side
    popup.style.left = position.left + 'px'
    popup.style.top = position.top + 'px'
    popup.style.maxHeight = position.maxHeight + 'px'
    popup.scrollTop = 0
    anchor.setAttribute('aria-describedby', popup.id)
    changes.observe(document.body, { subtree: true, childList: true, attributeFilter: ['hidden', 'data-link-tooltip'] })
  }

  function show(link, immediate = false) {
    if (dragging) return
    if (link === anchor && popup.isConnected) return hold()
    close()
    anchor = link
    if (immediate || performance.now() - closedAt < REOPEN_WINDOW_MS) open()
    else timer = setTimeout(open, OPEN_DELAY_MS)
  }

  function hideSoon() {
    hold()
    if (!dragging) timer = setTimeout(close, CLOSE_GRACE_MS)
  }

  // Capture enter/leave on the link itself, ignoring transitions between
  // its icon, inline code, and label.
  document.addEventListener('pointerenter', event => {
    const link = event.target
    if (event.pointerType === 'touch' || !link.dataset?.linkTooltip) return
    if (guard && link !== anchor) pending = link
    else show(link)
  }, true)
  document.addEventListener('pointerleave', event => {
    if (event.target === pending) pending = null
    if (event.target !== anchor || dragging) return
    if (!popup.isConnected) return close()
    hold()
    const tracker = trackSafePolygon({
      reference: anchor, floating: popup, side: popup.dataset.side,
      origin: { x: event.clientX, y: event.clientY }, leaveEvent: event,
      onLand: hold,
      onClose() {
        if (pending?.isConnected) show(pending)
        else close()
      },
    })
    if (tracker.active) guard = tracker
  }, true)
  popup.addEventListener('pointerenter', hold)
  popup.addEventListener('pointerleave', hideSoon)

  // Leave selection and Command-C to WebKit. Keep a drag alive across the
  // edge of the popup, even when the pointer passes over another link.
  document.addEventListener('pointerdown', event => {
    if (popup.contains(event.target)) {
      hold()
      dragging = true
    } else {
      close()
      closedAt = -Infinity
    }
  }, true)
  document.addEventListener('pointerup', event => {
    if (!dragging) return
    dragging = false
    const selection = getSelection()
    if (!popup.contains(event.target) && (selection.isCollapsed || !popup.contains(selection.anchorNode))) hideSoon()
  }, true)
  document.addEventListener('pointercancel', close, true)
  document.addEventListener('focusin', event => {
    if (event.target.dataset?.linkTooltip && event.target.matches(':focus-visible')) show(event.target, true)
  })
  document.addEventListener('focusout', event => {
    if (event.target === anchor && !dragging) hideSoon()
  })
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !popup.isConnected) return
    event.preventDefault()
    event.stopPropagation()
    close()
  }, true)
  document.addEventListener('scroll', event => {
    if (anchor && event.target.contains(anchor)) close()
  }, true)
  window.addEventListener('blur', close)
  window.addEventListener('resize', close)
}
