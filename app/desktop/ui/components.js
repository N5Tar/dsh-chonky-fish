/**
 * ChonkyFish Desktop · Custom Apple-style Interactive Components
 *
 * 实现 Apple *Designing Fluid Interfaces* 的 Web 核心机制：
 *   - spring(): 物理弹簧求解器（临界阻尼默认 1.0，手势抛掷可用 0.8），支持中途重定向并继承当前速度；
 *   - project(): 指数衰减动量落点投影；
 *   - rubberband(): 渐进边界阻尼；
 *   - attachSheet(): 1:1 Pointer Events + setPointerCapture 物理抽屉；
 *   - attachSegmented() / attachPopover() / dialog() / toast()。
 */
(function (global) {
  'use strict'

  function prefersReducedMotion() {
    return typeof global.matchMedia === 'function' && global.matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  function project(velocityPxPerSec, decelerationRate) {
    var d = decelerationRate || 0.998
    return (velocityPxPerSec / 1000) * d / (1 - d)
  }

  function rubberband(overshoot, dimension, constant) {
    var c = constant == null ? 0.55 : constant
    if (!dimension) return 0
    return (overshoot * dimension * c) / (dimension + c * Math.abs(overshoot))
  }

  /**
   * Apple 风格两参数弹簧（dampingRatio, responseSeconds）。
   * 返回 { stop() }，随时可打断并在下一段把当前位置与速度交接下去。
   */
  function spring(from, to, opts) {
    var options = opts || {}
    var onUpdate = options.onUpdate || function () {}
    var onComplete = options.onComplete || function () {}
    if (prefersReducedMotion()) {
      onUpdate(to, 0)
      onComplete()
      return { stop: function () {}, value: function () { return to }, velocity: function () { return 0 } }
    }
    var dampingRatio = options.dampingRatio == null ? 1.0 : options.dampingRatio
    var response = Math.max(0.08, options.response == null ? 0.35 : options.response)
    var omega = (2 * Math.PI) / response
    var stiffness = omega * omega
    var damping = 2 * dampingRatio * omega

    var x = from
    var v = options.velocity || 0
    var stopped = false
    var rafId = 0
    var last = performance.now()

    function step(now) {
      if (stopped) return
      var dt = Math.min(0.032, Math.max(0.001, (now - last) / 1000))
      last = now
      var force = -stiffness * (x - to) - damping * v
      v += force * dt
      x += v * dt
      onUpdate(x, v)
      if (Math.abs(to - x) < 0.35 && Math.abs(v) < 6) {
        x = to
        v = 0
        onUpdate(to, 0)
        stopped = true
        onComplete()
        return
      }
      rafId = requestAnimationFrame(step)
    }
    rafId = requestAnimationFrame(step)
    return {
      stop: function () { stopped = true; cancelAnimationFrame(rafId) },
      value: function () { return x },
      velocity: function () { return v },
    }
  }

  var toastEl = null
  var toastTimer = null
  function ensureToast() {
    if (toastEl && document.body.contains(toastEl)) return toastEl
    toastEl = document.getElementById('cf-toast-global')
    if (!toastEl) {
      toastEl = document.createElement('div')
      toastEl.id = 'cf-toast-global'
      toastEl.className = 'cf-toast'
      toastEl.setAttribute('role', 'status')
      toastEl.setAttribute('aria-live', 'polite')
      document.body.appendChild(toastEl)
    }
    return toastEl
  }

  function toast(text, tone) {
    if (!text) return
    var el = ensureToast()
    el.textContent = String(text)
    if (tone) el.setAttribute('data-tone', tone)
    else el.removeAttribute('data-tone')
    el.classList.add('is-visible')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () {
      if (el) el.classList.remove('is-visible')
    }, 2400)
  }

  function attachPopover(detailsEl) {
    if (!detailsEl || detailsEl.__cfPopoverBound) return { destroy: function () {} }
    detailsEl.__cfPopoverBound = true
    function onClick(event) {
      if (detailsEl.open && !detailsEl.contains(event.target)) detailsEl.open = false
    }
    function onKeydown(event) {
      if (event.key === 'Escape' && detailsEl.open) detailsEl.open = false
    }
    document.addEventListener('click', onClick)
    document.addEventListener('keydown', onKeydown)
    return {
      destroy: function () {
        document.removeEventListener('click', onClick)
        document.removeEventListener('keydown', onKeydown)
        detailsEl.__cfPopoverBound = false
      },
    }
  }

  function attachSegmented(container, onChange) {
    if (!container) return { sync: function () {}, destroy: function () {} }
    var thumb = container.querySelector('.cf-seg-thumb')
    if (!thumb) {
      thumb = document.createElement('span')
      thumb.className = 'cf-seg-thumb'
      thumb.setAttribute('aria-hidden', 'true')
      container.insertBefore(thumb, container.firstChild)
    }
    var buttons = Array.prototype.slice.call(container.querySelectorAll('.cf-seg-btn'))
    function moveThumb() {
      var active = container.querySelector('.cf-seg-btn.is-active') || buttons[0]
      if (!active) return
      var offset = active.offsetLeft - 3
      thumb.style.width = active.offsetWidth + 'px'
      thumb.style.transform = 'translateX(' + offset + 'px)'
    }
    var clickBindings = buttons.map(function (btn) {
      var handler = function () {
        buttons.forEach(function (b) {
          var isMe = b === btn
          b.classList.toggle('is-active', isMe)
          b.setAttribute('aria-selected', isMe ? 'true' : 'false')
        })
        moveThumb()
        if (typeof onChange === 'function') onChange(btn.getAttribute('data-seg-value') || btn.textContent, btn)
      }
      btn.addEventListener('click', handler)
      return [btn, handler]
    })
    var ro = null
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(moveThumb)
      ro.observe(container)
    }
    requestAnimationFrame(moveThumb)
    return {
      sync: moveThumb,
      destroy: function () {
        clickBindings.forEach(function (pair) { pair[0].removeEventListener('click', pair[1]) })
        if (ro) ro.disconnect()
      },
    }
  }

  /**
   * 1:1 指针拖拽物理抽屉 Sheet（支持中途抓起打断、速度投影与边界橡皮筋）。
   */
  function attachSheet(backdropEl) {
    if (!backdropEl) return null
    var sheetEl = backdropEl.querySelector('.cf-sheet')
    if (!sheetEl) return null
    var y = 600
    var activeSpring = null
    var dragging = false
    var grabOffset = 0
    var history = []

    function setY(nextY) {
      y = nextY
      sheetEl.style.transform = 'translateY(' + nextY.toFixed(2) + 'px)'
    }

    function animateTo(target, velocity, underDamped, onDone) {
      if (activeSpring) activeSpring.stop()
      activeSpring = spring(y, target, {
        velocity: velocity || 0,
        dampingRatio: underDamped ? 0.82 : 1.0,
        response: 0.34,
        onUpdate: function (val) { setY(val) },
        onComplete: function () { activeSpring = null; if (onDone) onDone() },
      })
    }

    function open() {
      backdropEl.hidden = false
      backdropEl.classList.add('is-open')
      if (y > 400) setY(Math.max(360, sheetEl.offsetHeight || 420))
      animateTo(0, 0, false)
    }

    function close(velocity) {
      backdropEl.classList.remove('is-open')
      var target = Math.max(360, (sheetEl.offsetHeight || 420) + 40)
      animateTo(target, velocity || 0, false, function () {
        backdropEl.hidden = true
      })
    }

    function onPointerDown(event) {
      if (event.target.closest('button, input, select, textarea, a')) return
      if (activeSpring) { activeSpring.stop(); activeSpring = null }
      dragging = true
      grabOffset = event.clientY - y
      history = [{ y: y, t: performance.now() }]
      try { sheetEl.setPointerCapture(event.pointerId) } catch {}
    }

    function onPointerMove(event) {
      if (!dragging) return
      var rawY = event.clientY - grabOffset
      var dim = sheetEl.offsetHeight || 360
      var nextY = rawY < 0 ? -rubberband(-rawY, dim, 0.35) : rawY
      setY(nextY)
      var now = performance.now()
      history.push({ y: nextY, t: now })
      while (history.length > 6 || (history.length > 2 && now - history[0].t > 120)) history.shift()
    }

    function finishDrag() {
      if (!dragging) return
      dragging = false
      var velocity = 0
      if (history.length >= 2) {
        var first = history[0], last = history[history.length - 1]
        var dt = Math.max(8, last.t - first.t)
        velocity = ((last.y - first.y) / dt) * 1000
      }
      var dismissY = Math.max(180, (sheetEl.offsetHeight || 360) * 0.55)
      var projected = y + project(velocity, 0.996)
      if (projected > dismissY || y > dismissY) close(velocity)
      else animateTo(0, velocity, Math.abs(velocity) > 220)
    }

    function onBackdropClick(event) {
      if (event.target === backdropEl) close(0)
    }
    function onKeydown(event) {
      if (event.key === 'Escape' && backdropEl.classList.contains('is-open')) close(0)
    }

    sheetEl.addEventListener('pointerdown', onPointerDown)
    sheetEl.addEventListener('pointermove', onPointerMove)
    sheetEl.addEventListener('pointerup', finishDrag)
    sheetEl.addEventListener('pointercancel', finishDrag)
    backdropEl.addEventListener('click', onBackdropClick)
    document.addEventListener('keydown', onKeydown)

    return {
      open: open,
      close: close,
      destroy: function () {
        if (activeSpring) { activeSpring.stop(); activeSpring = null }
        sheetEl.removeEventListener('pointerdown', onPointerDown)
        sheetEl.removeEventListener('pointermove', onPointerMove)
        sheetEl.removeEventListener('pointerup', finishDrag)
        sheetEl.removeEventListener('pointercancel', finishDrag)
        backdropEl.removeEventListener('click', onBackdropClick)
        document.removeEventListener('keydown', onKeydown)
      },
    }
  }

  function dialog(opts) {
    var options = opts || {}
    return new Promise(function (resolve) {
      var backdrop = document.createElement('div')
      backdrop.className = 'cf-dialog-backdrop'
      backdrop.innerHTML =
        '<div class="cf-dialog-card" role="dialog" aria-modal="true">' +
          '<h3 class="cf-dialog-title"></h3>' +
          '<p class="cf-dialog-body"></p>' +
          '<div class="cf-dialog-actions">' +
            '<button type="button" class="cf-btn is-ghost is-sm" data-cf-cancel></button>' +
            '<button type="button" class="cf-btn is-sm" data-cf-ok></button>' +
          '</div>' +
        '</div>'
      backdrop.querySelector('.cf-dialog-title').textContent = options.title || '确认操作'
      backdrop.querySelector('.cf-dialog-body').textContent = options.message || ''
      var cancelBtn = backdrop.querySelector('[data-cf-cancel]')
      var okBtn = backdrop.querySelector('[data-cf-ok]')
      cancelBtn.textContent = options.cancelLabel || '取消'
      okBtn.textContent = options.okLabel || '确定'
      okBtn.classList.add(options.destructive ? 'is-danger' : 'is-primary')
      document.body.appendChild(backdrop)
      requestAnimationFrame(function () { backdrop.classList.add('is-open'); okBtn.focus() })

      function finish(val) {
        document.removeEventListener('keydown', onKey)
        backdrop.classList.remove('is-open')
        setTimeout(function () { backdrop.remove() }, prefersReducedMotion() ? 0 : 180)
        resolve(val)
      }
      function onKey(event) {
        if (event.key === 'Escape') finish(false)
      }
      cancelBtn.addEventListener('click', function () { finish(false) })
      okBtn.addEventListener('click', function () { finish(true) })
      backdrop.addEventListener('click', function (event) { if (event.target === backdrop) finish(false) })
      document.addEventListener('keydown', onKey)
    })
  }

  function initAll() {
    document.querySelectorAll('.desktop-notice-wrap, .cf-popover').forEach(attachPopover)
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initAll)
  else initAll()

  global.ChonkyFishUI = {
    spring: spring,
    project: project,
    rubberband: rubberband,
    toast: toast,
    dialog: dialog,
    attachPopover: attachPopover,
    attachSegmented: attachSegmented,
    attachSheet: attachSheet,
  }
})(typeof window !== 'undefined' ? window : globalThis)
