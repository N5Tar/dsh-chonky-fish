import { workspacePath } from './workspace-path.js'
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Tabs, Launcher } from './inspector-tabs.jsx'
import { afterClosing, isWebTab, moveTabs, nextTerminalNumber } from './algorithms/inspector-tabs.js'
import { destination } from './markdown/algorithms/destination.js'
import { inspectorFocusWidth, inspectorWidth, resolveWorkZone, stepInspectorSpring } from './algorithms/inspector.js'
import { startTerminals } from './terminal/session.js'
import { FileExplorer, FileTools, mountFile } from './file-panel.jsx'
import { Browser, postBrowser } from './browser-panel.jsx'
import { startBrowserAutomation } from './browser-automation.js'

const get = id => document.getElementById(id)

// Native contributions have separate ports. No page listeners, globals or
// React roots exist until at least one panel plugin has actually started.
export function createInspector() {
  let instance
  function dispose() {
    instance?.dispose()
    instance = null
  }
  return {
    close: () => instance?.close(),
    dispose,
    sync(view, cwd, issueId) {
      const ports = window.webkit?.messageHandlers
      const files = !!ports?.workFiles, browser = !!ports?.workBrowser, terminal = !!ports?.workTerminal
      const automation = browser && !!ports?.workAutomation
      const key = [files, browser, automation, terminal].join('/')
      if (instance?.key !== key || view.disconnected) dispose()
      if (!view.ready || view.disconnected || (!files && !browser && !terminal)) return
      instance ??= startInspector({ key, withFiles: files, withBrowser: browser, withAutomation: automation, withTerminal: terminal })
      instance.sync(view, cwd, issueId)
    },
  }
}

const liveTurn = thread => ['starting','running','waiting'].includes(thread?.status) ? thread.turnId : null

