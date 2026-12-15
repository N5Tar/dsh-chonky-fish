// The right panel belongs to the work window, never to the companion or to a CLI prompt.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ChevronLeft, ChevronRight, Copy, ExternalLink, Folder, FolderOpen, Globe, Maximize2,
  Minimize2, PanelRightClose, Plus, RotateCcw, RotateCw, Search, X } from 'lucide-react'
import { FileIcon } from './markdown/file-icon.jsx'
import { destination } from './markdown/algorithms/destination.js'
import { mountPreviewContent } from './preview-content.jsx'
import { trackViewport } from './native-viewport.js'
import { browserAddress, inspectorWidth } from './algorithms/inspector.js'
import { childHref } from './algorithms/preview-content.js'

const get = id => document.getElementById(id)
const bridge = () => window.webkit?.messageHandlers?.workInspector
const post = body => bridge().postMessage(body)
const nameOf = path => path.split('/').filter(Boolean).at(-1) || path
const message = error => error?.message || String(error)
const loadFile = (href, page = 1, action = 'read') => post({ action, href, page })
  .catch(error => ({ error: message(error) }))

function Tool({ label, icon: Icon, ...props }) {
  return <button type="button" className="tool-icon" aria-label={label} title={label} {...props}><Icon /></button>
}

// Keep each tool next to its view's state, but render it in the shared title bar.
function InspectorTools({ children, className = '' }) {
  return createPortal(<div className={'inspector-tools ' + className}>{children}</div>, get('inspectorActions'))
}

function FolderList({ path, open, expanded, filter = '' }) {
  const [dir, setDir] = useState(null)
  const [, repaint] = useState(0)
  useEffect(() => {
    let active = true
    const href = childHref(path, '').replace(/\/$/, '')
    loadFile(href, 1, 'list').then(value => { if (active) setDir(value) })
    return () => { active = false }
  }, [path])
  if (!dir || dir.error) return <div className="tree-note" role="status">{dir?.error || '读取中…'}</div>
  const rows = dir.entries.filter(item => item.name.toLowerCase().includes(filter))
  return <>
    {!rows.length && <div className="tree-note">{filter ? '没有匹配的文件' : '空文件夹'}</div>}
    {rows.map(({ name, directory }) => {
      const child = path + '/' + name
      const unfolded = directory && expanded.has(child)
      function click() {
        if (!directory) return open(childHref(path, name))
        if (unfolded) expanded.delete(child)
        else expanded.add(child)
        repaint(n => n + 1)
      }
      return <div key={name} className="file-tree-row">
        <button type="button" title={child} aria-expanded={directory ? unfolded : undefined} onClick={click}>
          {directory ? <><ChevronRight className="tree-arrow" />{unfolded ? <FolderOpen /> : <Folder />}</> :
            <FileIcon path={child} />}
          <span className="truncate">{name}</span>
        </button>
        {unfolded && <div className="tree-children"><FolderList path={child} expanded={expanded} open={open} /></div>}
      </div>
    })}
    {dir.truncated && <div className="tree-note">此目录仅显示部分条目</div>}
  </>
}

function FileExplorer({ state, open }) {
  const [filter, setFilter] = useState('')
  const [revision, refresh] = useState(0)
  const path = state.cwd
  return <>
    <InspectorTools>
      <Folder />
      <strong className="truncate" title={path}>{nameOf(path)}</strong>
      <Tool label="打开本机文件或文件夹" icon={FolderOpen} onClick={async () => {
        const href = await post({ action: 'chooseFile' }).catch(() => '')
        if (href) open(href)
      }} />
      <Tool label="刷新目录" icon={RotateCw} onClick={() => refresh(n => n + 1)} />
    </InspectorTools>
    <label className="inspector-input tree-filter">
      <Search /><input type="search" placeholder="筛选顶层文件和文件夹" aria-label="筛选顶层文件和文件夹"
        value={filter} onChange={e => setFilter(e.target.value)} />
    </label>
    <div className="file-tree" role="region" aria-label="项目文件列表">
      <FolderList key={revision} path={path} open={open} expanded={state.expanded} filter={filter.trim().toLowerCase()} />
    </div>
  </>
}

