import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Copy, Maximize2, Minimize2, PanelRightClose, Plus } from 'lucide-react'
import { destination } from './markdown/algorithms/destination.js'
import { inspectorWidth } from './algorithms/inspector.js'
import { Tool, nameOf } from './inspector-tools.jsx'
import { FileExplorer, FileTools, mountFile } from './file-panel.jsx'
import { Browser, postBrowser } from './browser-panel.jsx'
import { startBrowserAutomation } from './browser-automation.js'

const get = id => document.getElementById(id)

function tabName(tab) {
  return tab.path ? nameOf(tab.path) : tab.title || (tab.url ? new URL(tab.url).host : '新标签页')
}

// A system menu stays above the native web/Quick Look surface without
// detaching it, so opening the tab picker doesn't disrupt focus or playback.
function Tabs({ state, select, remove, close, toggle, add }) {
  const { active, tabs, full } = state
  const expand = full ? '恢复并排' : '展开侧栏'
  function choose(event) {
    const key = event.target.value
    if (key === 'new') add?.()
    else if (key === 'close') remove(active)
    else if (key === 'expand') toggle()
    else select(tabs.find(tab => tab.key === key))
  }
  return <>
    {add && <Tool label="新建浏览器标签页" icon={Plus} data-action="new" onClick={add} />}
    <label className="tab-picker" title={'切换标签页 · ' + tabName(active)}>
      <Copy aria-hidden="true" /><span aria-hidden="true">{tabs.length}</span>
      <select aria-label="侧栏标签页" value={active.key} onChange={choose}>
        <optgroup label="标签页">
          {tabs.map(tab => <option key={tab.key} value={tab.key} title={tab.path || tab.url}>{tabName(tab)}</option>)}
        </optgroup>
        <optgroup label="操作">
          {add && <option value="new">新建浏览器标签页</option>}
          {!active.tree && <option value="close">关闭当前标签页</option>}
          <option value="expand">{expand}</option>
        </optgroup>
      </select>
    </label>
    <Tool label={expand} icon={full ? Minimize2 : Maximize2} data-action="expand" onClick={toggle} />
    <Tool label="关闭侧栏" icon={PanelRightClose} onClick={close} />
  </>
}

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
    sync(view, cwd) {
      const ports = window.webkit?.messageHandlers
      const files = !!ports?.workFiles, browser = !!ports?.workBrowser
      const automation = browser && !!ports?.workAutomation
      const key = [files, browser, automation].join('/')
      if (instance?.key !== key || view.disconnected) dispose()
      if (view.disconnected || (!files && !browser)) return
      instance ??= startInspector({ key, withFiles: files, withBrowser: browser, withAutomation: automation })
      instance.sync(view, cwd)
    },
  }
}