function startInspector({ key, withFiles, withBrowser, withAutomation, withTerminal }) {
  const panel = get('inspector'), body = get('inspectorBody'), grip = get('inspectorGrip')
  const toggle = get('toggleInspector'), files = get('showFiles'), web = get('showBrowser')
  const inspectButtons = get('inspectButtons'), threadArea = document.querySelector('.thread-area'), issuePage = get('issuePage')
  const tabs = createRoot(get('inspectorTabs'))
  const sessions = new Map()
  let state, current, root, viewer
  let focusZone = null, manualPinned = false, manualZone = null, lastPointer = null
  const spring = { value: null, velocity: 0, target: null, raf: 0, fallback: 0, lastTime: 0 }
  const lifetime = new AbortController()
  const terminals = withTerminal ? startTerminals(open) : null
  const automation = withAutomation ? startBrowserAutomation({ current: () => state, session: id => sessions.get(id), show, select, add, remove }) : null
  files.hidden = !withFiles
  web.hidden = !withBrowser
  function applyWidth(w) {
    const available = panel.parentElement?.clientWidth || 0
    if (available <= 0) return null
    const width = inspectorWidth(w, available)
    panel.style.setProperty('--inspector-width', width + 'px')
    grip.setAttribute('aria-valuenow', String(width))
    return width
  }
  function stopAnimation() {
    if (spring.raf) {
      cancelAnimationFrame(spring.raf)
      spring.raf = 0
    }
    if (spring.fallback) {
      clearTimeout(spring.fallback)
      spring.fallback = 0
    }
    spring.velocity = 0
    spring.lastTime = 0
    delete panel.dataset.resizing
  }
  function canAutoSize() {
    if (!state?.visible || state.full || panel.hidden || window.innerWidth <= 1040) return false
    const available = panel.parentElement?.clientWidth || 0
    if (available <= 650) return false
    if (panel.querySelector('[data-dragging=true]')) return false
    return true
  }
  function animateTo(targetWidth) {
    const available = panel.parentElement?.clientWidth || 0
    const clampedTarget = inspectorWidth(targetWidth, available)
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      stopAnimation()
      spring.value = clampedTarget
      spring.target = clampedTarget
      applyWidth(clampedTarget)
      return
    }
    const measured = panel.getBoundingClientRect().width
    const startValue = spring.raf && Number.isFinite(spring.value) ? spring.value : (measured > 0 ? measured : clampedTarget)
    if (Math.abs(startValue - clampedTarget) < 1 && Math.abs(spring.velocity) < 8) {
      stopAnimation()
      spring.value = clampedTarget
      spring.target = clampedTarget
      applyWidth(clampedTarget)
      return
    }
    spring.value = startValue
    spring.target = clampedTarget
    panel.dataset.resizing = 'true'
    if (spring.raf || spring.fallback) return
    spring.lastTime = performance.now()
    const schedule = () => {
      spring.raf = requestAnimationFrame(() => tick())
      // Offscreen or background WebViews throttle rAF; advance safely if a frame stalls.
      spring.fallback = setTimeout(() => tick(), 40)
    }
    const tick = () => {
      if (spring.raf) { cancelAnimationFrame(spring.raf); spring.raf = 0 }
      if (spring.fallback) { clearTimeout(spring.fallback); spring.fallback = 0 }
      if (!canAutoSize()) { stopAnimation(); return }
      const now = performance.now()
      const dt = (now - spring.lastTime) / 1000
      spring.lastTime = now
      const next = stepInspectorSpring({ value: spring.value, velocity: spring.velocity, target: spring.target, dt })
      spring.value = next.value
      spring.velocity = next.velocity
      applyWidth(next.value)
      if (next.done) {
        delete panel.dataset.resizing
        return
      }
      schedule()
    }
    schedule()
  }
  function focusZoneTo(zone, { animate = true, force = false } = {}) {
    if (!zone) return
    if (manualPinned && !force && zone === manualZone) return
    if (manualPinned && (force || zone !== manualZone)) {
      manualPinned = false
      manualZone = null
    }
    focusZone = zone
    if (!canAutoSize()) return
    const target = inspectorFocusWidth(zone, panel.parentElement.clientWidth)
    if (animate) animateTo(target)
    else {
      stopAnimation()
      spring.value = target
      spring.target = target
      applyWidth(target)
    }
  }
  function clear() {
    viewer?.dispose()
    root?.unmount()
    body.replaceChildren()
    current = root = viewer = undefined
  }
  function show() {
    const active = state?.visible ? state.active : null
    get('inspectorNote').hidden = true
    panel.hidden = !state?.visible
    panel.classList.toggle('is-wide', !!state?.full)
    toggle.setAttribute('aria-expanded', String(!panel.hidden))
    files.setAttribute('aria-pressed', String(!!active?.tree))
    web.setAttribute('aria-pressed', String(isWebTab(active)))
    const docking = active && automation?.isFloating(active)
    if (!docking) automation?.sync(active)
    if (panel.hidden) { stopAnimation(); clear(); tabs.render(null); return }
    if (state?.full) stopAnimation()
    const actions = {
      browser: withBrowser && (() => openBrowser('')),
      files: withFiles && !state.issue && !state.unavailable && openFiles,
      terminal: withTerminal && !state.issue && (() => {
        const number = nextTerminalNumber(state.tabs)
        add({ terminal: true, number, cwd: state.terminalCwd, title: '终端 ' + number })
      }),
    }
    tabs.render(<Tabs key={state.key} state={state} actions={actions} select={select} remove={remove}
      close={close} duplicate={tab => openBrowser(tab.url, true)} toggle={() => { state.full = !state.full; show() }}
      keep={tab => { tab.preview = false; show() }} move={(moving, target) => {
        state.tabs = moveTabs(state.tabs, moving, target)
        for (const tab of moving) tab.preview = false
        show()
      }} />)
    if (!active) {
      if (current !== state) {
        clear()
        current = state
        root = createRoot(body)
      }
      root.render(<Launcher actions={actions}/>)
      return
    }
    if (current !== active) {
      clear()
      current = active
      const node = document.createElement('div')
      node.className = 'preview-body'
      body.append(node)
      if (active.terminal) viewer = terminals.mount(active, node)
      else if (active.path) {
        root = createRoot(get('inspectorActions'))
        viewer = mountFile(node, active, open)
      } else root = createRoot(node)
    }
    if (active.terminal) return
    if (active.tree) root.render(<FileExplorer state={state} open={open} />)
    else if (active.path) {
      root.render(<FileTools active={active} state={state} viewer={viewer} />)
    } else {
      const browser = <Browser tab={active} update={show} automation={withAutomation && !state.issue} />
      if (docking) {
        // Move the native view before retiring its old tracker. Detaching
        // first would pause playback and cancel any pointer movement.
        flushSync(() => root.render(browser))
        automation?.sync(active)
      } else root.render(browser)
    }
  }
  function close() {
    if (state?.visible) { state.visible = false; show() }
  }
  function select(tab) {
    if (!state?.tabs.includes(tab)) return
    if (!state.issue && !get('review').hidden && get('conversation').hidden) get('return').click()
    state.active = tab
    state.visible = true
    if (isWebTab(tab)) {
      tab.pinned = true
      state.lastWeb = tab
      tab.dismissed = false
    }
    show()
    focusZoneTo('inspector', { force: true })
  }
  function release(tab) {
    if (tab.terminal) terminals.close(tab)
    if (isWebTab(tab)) postBrowser({ action: 'close', tab: tab.key }).catch(() => {})
  }
  function remove(value, owner = state) {
    const removed = owner.tabs.filter(t => Array.isArray(value) ? value.includes(t) : t === value)
    if (!removed.length) return
    const selected = removed.includes(owner.active)
    Object.assign(owner, afterClosing(owner.tabs, owner.active, removed))
    for (const tab of removed) owner.targets?.delete(tab)
    if (removed.includes(owner.target)) owner.target = owner.targets?.values().next().value ?? null
    if (removed.includes(owner.lastWeb)) owner.lastWeb = owner.tabs.findLast(isWebTab)
    if (!owner.tabs.length) { owner.visible = false; owner.full = false }
    if (owner === state) {
      if (selected && owner.visible && owner.active) select(owner.active)
      else show()
    }
    removed.forEach(release)
  }
  function add(values, reveal = true, owner = state) {
    const tab = { key: crypto.randomUUID(), ...values }
    const index = tab.preview ? owner.tabs.findIndex(t => t.preview) : -1
    if (index >= 0) owner.tabs[index] = tab
    else owner.tabs.push(tab)
    if (!reveal && owner === state && owner.visible) show()
    if (reveal && owner === state) select(tab)
    return tab
  }
  function openFiles() {
    const tree = state.tabs.find(t => t.tree)
    if (tree) select(tree)
    else add({ tree: true, title: '文件', key: 'files' })
  }
  function openBrowser(url, duplicate = false) {
    const existing = !duplicate && url && state.tabs.find(t => t.url === url)
    if (existing) return select(existing)
    // Never evict another thread's live page or unsent form.
    if (!window.webkit?.messageHandlers?.workAutomation?.multiple && state.tabs.filter(isWebTab).length >= __WORK_BROWSER_TABS__) {
      select(state.lastWeb)
      get('inspectorNote').hidden = false
      return
    }
    add({ url })
  }
  function open(href, line, preview = false) {
    if (!state) return
    const target = destination(href, state.cwd)
    if (!target || (target.path ? !withFiles : !withBrowser)) return
    // The native click can come from a modal issue preview. Dismiss it
    // only once the linked destination has a panel to open in.
    document.querySelector('dialog.issue-dialog:modal')?.close()
    if (!target.path) return openBrowser(target.href)
    const at = Number.isSafeInteger(line) && line > 0 ? line : target.line
    const existing = state.tabs.find(t => t.path === target.path)
    if (!existing) return add({ ...target, line: at, preview })
    if (!preview) existing.preview = false
    if (at) existing.line = at
    select(existing)
    if (at) viewer?.goToLine(at)
  }
  window.openWorkPreview = open
  const browserChanged = details => {
    if (details?.focused) {
      if (state?.visible && state.active?.key === details.tab) focusZoneTo('inspector', { force: true })
      if (Object.keys(details).every(k => k === 'tab' || k === 'focused' || k === 'type')) return
    }
    for (const saved of sessions.values()) {
      const tab = saved.tabs.find(t => t.key === details.tab && isWebTab(t))
      if (!tab) continue
      Object.assign(tab, { error: '', ...details })
      if (details.sleeping) {
        tab.prepared=false
        tab.mounted=false
        tab.generation=(tab.generation||0)+1
      }
      if (saved === state && (state.visible || state.targets?.has(tab))) show()
      break
    }
  }
  if (withBrowser) window.workBrowserChanged = browserChanged
  if (withFiles) files.onclick = () => state && !state.issue && (state.visible && state.active?.tree ? close() : openFiles())
  if (withBrowser) web.onclick = () => {
    if (!state) return
    const preferred = state.target || state.lastWeb
    if (preferred && state.visible && state.active === preferred) close()
    else if (preferred) select(preferred)
    else openBrowser('')
  }
  toggle.onclick = () => {
    if (!state) return
    if (state.visible) close()
    else if (state.tabs.length) select(state.active || state.tabs[0])
    else {
      if (!state.issue && !get('review').hidden && get('conversation').hidden) get('return').click()
      state.visible = true
      show()
      focusZoneTo('inspector', { force: true })
    }
  }
  document.addEventListener('keydown', event => {
    if (panel.hidden || event.defaultPrevented || event.key !== 'Escape' || event.isComposing || document.querySelector('dialog:modal') ||
        document.body.classList.contains('show-nav') || !get('modelMenu').hidden || !get('branchMenu').hidden ||
        !get('workspaceMenu').hidden || event.target.closest('input,textarea,select,[contenteditable]')) return
    event.preventDefault()
    close()
  }, { signal: lifetime.signal })
  function resize(w) {
    stopAnimation()
    manualPinned = true
    manualZone = focusZone
    const width = applyWidth(w)
    if (width != null) {
      spring.value = width
      spring.target = width
    }
  }
  const zoneContext = { panel, threadArea, issuePage, grip, inspectButtons }
  const handleActivity = event => {
    if (panel.hidden || state?.full) return
    if (event.pointerId != null && grip.hasPointerCapture?.(event.pointerId)) return
    const zone = resolveWorkZone(event.target, zoneContext)
    if (zone) focusZoneTo(zone)
  }
  document.addEventListener('pointerdown', handleActivity, { capture: true, signal: lifetime.signal })
  document.addEventListener('focusin', handleActivity, { capture: true, signal: lifetime.signal })
  document.addEventListener('wheel', handleActivity, { capture: true, passive: true, signal: lifetime.signal })
  document.addEventListener('keydown', event => {
    if (panel.hidden || state?.full || event.metaKey || event.ctrlKey || event.altKey) return
    const zone = resolveWorkZone(event.target, zoneContext)
    if (zone) focusZoneTo(zone)
  }, { capture: true, signal: lifetime.signal })
  document.addEventListener('pointermove', event => {
    lastPointer = { x: event.clientX, y: event.clientY }
  }, { passive: true, signal: lifetime.signal })
  window.addEventListener('blur', () => {
    if (panel.hidden || state?.full || !isWebTab(state?.active) || !lastPointer) return
    const rect = panel.getBoundingClientRect()
    if (lastPointer.x >= rect.left && lastPointer.x <= rect.right &&
        lastPointer.y >= rect.top && lastPointer.y <= rect.bottom) {
      focusZoneTo('inspector')
    }
  }, { signal: lifetime.signal })
  window.addEventListener('resize', () => {
    if (!manualPinned && focusZone && canAutoSize()) {
      const target = inspectorFocusWidth(focusZone, panel.parentElement.clientWidth)
      stopAnimation()
      spring.value = target
      spring.target = target
      applyWidth(target)
    }
  }, { signal: lifetime.signal })
  grip.onpointerdown = e => {
    if (e.button === 0) {
      stopAnimation()
      grip.setPointerCapture(e.pointerId)
    }
  }
  grip.onpointermove = e => {
    if (grip.hasPointerCapture(e.pointerId)) resize(panel.parentElement.getBoundingClientRect().right - e.clientX)
  }
  grip.onkeydown = e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      resize(panel.clientWidth + (e.key === 'ArrowLeft' ? 24 : -24))
    }
  }
  grip.ondblclick = () => {
    stopAnimation()
    manualPinned = false
    manualZone = null
    focusZone = null
    panel.style.removeProperty('--inspector-width')
  }
  function dispose() {
    stopAnimation()
    lifetime.abort()
    automation?.dispose()
    clear()
    for (const entry of sessions.values()) entry.tabs.forEach(release)
    terminals?.dispose()
    sessions.clear()
    state = null
    tabs.unmount()
    if (window.workBrowserChanged === browserChanged) delete window.workBrowserChanged
    if (window.openWorkPreview === open) delete window.openWorkPreview
    files.onclick = web.onclick = toggle.onclick = null
    grip.onpointerdown = grip.onpointermove = grip.onkeydown = grip.ondblclick = null
    panel.hidden = get('inspectButtons').hidden = true
  }
  function sync({ project, thread, state: snapshot, localDrafts = [] }, cwd, issueId) {
    const key = thread?.id || project?.id
    const enabled = !!(key && cwd)
    get('inspectButtons').hidden = !enabled
    files.disabled = !!(project?.unavailable || thread?.worktreeUnavailable || thread?.worktreeCleaned)
    // A running thread may never have been selected (e.g. a queued turn).
    // Reconcile all live owners from the same snapshot, independently of focus.
    const threads = new Map([...localDrafts, ...snapshot.threads].map(t => [t.id, t]))
    const projects = new Map(snapshot.projects.map(p => [p.id, p]))
    // Issue links are already absolute. Keep their tabs separate from the
    // underlying thread and never launch a terminal in an unrelated project.
    const issueKey = issueId && 'issue:' + issueId
    if (state?.issue && state.key !== issueKey) {
      state.tabs.forEach(release)
      sessions.delete(state.key)
    }
    const owners = new Set(sessions.keys())
    owners.delete(issueKey)
    if (enabled) owners.add(key)
    if (automation) for (const t of threads.values()) if (liveTurn(t)) owners.add(t.id)
    const previousTurn = state?.turn
    for (const id of owners) {
      const t = id === key ? thread : threads.get(id)
      const p = id === key ? project : projects.get(t?.projectId || id)
      const path = id === key ? cwd : workspacePath(p, t)
      const unavailable = !!(p?.unavailable || t?.worktreeUnavailable || t?.worktreeCleaned)
      let entry = sessions.get(id)
      if (entry && (entry.cwd !== path || entry.unavailable !== unavailable)) {
        entry.tabs.forEach(release)
        sessions.delete(id)
        entry = null
      }
      if (!path) continue
      if (!entry) {
        entry = { key: id, cwd: path, unavailable, tabs: [], expanded: new Set() }
        sessions.set(id, entry)
      }
      entry.terminalCwd = unavailable ? p?.path : path
      entry.provider = t?.provider && t.provider !== 'codex' ? t.provider : 'Codex'
      const turn = liveTurn(t)
      if (entry.turn === turn) continue
      entry.turn = turn
      automation?.releaseTarget(entry)
      for (const tab of entry.tabs) tab.generation = (tab.generation || 0) + 1
    }
    if (issueKey && !sessions.has(issueKey)) {
      sessions.set(issueKey, { key: issueKey, issue: true, tabs: [] })
    }
    const next = issueKey ? sessions.get(issueKey) : enabled ? sessions.get(key) : null
    if (state !== next || previousTurn !== next?.turn) {
      state = next
      show()
    }
  }
  return { key, close, sync, dispose }
}