const browserOwner = tab => tab?.human ? 'human' : tab?.agent ? 'agent' : 'unclaimed'

// Both presentations own the same native document. Scope cleanup to the
// originating slot so a late React unmount cannot hide the other surface.
function trackBrowser(tab, area, changed, floating = false) {
  const slot = Symbol()
  tab.slot = slot
  tab.mounted = false
  tab.mountError = ''
  return trackViewport(area, bounds => {
    // A fill-mode panel describes the slot, not the desktop page the agent
    // previews. Only an explicit viewport follows the tab across surfaces.
    const source = tab.viewport?.width ? tab.viewport : null
    return post({ action: 'show', tab: tab.key, url: tab.url, owner: browserOwner(tab),
      floating, colorScheme: tab.colorScheme || 'system', ...bounds, source })
  }, () => {
    if (tab.slot === slot) tab.mounted = false
    post({ action: 'hide', tab: tab.key, floating }).catch(() => {})
  }, error => {
    if (tab.slot !== slot) return
    tab.mounted = !error
    tab.mountError = error
    changed?.(error)
  }, floating ? [get('changes'), get('inspectorBody')] : [])
}

function toggleControl(tab, update) {
  tab.human = !tab.human
  tab.generation = (tab.generation || 0) + 1
  update()
}

function Browser({ tab, update }) {
  const area = useRef(null), field = useRef(null)
  const [edit, setEdit] = useState(null)
  const [error, setError] = useState('')
  const [mountError, setMountError] = useState('')
  const [retry, remount] = useState(0)
  const loaded = !!tab.url
  const command = (action, fields = {}) => {
    setError('')
    post({ action, tab: tab.key, ...fields }).catch(e => setError(message(e)))
  }
  useLayoutEffect(() => {
    if (!loaded) { field.current.focus(); return }
    return trackBrowser(tab, area.current, setMountError)
  }, [tab.key, loaded, retry, tab.viewport, tab.colorScheme])
  // A takeover or a turn ending must also update a stationary pointer.
  // Keep the actual web view mounted so focus and playback survive.
  useLayoutEffect(() => {
    if (tab.mounted) command('control', { owner: browserOwner(tab) })
  }, [tab.key, tab.agent, tab.human])
  function go() {
    const next = browserAddress(edit ?? tab.url)
    if (!next) { setError('请输入有效的 HTTP 或 HTTPS 地址'); return }
    setEdit(null)
    setError('')
    field.current.blur()
    if (loaded && !mountError) command('navigate', { url: next })
    else {
      tab.url = next
      if (mountError) remount(n => n + 1)
      update()
    }
  }
  const owner = tab.human ? '你正在操作网页' : tab.agent ? tab.agent + ' 正在操作网页' : ''
  const reset = tab.viewport?.width || (tab.colorScheme && tab.colorScheme !== 'system')
  const size = tab.viewport?.width ? tab.viewport.width + ' × ' + tab.viewport.height + ' · ' : ''
  return <>
    <InspectorTools className="web-tools">
      <Tool label="后退" icon={ChevronLeft} disabled={!tab.canGoBack} onClick={() => command('back')} />
      <Tool label="前进" icon={ChevronRight} disabled={!tab.canGoForward} onClick={() => command('forward')} />
      <div className="inspector-input web-address" title={[tab.title, tab.url].filter(Boolean).join(' · ')}>
        <input ref={field} type="url" value={edit ?? tab.url} aria-label="网页地址" placeholder="输入网址"
          autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={__WORK_BROWSER_URL__}
          onFocus={e => e.target.select()} onChange={e => setEdit(e.target.value)}
          onKeyDown={e => {
            if (e.isComposing || e.nativeEvent.isComposing) return
            if (e.key === 'Enter') { e.preventDefault(); go() }
            if (e.key === 'Escape') { e.stopPropagation(); setEdit(null); setError(''); field.current.blur() }
          }} />
        {edit !== null ? <Tool label="前往" icon={ArrowRight} onClick={go} /> : loaded && <>
          <span className="web-host truncate" aria-hidden="true">{new URL(tab.url).host}</span>
          <Tool label={tab.loading ? '停止载入' : '重新载入'} icon={tab.loading ? X : RotateCw}
            onClick={() => command(tab.loading ? 'stop' : 'reload')} />
        </>}
      </div>
      {(owner || reset) && <div className="browser-control" data-human={!!tab.human}>
        {reset && <Tool label="恢复窗口大小和系统外观" title={size + '恢复窗口大小和系统外观'} icon={RotateCcw} onClick={() => {
          tab.viewport = undefined
          tab.colorScheme = 'system'
          update()
        }} />}
        {tab.agent && !tab.human && <span className="operator">{tab.agent}</span>}
        {owner && <button type="button" className="takeover" title={owner}
          aria-label={owner + (tab.human ? '，交还控制' : '，接管')}
          onClick={() => toggleControl(tab, update)}>{tab.human ? '交还控制' : '接管'}</button>}
      </div>}
      <Tool label="在默认浏览器中打开" disabled={!loaded} icon={ExternalLink} data-external-href={tab.url} />
    </InspectorTools>
    {(error || mountError || tab.error) && <div className="web-error" role="alert">{error || mountError || tab.error}</div>}
    <div className="web-viewport" ref={area}>
      {!loaded && <div className="web-start"><Globe /><strong>浏览器</strong><span>在地址栏输入网址，或点击对话中的链接</span></div>}
    </div>
  </>
}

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
    if (key === 'new') add()
    else if (key === 'close') remove(active)
    else if (key === 'expand') toggle()
    else select(tabs.find(tab => tab.key === key))
  }
  return <>
    <Tool label="新建浏览器标签页" icon={Plus} data-action="new" onClick={add} />
    <label className="tab-picker" title={'切换标签页 · ' + tabName(active)}>
      <Copy aria-hidden="true" /><span aria-hidden="true">{tabs.length}</span>
      <select aria-label="侧栏标签页" value={active.key} onChange={choose}>
        <optgroup label="标签页">
          {tabs.map(tab => <option key={tab.key} value={tab.key} title={tab.path || tab.url}>{tabName(tab)}</option>)}
        </optgroup>
        <optgroup label="操作">
          <option value="new">新建浏览器标签页</option>
          {!active.tree && <option value="close">关闭当前标签页</option>}
          <option value="expand">{expand}</option>
        </optgroup>
      </select>
    </label>
    <Tool label={expand} icon={full ? Minimize2 : Maximize2} data-action="expand" onClick={toggle} />
    <Tool label="关闭侧栏" icon={PanelRightClose} onClick={close} />
  </>
}

