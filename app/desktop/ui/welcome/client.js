import css from './welcome.css'
import {
  createBubbleBatch,
  createRipple,
  isHostPageReady,
  resolveWelcomePlan,
  stepPondState,
  welcomeCopy,
} from './algorithms/choreography.js'

const spec = __WELCOME__
const FRAMES = __WELCOME_FRAMES__

function detectSurface() {
  return document.getElementById('workSettings') || document.getElementById('conversation') ? 'work' : 'companion'
}

function request(action, data = {}) {
  const handler = window.webkit?.messageHandlers?.fishWelcome
  if (!handler) return Promise.resolve(null)
  return Promise.resolve(handler.postMessage({ action, ...data })).catch(() => null)
}

function createSheet(text) {
  const style = new CSSStyleSheet()
  style.replaceSync(text)
  return style
}

function syncThemeAttribute(host) {
  const mode = document.documentElement.dataset.fish
  if (mode === 'dark' || mode === 'light') host.setAttribute('data-theme', mode)
  else host.removeAttribute('data-theme')
}

function mountCurtain(plan) {
  if (document.getElementById('cf-launch-curtain')) return
  Object.values(FRAMES).flat().forEach(src => {
    const img = new Image()
    img.src = src
  })

  const copy = welcomeCopy(plan.locale, plan.mode, plan.surface, plan.workAvailable)
  const host = document.createElement('div')
  host.id = 'cf-launch-curtain'
  host.setAttribute('role', 'region')
  host.setAttribute('aria-label', copy.title)
  syncThemeAttribute(host)

  const onAppearanceChange = () => syncThemeAttribute(host)
  document.addEventListener('fish-appearance-change', onAppearanceChange)

  const shadow = host.attachShadow({ mode: 'open' })
  shadow.adoptedStyleSheets = [createSheet(css)]

  const curtain = document.createElement('div')
  curtain.className = 'curtain' + (plan.reducedMotion ? ' is-reduced' : '')
  curtain.style.setProperty('--fade-ms', plan.timings.fadeOutMs + 'ms')

  const doorsMarkup = plan.mode === 'first'
    ? `<div class="dual-doors">
        <button type="button" class="door-card" data-surface="companion">
          <span class="door-badge" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z"/></svg>
          </span>
          <span class="door-text">
            <strong id="door-comp-title"></strong>
            <span id="door-comp-desc"></span>
          </span>
          <svg class="door-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <button type="button" class="door-card" data-surface="work" ${plan.workAvailable ? '' : 'disabled'}>
          <span class="door-badge" aria-hidden="true">
            <svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M8 10l2.5 2L8 14m4.5 0H16"/></svg>
          </span>
          <span class="door-text">
            <strong id="door-work-title"></strong>
            <span id="door-work-desc"></span>
          </span>
          <svg class="door-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>`
    : `<div class="loading-pill" role="status" aria-live="polite">
        <span class="loading-bar" aria-hidden="true"></span>
        <span id="loading-status"></span>
      </div>`

  curtain.innerHTML = `
    <canvas class="pond"></canvas>
    <div class="top-bar">
      <button type="button" class="skip-btn" id="skip-btn"></button>
    </div>
    <div class="hero-rig" id="hero-rig">
      <div class="halo"></div>
      <div class="water-shadow"></div>
      <img class="fish-sprite" id="fish-sprite" alt="" src="">
      <div class="greet-bubble" id="greet-bubble"></div>
    </div>
    <div class="copy-block">
      <div class="eyebrow" id="eyebrow"></div>
      <h1 id="title"></h1>
      <p class="sub" id="subtitle"></p>
    </div>
    <div class="actions-slot">${doorsMarkup}</div>
  `
  shadow.append(curtain)
  ;(document.body || document.documentElement).append(host)

  const canvas = shadow.querySelector('canvas.pond')
  const ctx = canvas.getContext('2d')
  const rig = shadow.getElementById('hero-rig')
  const sprite = shadow.getElementById('fish-sprite')
  const bubble = shadow.getElementById('greet-bubble')
  const skipBtn = shadow.getElementById('skip-btn')

  sprite.src = FRAMES.wave[0]
  skipBtn.textContent = copy.skip
  bubble.textContent = copy.bubble
  shadow.getElementById('eyebrow').textContent = copy.eyebrow
  shadow.getElementById('title').textContent = copy.title
  shadow.getElementById('subtitle').textContent = copy.subtitle
  if (plan.mode === 'first') {
    shadow.getElementById('door-comp-title').textContent = copy.companionTitle
    shadow.getElementById('door-comp-desc').textContent = copy.companionDesc
    shadow.getElementById('door-work-title').textContent = copy.workTitle
    shadow.getElementById('door-work-desc').textContent = copy.workDesc
  } else {
    shadow.getElementById('loading-status').textContent = copy.statusText
  }

  let ripples = []
  let particles = []
  let timers = []
  let spriteTimer = null
  let rafId = null
  let entranceRunning = true
  let dismissed = false
  let minElapsed = false
  let hostReady = false
  let observer = null

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const rect = curtain.getBoundingClientRect()
    canvas.width = Math.max(1, Math.floor(rect.width * dpr))
    canvas.height = Math.max(1, Math.floor(rect.height * dpr))
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }
  window.addEventListener('resize', resize)
  resize()

  function rigBase() {
    return {
      x: rig.offsetLeft + rig.offsetWidth / 2,
      y: rig.offsetTop + rig.offsetHeight - 12,
    }
  }

  function drawPond(now) {
    if (dismissed) return
    const rect = curtain.getBoundingClientRect()
    ctx.clearRect(0, 0, rect.width, rect.height)
    const stepped = stepPondState(ripples, particles, now)
    ripples = stepped.ripples
    particles = stepped.particles

    for (const rp of ripples) {
      ctx.save()
      ctx.beginPath()
      ctx.ellipse(rp.x, rp.y, rp.rx, rp.ry, 0, 0, Math.PI * 2)
      ctx.strokeStyle = `rgba(34, 136, 238, ${rp.currentAlpha.toFixed(3)})`
      ctx.lineWidth = rp.lineWidth
      ctx.stroke()
      ctx.restore()
    }

    for (const p of particles) {
      ctx.save()
      if (p.sparkle) {
        ctx.translate(p.x, p.y)
        const s = p.size * 1.25
        ctx.fillStyle = `rgba(52, 148, 246, ${(0.44 * p.fade).toFixed(3)})`
        ctx.beginPath()
        ctx.moveTo(0, -s)
        ctx.quadraticCurveTo(0, 0, s, 0)
        ctx.quadraticCurveTo(0, 0, 0, s)
        ctx.quadraticCurveTo(0, 0, -s, 0)
        ctx.quadraticCurveTo(0, 0, 0, -s)
        ctx.fill()
      } else {
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
        ctx.strokeStyle = `rgba(46, 140, 236, ${(0.36 * p.fade).toFixed(3)})`
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.42 * p.fade).toFixed(3)})`
        ctx.lineWidth = 1
        ctx.fill()
        ctx.stroke()
      }
      ctx.restore()
    }

    if (ripples.length || particles.length || entranceRunning) {
      rafId = requestAnimationFrame(drawPond)
    } else {
      rafId = null
    }
  }

  function ensureLoop() {
    if (!rafId && !dismissed) rafId = requestAnimationFrame(drawPond)
  }

  function clearAllTimers() {
    timers.forEach(clearTimeout)
    timers = []
    if (spriteTimer) {
      clearTimeout(spriteTimer)
      spriteTimer = null
    }
  }

  function playSpriteSequence(list, durations, onDone) {
    if (spriteTimer) clearTimeout(spriteTimer)
    let idx = 0
    function next() {
      if (dismissed) return
      sprite.src = list[idx]
      const wait = durations[idx] || 150
      idx++
      if (idx < list.length) spriteTimer = setTimeout(next, wait)
      else if (onDone) spriteTimer = setTimeout(onDone, wait)
    }
    next()
  }

  function startIdleLoop() {
    if (dismissed) return
    if (plan.reducedMotion) {
      sprite.src = FRAMES.wave[2]
      return
    }
    function cycle() {
      if (dismissed) return
      playSpriteSequence(FRAMES.idle, [1750, 140, 1550], () => {
        spriteTimer = setTimeout(cycle, 550)
      })
    }
    cycle()
  }

  function cleanupAndRemove() {
    if (rafId) cancelAnimationFrame(rafId)
    rafId = null
    observer?.disconnect()
    window.removeEventListener('resize', resize)
    window.removeEventListener('keydown', onKeyDown, true)
    document.removeEventListener('fish-appearance-change', onAppearanceChange)
    host.remove()
    const focusTarget = document.getElementById('draft') || document.getElementById('chat-input')
    if (focusTarget && !focusTarget.disabled && focusTarget.offsetParent !== null) {
      try { focusTarget.focus() } catch { /* best effort */ }
    }
  }

  function leaveCurtain(notifyDismiss = true) {
    if (dismissed) return
    dismissed = true
    clearAllTimers()
    if (notifyDismiss) request('dismiss', { surface: plan.surface })
    curtain.classList.add('is-leaving')
    setTimeout(cleanupAndRemove, plan.timings.fadeOutMs + 20)
  }

  function settleEntranceImmediately() {
    clearAllTimers()
    entranceRunning = false
    curtain.classList.add('act-1', 'act-2', 'act-3')
    sprite.classList.add('is-breathing')
    bubble.classList.add('is-shown')
    if (plan.mode === 'first') skipBtn.classList.remove('is-visible')
    startIdleLoop()
  }

  function onKeyDown(event) {
    if (dismissed) return
    if (event.key !== 'Escape' && event.key !== ' ') return
    if (plan.mode === 'first') {
      if (entranceRunning) {
        event.preventDefault()
        settleEntranceImmediately()
      }
      return
    }
    event.preventDefault()
    leaveCurtain(true)
  }
  window.addEventListener('keydown', onKeyDown, true)

  skipBtn.onclick = event => {
    event.stopPropagation()
    if (plan.mode === 'first') settleEntranceImmediately()
    else leaveCurtain(true)
  }

  curtain.onclick = event => {
    if (event.composedPath().some(el => el instanceof HTMLElement && (el.tagName === 'BUTTON' || el.id === 'hero-rig'))) {
      return
    }
    if (plan.mode === 'first') {
      if (entranceRunning) settleEntranceImmediately()
    } else if (!entranceRunning || isHostPageReady(document, plan.surface)) {
      leaveCurtain(true)
    }
  }

  // Interactive boop on ChonkyFish
  let boopIndex = 0
  rig.onclick = event => {
    event.stopPropagation()
    if (entranceRunning || dismissed) return
    if (!plan.reducedMotion) {
      const { x, y } = rigBase()
      const now = performance.now()
      ripples.push(createRipple(x, y, 96, 850, now, 0.32))
      particles.push(...createBubbleBatch(x, y - 20, 6, now))
      ensureLoop()
      sprite.classList.remove('is-boop')
      void sprite.offsetWidth
      sprite.classList.add('is-boop')
      playSpriteSequence(FRAMES.jump, [130, 150, 210], startIdleLoop)
    }
    bubble.textContent = copy.boops[boopIndex % copy.boops.length]
    boopIndex++
    bubble.classList.add('is-shown')
  }

  // Dual-door choices on first launch
  if (plan.mode === 'first') {
    let choosing = false
    shadow.querySelectorAll('.door-card').forEach(btn => {
      btn.onclick = async () => {
        if (choosing || btn.disabled) return
        choosing = true
        const target = btn.getAttribute('data-surface')
        if (target === 'work') {
          bubble.textContent = copy.switchingWork
          await request('choose', { surface: 'work' })
          // Keep curtain visible while native shell swaps to Workbench view; clean up behind after swap.
          setTimeout(() => leaveCurtain(false), 380)
        } else {
          await request('choose', { surface: 'companion' })
          leaveCurtain(false)
        }
      }
    })
  }

  // Start choreography
  if (plan.reducedMotion || plan.mode === 'handoff') {
    settleEntranceImmediately()
    if (plan.mode !== 'first') skipBtn.classList.add('is-visible')
  } else {
    skipBtn.classList.add('is-visible')
    const startNow = performance.now()
    const { x, y } = rigBase()
    curtain.classList.add('act-1')
    ripples.push(createRipple(x, y, 88, 1100, startNow, 0.30))
    timers.push(setTimeout(() => {
      const base = rigBase()
      ripples.push(createRipple(base.x, base.y, 128, 1250, performance.now(), 0.22))
      ensureLoop()
    }, 160))
    particles.push(...createBubbleBatch(x, y - 8, 6, startNow))
    ensureLoop()

    timers.push(setTimeout(() => {
      curtain.classList.add('act-2')
      const base = rigBase()
      const now = performance.now()
      ripples.push(createRipple(base.x, base.y + 2, 112, 1020, now, 0.34))
      particles.push(...createBubbleBatch(base.x, base.y - 18, 7, now))
      ensureLoop()
      playSpriteSequence(
        [
          FRAMES.wave[0], FRAMES.wave[1], FRAMES.wave[2], FRAMES.wave[3],
          FRAMES.wave[1], FRAMES.wave[2], FRAMES.wave[3], FRAMES.wave[0],
        ],
        [130, 125, 150, 190, 125, 150, 210, 160],
        startIdleLoop,
      )
    }, plan.timings.act2AtMs))

    timers.push(setTimeout(() => {
      bubble.classList.add('is-shown')
    }, plan.timings.bubbleAtMs))

    timers.push(setTimeout(() => {
      curtain.classList.add('act-3')
      sprite.classList.add('is-breathing')
    }, plan.timings.act3AtMs))

    timers.push(setTimeout(() => {
      entranceRunning = false
      if (plan.mode === 'first') skipBtn.classList.remove('is-visible')
    }, plan.timings.settleAtMs))
  }

  // Auto-dismiss lifecycle for daily loading / handoff mode
  if (plan.mode !== 'first') {
    const checkDismiss = () => {
      if (!dismissed && minElapsed && hostReady) leaveCurtain(true)
    }
    const evaluateReady = () => {
      if (hostReady) return
      if (isHostPageReady(document, plan.surface)) {
        hostReady = true
        observer?.disconnect()
        requestAnimationFrame(checkDismiss)
      }
    }

    setTimeout(() => {
      minElapsed = true
      evaluateReady()
      checkDismiss()
    }, plan.timings.minLoadingMs)

    setTimeout(() => {
      if (!dismissed) leaveCurtain(true)
    }, plan.timings.maxLoadingMs)

    evaluateReady()
    if (!hostReady && document.documentElement) {
      observer = new MutationObserver(evaluateReady)
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['hidden', 'class'],
      })
      window.addEventListener('load', evaluateReady, { once: true })
    }
  }
}

async function boot() {
  const surface = detectSurface()
  const snapshot = await request('load', { surface })
  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  const plan = resolveWelcomePlan(snapshot, spec, { reducedMotion })
  if (!plan.show) return
  mountCurtain(plan)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => boot().catch(() => {}), { once: true })
} else {
  boot().catch(() => {})
}