function startInspector({ key, withFiles, withBrowser, withAutomation }) {
  const panel = get('inspector'), body = get('inspectorBody'), grip = get('inspectorGrip')
  const toggle = get('toggleInspector'), files = get('showFiles'), web = get('showBrowser')
  const tabs = createRoot(get('inspectorTabs'))
  const sessions = new Map()
  let state, current, root, viewer
  const lifetime = new AbortController()
  const automation = withAutomation ? startBrowserAutomation({ current: () => state, show, select, add, remove }) : null
  files.hidden = !withFiles
  web.hidden = !withBrowser
  function clear() {
    viewer?.dispose()
    root?.unmount()
    body.replaceChildren()
    current = root = viewer = undefined
  }
  function show() {
    const active = state?.visible ? state.active : null
    get('inspectorNote').hidden = true
    panel.hidden = !active
    panel.classList.toggle('is-wide', !!state?.full)
    toggle.setAttribute('aria-expanded', String(!!active))
    files.setAttribute('aria-pressed', String(!!active?.tree))
    web.setAttribute('aria-pressed', String(!!active && !active.path && !active.tree))
    const docking = active && automation?.isFloating(active)
    if (!docking) automation?.sync(active)
    if (!active) { clear(); tabs.render(null); return }
    tabs.render(<Tabs state={state} select={select} remove={remove} close={close}
      add={withBrowser ? () => openBrowser('') : null} toggle={() => { state.full = !state.full; show() }} />)
    if (current !== active) {
      clear()
      current = active
      const node = document.createElement('div')
      node.className = 'preview-body'
      body.append(node)
      if (active.path) {
        root = createRoot(get('inspectorActions'))
        viewer = mountFile(node, active, open)
      } else root = createRoot(node)
    }
    if (active.tree) root.render(<FileExplorer state={state} open={open} />)
    else if (active.path) {
      root.render(<FileTools active={active} state={state} viewer={viewer} />)
    } else {
      const browser = <Browser tab={active} update={show} automation={withAutomation} />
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
    if (!get('review').hidden && get('conversation').hidden) get('return').click()
    state.active = tab
    state.visible = true
    if (!tab.path && !tab.tree) {
      state.lastWeb = tab
      tab.dismissed = false
    }
    show()
  }
  function release(tab) {
    if (!tab.tree && !tab.path) postBrowser({ action: 'close', tab: tab.key }).catch(() => {})
  }
  function remove(tab) {
    const i = state.tabs.indexOf(tab)
    if (i < 0 || tab.tree) return
    state.tabs.splice(i, 1)
    if (state.target === tab) state.target = null
    if (state.lastWeb === tab) state.lastWeb = state.tabs.findLast(t => !t.path && !t.tree)
    if (state.active === tab) {
      state.active = state.tabs[i] || state.tabs[i - 1]
      if (!state.active) { state.visible = false; show() }
      else if (state.visible) select(state.active)
      else show()
    } else show()
    release(tab)
  }
  function add(values, reveal = true) {
    const tab = { key: crypto.randomUUID(), ...values }
    state.tabs.push(tab)
    if (reveal) select(tab)
    return tab
  }
  function openBrowser(url) {
    const existing = url && state.tabs.find(t => t.url === url)
    if (existing) return select(existing)
    // Never evict another thread's live page or unsent form.
    if (state.tabs.filter(t => !t.path && !t.tree).length >= __WORK_BROWSER_TABS__) {
      select(state.lastWeb)
      get('inspectorNote').hidden = false
      return
    }
    add({ url })
  }
  function open(href, line) {
    if (!state) return
    const target = destination(href, state.cwd)
    if (!target || (target.path ? !withFiles : !withBrowser)) return
    if (!target.path) return openBrowser(target.href)
    const at = Number.isSafeInteger(line) && line > 0 ? line : target.line
    const existing = state.tabs.find(t => t.path === target.path)
    if (!existing) return add({ ...target, line: at })
    if (at) existing.line = at
    select(existing)
    if (at) viewer?.goToLine(at)
  }
  window.openWorkPreview = open
  const browserChanged = details => {
    for (const saved of sessions.values()) {
      const tab = saved.tabs.find(t => t.key === details.tab && !t.path && !t.tree)
      if (!tab) continue
      Object.assign(tab, { error: '', ...details })
      if (saved === state && (state.visible || state.target === tab)) show()
      break
    }
  }
  if (withBrowser) window.workBrowserChanged = browserChanged
  if (withFiles) files.onclick = () => state && state.visible && state.active.tree ? close() : select(state?.tabs[0])
  if (withBrowser) web.onclick = () => {
    if (!state) return
    const preferred = state.target || state.lastWeb
    if (state.visible && state.active === preferred) close()
    else if (preferred) select(preferred)
    else openBrowser('')
  }
  toggle.onclick = () => {
    if (!state) return
    if (state.visible) close()
    else if (state.tabs.length) select(state.active || state.tabs[0])
    else if (withBrowser) openBrowser('')
  }
  document.addEventListener('keydown', event => {
    if (panel.hidden || event.key !== 'Escape' || event.isComposing || document.querySelector('dialog:modal') ||
        document.body.classList.contains('show-nav') || !get('modelMenu').hidden || !get('branchMenu').hidden ||
        !get('workspaceMenu').hidden || event.target.closest('input,textarea,select,[contenteditable]')) return
    event.preventDefault()
    close()
  }, { signal: lifetime.signal })
  function resize(w) {
    const available = panel.parentElement.clientWidth
    const width = inspectorWidth(w, available)
    panel.style.setProperty('--inspector-width', width + 'px')
    grip.setAttribute('aria-valuenow', String(width))
  }
  grip.onpointerdown = e => {
    if (e.button === 0) grip.setPointerCapture(e.pointerId)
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
  grip.ondblclick = () => panel.style.removeProperty('--inspector-width')
  function dispose() {
    lifetime.abort()
    automation?.dispose()
    clear()
    for (const entry of sessions.values()) entry.tabs.forEach(release)
    sessions.clear()
    state = null
    tabs.unmount()
    if (window.workBrowserChanged === browserChanged) delete window.workBrowserChanged
    if (window.openWorkPreview === open) delete window.openWorkPreview
    files.onclick = web.onclick = toggle.onclick = null
    grip.onpointerdown = grip.onpointermove = grip.onkeydown = grip.ondblclick = null
    panel.hidden = get('inspectButtons').hidden = true
  }
  function sync({ project, thread, state: snapshot }, cwd) {
    const key = thread?.id || project?.id
    const enabled = !!(key && cwd)
    get('inspectButtons').hidden = !enabled
    files.disabled = !!(project?.unavailable || thread?.worktreeUnavailable || thread?.worktreeCleaned)
    for (const [id, entry] of sessions) {
      if (id === key ? entry.cwd !== cwd || entry.unavailable !== files.disabled :
          !snapshot.threads.some(t => t.id === id) && !snapshot.projects.some(p => p.id === id)) {
        entry.tabs.forEach(release)
        sessions.delete(id)
      }
    }
    if (enabled && !sessions.has(key)) {
      const tree = withFiles ? { tree: true, title: '文件', key: 'files' } : null
      sessions.set(key, { key, cwd, unavailable: files.disabled, tabs: tree ? [tree] : [], active: tree, expanded: new Set() })
    }
    const next = enabled ? sessions.get(key) : null
    const turn = ['starting','running','waiting'].includes(thread?.status) ? thread.turnId : null
    if (next) next.provider = thread?.provider === 'agy' ? 'agy' : 'Codex'
    if (state !== next || (next && next.turn !== turn)) {
      if (next && next.turn !== turn) {
        next.turn = turn
        next.target = null
        for (const tab of next.tabs) {
          tab.agent = null
          tab.generation = (tab.generation || 0) + 1
        }
      }
      state = next
      show()
    }
  }
  return { key, close, sync, dispose }
}
