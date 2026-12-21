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

  var activeDropdownClose = null
  var dropdownIdSeq = 0
  var CHEVRON_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 6.2 8 3.2 11 6.2M5 9.8 8 12.8 11 9.8"/></svg>'
  var CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8.4 6.5 11.7 12.8 4.8"/></svg>'

  /**
   * Apple macOS Pop-Up Button 渐进增强：
   * 保留底层 <select>（表单提交、.value 读写、change 事件完全兼容），
   * 将菜单挂在当前对话框或 body，支持键盘操作。
   */
  function enhanceSelect(selectEl) {
    if (!selectEl || selectEl.tagName !== 'SELECT') return null
    if (selectEl.hasAttribute('data-cf-native')) return null
    if (selectEl.__cfDropdownHandle) return selectEl.__cfDropdownHandle
    if (!selectEl.parentNode) return null

    var wrap = document.createElement('div')
    wrap.className = 'cf-dropdown'
    if (selectEl.classList.contains('desktop-model-select') || selectEl.getAttribute('data-cf-size') === 'sm') {
      wrap.classList.add('is-compact')
    }
    if (selectEl.style && selectEl.style.maxWidth) wrap.style.maxWidth = selectEl.style.maxWidth
    if (selectEl.style && selectEl.style.width) wrap.style.width = selectEl.style.width

    var trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.className = 'cf-dropdown-trigger'
    trigger.setAttribute('role', 'combobox')
    trigger.setAttribute('aria-haspopup', 'listbox')
    trigger.setAttribute('aria-expanded', 'false')
    var menuId = 'cf-dropdown-menu-' + (++dropdownIdSeq)
    trigger.setAttribute('aria-controls', menuId)
    var ariaLabel = selectEl.getAttribute('aria-label')
    if (ariaLabel) trigger.setAttribute('aria-label', ariaLabel)

    var labelEl = document.createElement('span')
    labelEl.className = 'cf-dropdown-label'
    var chevronEl = document.createElement('span')
    chevronEl.className = 'cf-dropdown-chevron'
    chevronEl.setAttribute('aria-hidden', 'true')
    chevronEl.innerHTML = CHEVRON_SVG
    trigger.appendChild(labelEl)
    trigger.appendChild(chevronEl)

    selectEl.parentNode.insertBefore(wrap, selectEl)
    wrap.appendChild(selectEl)
    wrap.appendChild(trigger)
    selectEl.classList.add('cf-select-native')
    selectEl.tabIndex = -1
    selectEl.setAttribute('aria-hidden', 'true')

    var menu = null
    var isOpen = false
    var activeIdx = -1
    var menuHost = null
    var optionButtons = []
    var closeTimer = null
    var typeahead = ''
    var typeaheadTimer = null

    function currentOption() {
      var idx = selectEl.selectedIndex
      if (idx >= 0 && selectEl.options && selectEl.options[idx]) return selectEl.options[idx]
      return selectEl.options && selectEl.options[0] ? selectEl.options[0] : null
    }

    function syncTrigger() {
      var opt = currentOption()
      var label = opt ? (opt.textContent || opt.label || '') : ''
      if (labelEl.textContent !== label) labelEl.textContent = label
      trigger.disabled = Boolean(selectEl.disabled)
      wrap.hidden = Boolean(selectEl.hidden)
      if (isOpen && (trigger.disabled || wrap.hidden)) close(false)
    }

    function setActive(nextIdx) {
      activeIdx = optionButtons[nextIdx] ? nextIdx : -1
      if (optionButtons[activeIdx]) trigger.setAttribute('aria-activedescendant', optionButtons[activeIdx].id)
      else trigger.removeAttribute('aria-activedescendant')
      optionButtons.forEach(function (btn, i) {
        btn.classList.toggle('is-active', i === activeIdx)
      })
      if (activeIdx >= 0 && optionButtons[activeIdx] && typeof optionButtons[activeIdx].scrollIntoView === 'function') {
        optionButtons[activeIdx].scrollIntoView({ block: 'nearest' })
      }
    }

    function findNextEnabled(startIdx, step) {
      var len = optionButtons.length
      if (!len) return -1
      var i = startIdx
      for (var n = 0; n < len; n += 1) {
        i = (i + step + len) % len
        if (!optionButtons[i].disabled) return i
      }
      return -1
    }

    function initialIndex() {
      var index = selectEl.selectedIndex
      return optionButtons[index] && !optionButtons[index].disabled ? index : findNextEnabled(-1, 1)
    }

    function commitOption(optIndex) {
      if (optIndex < 0 || !selectEl.options[optIndex] || selectEl.options[optIndex].disabled) return
      var prev = selectEl.value
      var nextVal = selectEl.options[optIndex].value
      selectEl.selectedIndex = optIndex
      syncTrigger()
      close(true)
      if (prev !== nextVal || String(nextVal).indexOf('__') === 0) {
        selectEl.dispatchEvent(new Event('change', { bubbles: true }))
      }
    }

    function buildMenuItems() {
      menu.innerHTML = ''
      optionButtons = []
      var children = Array.prototype.slice.call(selectEl.children || [])
      var flatIndex = 0

      function appendOpt(optEl, isFirstInSection) {
        var myFlatIndex = flatIndex++
        var val = optEl.value
        if (myFlatIndex > 0 && !isFirstInSection && (String(val).indexOf('__') === 0 || optEl.hasAttribute('data-cf-divider'))) {
          var sep = document.createElement('div')
          sep.className = 'cf-dropdown-sep'
          sep.setAttribute('role', 'separator')
          menu.appendChild(sep)
        }
        var btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'cf-dropdown-option'
        btn.id = menuId + '-' + myFlatIndex
        btn.tabIndex = -1
        btn.setAttribute('role', 'option')
        btn.disabled = Boolean(optEl.disabled || (optEl.parentNode && optEl.parentNode.disabled))
        var selected = myFlatIndex === selectEl.selectedIndex
        btn.setAttribute('aria-selected', selected ? 'true' : 'false')
        if (selected) btn.classList.add('is-selected')

        var check = document.createElement('span')
        check.className = 'cf-dropdown-check'
        check.setAttribute('aria-hidden', 'true')
        check.innerHTML = CHECK_SVG
        var txt = document.createElement('span')
        txt.className = 'cf-dropdown-option-text'
        txt.textContent = optEl.textContent || optEl.label || ''
        btn.appendChild(check)
        btn.appendChild(txt)

        var btnIdx = optionButtons.length
        btn.addEventListener('mouseenter', function () {
          if (!btn.disabled) setActive(btnIdx)
        })
        btn.addEventListener('click', function (event) {
          event.preventDefault()
          event.stopPropagation()
          commitOption(myFlatIndex)
        })
        optionButtons.push(btn)
        menu.appendChild(btn)
      }

      children.forEach(function (child, idx) {
        if (child.tagName === 'OPTGROUP') {
          if (idx > 0) {
            var sep = document.createElement('div')
            sep.className = 'cf-dropdown-sep'
            sep.setAttribute('role', 'separator')
            menu.appendChild(sep)
          }
          if (child.label) {
            var grp = document.createElement('div')
            grp.className = 'cf-dropdown-group'
            grp.textContent = child.label
            menu.appendChild(grp)
          }
          Array.prototype.slice.call(child.children || []).forEach(function (o, i) {
            if (o.tagName === 'OPTION') appendOpt(o, i === 0)
          })
        } else if (child.tagName === 'OPTION') {
          appendOpt(child, false)
        }
      })
    }

    function positionMenu() {
      if (!menu) return
      var rect = trigger.getBoundingClientRect()
      var vw = window.innerWidth || document.documentElement.clientWidth || 1024
      var vh = window.innerHeight || document.documentElement.clientHeight || 768
      var minW = Math.min(Math.max(Math.round(rect.width), 168), vw - 16)
      menu.style.minWidth = minW + 'px'
      var menuW = menu.offsetWidth || minW
      var left = Math.min(Math.max(8, rect.left), Math.max(8, vw - menuW - 8))
      menu.style.left = Math.round(left) + 'px'

      var spaceBelow = vh - rect.bottom - 12
      var spaceAbove = rect.top - 12
      var naturalH = menu.scrollHeight || 180
      var flip = spaceBelow < Math.min(naturalH, 220) && spaceAbove > spaceBelow
      menu.classList.toggle('is-flipped', flip)
      if (flip) {
        var maxHUp = Math.max(120, Math.min(300, spaceAbove))
        menu.style.maxHeight = Math.round(maxHUp) + 'px'
        var renderedH = Math.min(naturalH, maxHUp)
        menu.style.top = Math.round(Math.max(8, rect.top - renderedH - 6)) + 'px'
      } else {
        var maxHDown = Math.max(120, Math.min(300, spaceBelow))
        menu.style.maxHeight = Math.round(maxHDown) + 'px'
        menu.style.top = Math.round(rect.bottom + 6) + 'px'
      }
    }

    function onDocPointerDown(event) {
      if (!isOpen) return
      if (wrap.contains(event.target) || (menu && menu.contains(event.target))) return
      close(false)
    }
    function onDocScroll(event) {
      if (!isOpen) return
      if (menu && menu.contains(event.target)) return
      close(false)
    }
    function onWindowResize() {
      if (isOpen) close(false)
    }
    function onDocKeydown(event) {
      if (!isOpen || event.isComposing) return
      // Consume menu navigation before the containing dialog or sidebar handles it.
      if (['Escape','ArrowDown','ArrowUp','Home','End','Enter',' '].includes(event.key) ||
          (event.key?.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey)) {
        event.stopPropagation()
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        close(true)
      } else if (event.key === 'Tab') {
        close(false)
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActive(findNextEnabled(activeIdx < 0 ? -1 : activeIdx, 1))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActive(findNextEnabled(activeIdx < 0 ? 0 : activeIdx, -1))
      } else if (event.key === 'Home') {
        event.preventDefault()
        setActive(findNextEnabled(-1, 1))
      } else if (event.key === 'End') {
        event.preventDefault()
        setActive(findNextEnabled(0, -1))
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        if (activeIdx >= 0) commitOption(activeIdx)
      } else if (event.key && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        typeahead += event.key.toLowerCase()
        clearTimeout(typeaheadTimer)
        typeaheadTimer = setTimeout(function () { typeahead = '' }, 650)
        for (var i = 0; i < optionButtons.length; i += 1) {
          if (!optionButtons[i].disabled && optionButtons[i].textContent.trim().toLowerCase().indexOf(typeahead) === 0) {
            setActive(i)
            break
          }
        }
      }
    }

    function open() {
      if (isOpen || selectEl.disabled || selectEl.hidden) return
      if (activeDropdownClose && activeDropdownClose !== close) activeDropdownClose(false)
      clearTimeout(closeTimer)
      if (!menu) {
        menu = document.createElement('div')
        menu.id = menuId
        menu.className = 'cf-dropdown-menu'
        menu.setAttribute('role', 'listbox')
        if (ariaLabel) menu.setAttribute('aria-label', ariaLabel)
      }
      buildMenuItems()
      // A modal makes body siblings inert. Keep the list inside the dialog
      // and promote it above its scroll/blur layers when WebKit supports it.
      menuHost = trigger.closest?.('dialog[open]') || document.body
      if (menu.parentNode !== menuHost) menuHost.appendChild(menu)
      menu.inert = false
      if (menuHost !== document.body) {
        menuHost.addEventListener('close', onHostClose)
        if (menu.showPopover) {
          menu.setAttribute('popover', 'manual')
          if (!menu.matches(':popover-open')) menu.showPopover()
        }
      }
      isOpen = true
      activeDropdownClose = close
      wrap.classList.add('is-open')
      trigger.setAttribute('aria-expanded', 'true')
      positionMenu()
      setActive(initialIndex())
      requestAnimationFrame(function () {
        if (menu && isOpen) menu.classList.add('is-open')
      })
      document.addEventListener('pointerdown', onDocPointerDown, true)
      document.addEventListener('scroll', onDocScroll, true)
      window.addEventListener('keydown', onDocKeydown, true)
      window.addEventListener('resize', onWindowResize)
    }

    function onHostClose() { close(false) }

    function close(restoreFocus) {
      if (!isOpen) return
      isOpen = false
      if (menuHost !== document.body) menuHost.removeEventListener('close', onHostClose)
      menuHost = null
      if (activeDropdownClose === close) activeDropdownClose = null
      wrap.classList.remove('is-open')
      trigger.setAttribute('aria-expanded', 'false')
      document.removeEventListener('pointerdown', onDocPointerDown, true)
      document.removeEventListener('scroll', onDocScroll, true)
      window.removeEventListener('keydown', onDocKeydown, true)
      trigger.removeAttribute('aria-activedescendant')
      window.removeEventListener('resize', onWindowResize)
      if (menu) {
        var closingMenu = menu
        closingMenu.inert = true
        closingMenu.classList.remove('is-open')
        clearTimeout(closeTimer)
        closeTimer = setTimeout(function () {
          if (!isOpen && closingMenu.parentNode) closingMenu.parentNode.removeChild(closingMenu)
          closingMenu.removeAttribute('popover')
        }, prefersReducedMotion() ? 0 : 170)
      }
      if (restoreFocus && typeof trigger.focus === 'function') trigger.focus()
    }

    function onTriggerClick(event) {
      event.preventDefault()
      if (isOpen) close(false)
      else open()
    }
    function onTriggerKeydown(event) {
      if (isOpen) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        open()
      }
    }
    // Labels can still activate their original control by forwarding clicks.
    function onNativeClick(event) {
      event.preventDefault()
      trigger.click()
    }
    function onNativeFocus() {
      if (typeof trigger.focus === 'function') trigger.focus()
    }
    function onNativeChange() {
      syncTrigger()
    }

    trigger.addEventListener('click', onTriggerClick)
    trigger.addEventListener('keydown', onTriggerKeydown)
    selectEl.addEventListener('click', onNativeClick)
    selectEl.addEventListener('focus', onNativeFocus)
    selectEl.addEventListener('change', onNativeChange)

    var patchedValue = false
    var patchedSelectedIndex = false
    var valueDesc = typeof HTMLSelectElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
      : null
    if (valueDesc && valueDesc.get && valueDesc.set && valueDesc.configurable) {
      try {
        Object.defineProperty(selectEl, 'value', {
          configurable: true,
          get: function () { return valueDesc.get.call(this) },
          set: function (v) {
            valueDesc.set.call(this, v)
            syncTrigger()
          },
        })
        patchedValue = true
      } catch {}
    }
    var indexDesc = typeof HTMLSelectElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex')
      : null
    if (indexDesc && indexDesc.get && indexDesc.set && indexDesc.configurable) {
      try {
        Object.defineProperty(selectEl, 'selectedIndex', {
          configurable: true,
          get: function () { return indexDesc.get.call(this) },
          set: function (idx) {
            indexDesc.set.call(this, idx)
            syncTrigger()
          },
        })
        patchedSelectedIndex = true
      } catch {}
    }

    var mo = null
    if (typeof MutationObserver === 'function') {
      mo = new MutationObserver(function (records) {
        syncTrigger()
        // Work snapshots repeatedly set disabled. Only option edits need a
        // rebuild, otherwise keyboard navigation would reset mid-selection.
        if (isOpen && records.some(function (r) { return r.target !== selectEl || r.type !== 'attributes' })) {
          buildMenuItems()
          positionMenu()
          setActive(initialIndex())
        }
      })
      mo.observe(selectEl, { childList: true, subtree: true, attributes: true, characterData: true })
    }

    syncTrigger()

    var handle = {
      open: open,
      close: function () { close(false) },
      sync: syncTrigger,
      destroy: function () {
        close(false)
        clearTimeout(closeTimer)
        clearTimeout(typeaheadTimer)
        if (mo) mo.disconnect()
        trigger.removeEventListener('click', onTriggerClick)
        trigger.removeEventListener('keydown', onTriggerKeydown)
        selectEl.removeEventListener('click', onNativeClick)
        selectEl.removeEventListener('focus', onNativeFocus)
        selectEl.removeEventListener('change', onNativeChange)
        if (patchedValue) { try { delete selectEl.value } catch {} }
        if (patchedSelectedIndex) { try { delete selectEl.selectedIndex } catch {} }
        if (menu && menu.parentNode) menu.parentNode.removeChild(menu)
        selectEl.classList.remove('cf-select-native')
        selectEl.removeAttribute('aria-hidden')
        selectEl.tabIndex = 0
        if (wrap.parentNode) {
          wrap.parentNode.insertBefore(selectEl, wrap)
          wrap.parentNode.removeChild(wrap)
        }
        delete selectEl.__cfDropdownHandle
      },
    }
    selectEl.__cfDropdownHandle = handle
    return handle
  }

  function enhanceAllSelects(root) {
    var scope = root && typeof root.querySelectorAll === 'function' ? root : document
    scope.querySelectorAll('select:not([data-cf-native])').forEach(enhanceSelect)
  }

  var bodySelectObserver = null
  function initAll() {
    var work = global.webkit?.messageHandlers?.openWork
    if (typeof global.chrome?.webview?.postMessage === 'function') {
      document.querySelectorAll('[data-open-work][data-webview2]').forEach(function (button) {
        button.hidden = false
        button.addEventListener('click', function () { global.chrome.webview.postMessage({ type: 'work.open' }) })
      })
    }
    if (typeof work?.postMessage === 'function') {
      document.querySelectorAll('[data-open-work]').forEach(function (button) {
        button.hidden = false
        button.addEventListener('click', function () {
          var view = button.dataset.openWork
          work.postMessage(view && view !== 'home' ? { view: view } : {})
        })
      })
    }
    document.querySelectorAll('.desktop-notice-wrap, .cf-popover').forEach(attachPopover)
    enhanceAllSelects(document)
    if (!bodySelectObserver && typeof MutationObserver === 'function' && document.body) {
      bodySelectObserver = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i += 1) {
          var added = mutations[i].addedNodes
          for (var j = 0; j < added.length; j += 1) {
            var node = added[j]
            if (!node || node.nodeType !== 1) continue
            if (node.tagName === 'SELECT') enhanceSelect(node)
            else if (typeof node.querySelectorAll === 'function' && !node.classList.contains('cf-dropdown')) {
              enhanceAllSelects(node)
            }
          }
        }
      })
      bodySelectObserver.observe(document.body, { childList: true, subtree: true })
    }
  }

  // The streaming workbench mounts its own controls. Avoid observing messages
  // and reparenting controls managed by React or rendered in Markdown.
  if (document.body?.dataset?.cfControls !== 'manual') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initAll)
    else initAll()
  }

  global.ChonkyFishUI = {
    spring: spring,
    project: project,
    rubberband: rubberband,
    toast: toast,
    dialog: dialog,
    attachPopover: attachPopover,
    attachSegmented: attachSegmented,
    attachSheet: attachSheet,
    enhanceSelect: enhanceSelect,
    enhanceAllSelects: enhanceAllSelects,
  }
})(typeof window !== 'undefined' ? window : globalThis)