export function createInspector() {
  const panel = get('inspector'), body = get('inspectorBody'), grip = get('inspectorGrip')
  const toggle = get('toggleInspector'), files = get('showFiles'), web = get('showBrowser')
  const tabs = createRoot(get('inspectorTabs'))
  const sessions = new Map()
  let state, current, root, viewer, player
  // The thread's automation target is independent of the user's selected
  // panel tab. Dock only on identity, never on URL, title or panel visibility.
  function syncPlayer(active) {
    const target = state?.target
    const tab = target?.url && target !== active && !target.dismissed ? target : null
    if (player && (player.tab !== tab || player.viewport !== tab.viewport || player.scheme !== tab.colorScheme)) {
      player.stop()
      player = null
    }
    if (!tab) return
    const owner = browserOwner(tab)
    if (!player) {
      player = { tab, owner, viewport: tab.viewport, scheme: tab.colorScheme,
        stop: trackBrowser(tab, get('feed'), null, true) }
    } else if (player.owner !== owner) {
      player.owner = owner
      post({ action: 'control', tab: tab.key, owner }).catch(() => {})
    }
  }
  window.workMiniPlayerAction = (key, action) => {
    const tab = player?.tab
    if (!tab || tab.key !== key || state?.target !== tab) return
    if (action === 'dock') select(tab)
    if (action === 'control') toggleControl(tab, show)
    if (action === 'dismiss') { tab.dismissed = true; show() }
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
    panel.hidden = !active
    panel.classList.toggle('is-wide', !!state?.full)
    toggle.setAttribute('aria-expanded', String(!!active))
    files.setAttribute('aria-pressed', String(!!active?.tree))
    web.setAttribute('aria-pressed', String(!!active && !active.path && !active.tree))
    const docking = active && player?.tab === active
    if (!docking) syncPlayer(active)
    if (!active) { clear(); tabs.render(null); return }
    tabs.render(<Tabs state={state} select={select} remove={remove} close={close}
      add={() => openBrowser('')} toggle={() => { state.full = !state.full; show() }} />)
    if (current !== active) {
      clear()
      current = active
      const node = document.createElement('div')
      node.className = 'preview-body'
      body.append(node)
      if (active.path) {
        root = createRoot(get('inspectorActions'))
        viewer = mountPreviewContent(node, {
          path: active.path, line: active.line, open, reveal: active.href, read: page => loadFile(active.href, page),
        })
      } else root = createRoot(node)
    }
    if (active.tree) root.render(<FileExplorer state={state} open={open} />)
    else if (active.path) {
      const relative = active.path.startsWith(state.cwd + '/') ? active.path.slice(state.cwd.length + 1) : active.path
      root.render(<div className="inspector-tools file-tools">
        <FileIcon path={active.path} />
        <strong className="truncate" title={relative}>{nameOf(active.path)}</strong>
        <Tool label="刷新文件" icon={RotateCw} onClick={() => viewer?.refresh()} />
        <Tool label="在访达中显示" icon={ExternalLink} data-external-href={active.href} />
      </div>)
    } else {
      const browser = <Browser tab={active} update={show} />
      if (docking) {
        // Move the native view before retiring its old tracker. Detaching
        // first would pause playback and cancel any pointer movement.
        flushSync(() => root.render(browser))
        syncPlayer(active)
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
    if (!tab.tree && !tab.path) post({ action: 'close', tab: tab.key }).catch(() => {})
  }
  function remove(tab) {
    const i = state.tabs.indexOf(tab)
    if (i < 1) return
    state.tabs.splice(i, 1)
    if (state.target === tab) state.target = null
    if (state.lastWeb === tab) state.lastWeb = state.tabs.findLast(t => !t.path && !t.tree)
    if (state.active === tab) {
      state.active = state.tabs[i] || state.tabs[i - 1]
      if (state.visible) select(state.active)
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
    if (!state || !bridge()) return
    const target = destination(href, state.cwd)
    if (!target) return
    if (!target.path) return openBrowser(target.href)
    const at = Number.isSafeInteger(line) && line > 0 ? line : target.line
    const existing = state.tabs.find(t => t.path === target.path)
    if (!existing) return add({ ...target, line: at })
    if (at) existing.line = at
    select(existing)
    if (at) viewer?.goToLine(at)
  }
  window.openWorkPreview = open
  // Resolve only this turn's tab. The agent cannot address a workbench view,
  // select a different conversation, or reclaim a tab the user took over.
  window.workBrowserTarget = async ({ threadId, turnId, command: c }) => {
    const owner = state
    if (!owner || owner.key !== threadId || owner.turn !== turnId) return { error: 'This work turn is not visible or has ended.' }
    const tabs = owner.tabs.filter(t => !t.tree && !t.path)
    const op = c.operation
    let tab = c.tabId ? tabs.find(t => t.key === c.tabId) : owner.target || owner.lastWeb
    if (c.tabId && !tab) return { error: 'Browser tab closed. Check status.' }
    function status() {
      return { available: true, tabId: tab?.key || null, title: tab?.title || '', url: tab?.url || '',
        viewportSetting: tab?.viewport || { mode: 'fill' }, colorScheme: tab?.colorScheme || 'system',
        loading: !!tab?.loading, loadError: tab?.error || tab?.mountError || null,
        control: { owner: browserOwner(tab), generation: tab?.generation || 0 },
        tabs: owner.tabs.filter(t => !t.tree && !t.path).map(t => ({
          tabId: t.key, url: t.url, title: t.title || '', visible: (owner.visible && t === owner.active) || player?.tab === t,
          floating: player?.tab === t,
        })) }
    }
    if (op === 'status' && !c.poll) return status()
    if (op === 'open' && !c.tabId && c.reuseExistingTab === false) tab = null
    if (tab?.human && !['snapshot','status','wait_for'].includes(op)) return { error: 'User has control. Wait until they return it.' }
    if (op === 'open' && !tab) {
      if (tabs.length >= __WORK_BROWSER_TABS__) return { error: 'Close a browser tab first.' }
      tab = add({ url: '' }, false)
    }
    if (!tab) return { error: 'Open a browser tab first.' }
    if (op === 'close') { remove(tab); return { closed: true, tabId: tab.key } }
    if (op === 'open' && !c.poll) tab.dismissed = false
    else if ((owner.target !== tab && (!owner.visible || owner.active !== tab)) || tab.dismissed) {
      return { error: 'Selected tab changed. Check status or reopen the tab.' }
    }
    if (owner.target !== tab) {
      if (owner.target) owner.target.agent = null
      owner.target = tab
      owner.lastWeb = tab
      if (!owner.visible) owner.active = tab
    }
    if (op === 'handoff') { tab.human = true; tab.generation = (tab.generation || 0) + 1 }
    if (!tab.agent) tab.agent = owner.provider
    if (op === 'resize' || op === 'set_appearance') {
      if (op === 'resize') tab.viewport = c.viewport
      else tab.colorScheme = c.colorScheme
      show()
      return { pending: true, tabId: tab.key }
    }
    if (['open','navigate'].includes(op) && c.url && c.url !== tab.url) {
      if (tab.url && !tab.mounted && !tab.mountError) {
        show()
        return { tabId: tab.key, pending: true, resumeOpen: true }
      }
      if (tab.url && tab.mounted) {
        try { await post({ action: 'navigate', tab: tab.key, url: c.url }) }
        catch (e) { return { error: message(e) } }
      }
      Object.assign(tab, { url: c.url, loading: true, error: '', mountError: '' })
    }
    if (state !== owner || owner.turn !== turnId || owner.target !== tab) return { error: 'Work tab changed.' }
    show()
    if (tab.mountError || tab.error) return { error: tab.mountError || tab.error }
    if (op === 'handoff' || !tab.url && op === 'open') return status()
    if (!tab.url) return { error: 'Navigate to a URL first.' }
    if ((!tab.mounted || tab.loading) && c.readiness !== 'none') return { tabId: tab.key, pending: true }
    return status()
  }
  window.workBrowserChanged = details => {
    for (const saved of sessions.values()) {
      const tab = saved.tabs.find(t => t.key === details.tab && !t.path && !t.tree)
      if (!tab) continue
      Object.assign(tab, { error: '', ...details })
      if (saved === state && (state.visible || state.target === tab)) show()
      break
    }
  }
  files.onclick = () => state && state.visible && state.active.tree ? close() : select(state?.tabs[0])
  web.onclick = () => {
    if (!state) return
    const preferred = state.target || state.lastWeb
    if (state.visible && state.active === preferred) close()
    else if (preferred) select(preferred)
    else openBrowser('')
  }
  toggle.onclick = () => state?.visible ? close() : select(state?.active || state?.tabs[0])
  document.addEventListener('keydown', event => {
    if (panel.hidden || event.key !== 'Escape' || event.isComposing || document.querySelector('dialog:modal') ||
        document.body.classList.contains('show-nav') || !get('modelMenu').hidden || !get('branchMenu').hidden ||
        !get('workspaceMenu').hidden || event.target.closest('input,textarea,select,[contenteditable]')) return
    event.preventDefault()
    close()
  })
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
  return { close, sync({ project, thread, state: snapshot, disconnected }, cwd) {
    const key = thread?.id || project?.id
    const enabled = !!(bridge() && key && cwd && !disconnected)
    get('inspectButtons').hidden = !enabled
    files.disabled = !!(project?.unavailable || thread?.worktreeUnavailable || thread?.worktreeCleaned)
    for (const [id, entry] of sessions) {
      if (disconnected || (id === key ? entry.cwd !== cwd || entry.unavailable !== files.disabled :
          !snapshot.threads.some(t => t.id === id) && !snapshot.projects.some(p => p.id === id))) {
        entry.tabs.forEach(release)
        sessions.delete(id)
      }
    }
    if (enabled && !sessions.has(key)) {
      const tree = { tree: true, title: '文件', key: 'files' }
      sessions.set(key, { key, cwd, unavailable: files.disabled, tabs: [tree], active: tree, expanded: new Set() })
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
  } }
}
