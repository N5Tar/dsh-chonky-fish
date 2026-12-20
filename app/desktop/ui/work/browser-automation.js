import { browserOwner, postBrowser, toggleControl, trackBrowser } from './browser-panel.jsx'
import { isWebTab } from './algorithms/inspector-tabs.js'
import { message } from './inspector-tools.jsx'

// The selected thread owns the surfaces. Each live turn owns its own target.
export function startBrowserAutomation({ current, session, show, select, add, remove }) {
  // A workbench content-process reload loses the UI projection, but the
  // native website is still alive. Rebind only to the same running turn.
  const restored = postBrowser({ action: 'restore' }).then(tabs => {
    for (const { threadId, turnId, ...saved } of tabs) {
      const owner = session(threadId)
      if (!owner?.turn || owner.turn !== turnId) {
        postBrowser({ action: 'close', tab: saved.key }).catch(() => {})
        continue
      }
      const tab = add({ ...saved, prepared: true, agent: owner.provider }, false, owner)
      owner.target = owner.lastWeb = tab
      if (!owner.visible) owner.active = tab
      if (owner === current()) show()
    }
  })
  function releaseTarget(owner) {
    const tab = owner.target
    if (!tab) return
    owner.target = null
    tab.agent = null
    tab.prepared = false
    postBrowser({ action: 'control', tab: tab.key, owner: browserOwner(tab), release: true }).catch(() => {})
  }
  let player
  // The thread's automation target is independent of the user's selected
  // panel tab. Dock only on identity, never on URL, title or panel visibility.
  function syncPlayer(active) {
    const target = current()?.target
    const tab = target?.url && target !== active && !target.dismissed ? target : null
    if (player && (player.tab !== tab || player.viewport !== tab.viewport ||
        player.scheme !== tab.colorScheme || player.revision !== tab.mountRevision)) {
      player.stop()
      player = null
    }
    if (!tab) return
    const owner = browserOwner(tab)
    if (!player) {
      player = { tab, owner, revision: tab.mountRevision, viewport: tab.viewport, scheme: tab.colorScheme,
        stop: trackBrowser(tab, document.getElementById('feed'), null, true) }
    } else if (player.owner !== owner) {
      player.owner = owner
      postBrowser({ action: 'control', tab: tab.key, owner }).catch(() => {})
    }
  }
  const actionForPlayer = (key, action) => {
    const tab = player?.tab
    if (!tab || tab.key !== key || current()?.target !== tab) return
    if (action === 'dock') select(tab)
    if (action === 'control') toggleControl(tab, show)
    if (action === 'dismiss') { tab.dismissed = true; show() }
  }
  // Resolve only this turn's tab. The agent cannot address a workbench view,
  // select a different conversation, or reclaim a tab the user took over.
  const targetForCommand = async ({ threadId, turnId, command: c }, foreground = true) => {
    await restored
    const owner = session(threadId)
    if (!owner?.turn || owner.turn !== turnId) return { error: 'This work turn has ended.' }
    const tabs = owner.tabs.filter(isWebTab)
    const op = c.operation
    let tab = c.tabId ? tabs.find(t => t.key === c.tabId) : owner.target || owner.lastWeb
    if (c.tabId && !tab) return { error: 'Browser tab closed. Check status.' }
    function status() {
      const displayed = foreground && owner === current() && !document.hidden
      return { available: true, tabId: tab?.key || null, title: tab?.title || '', url: tab?.url || '',
        viewportSetting: tab?.viewport || { mode: 'fill' }, colorScheme: tab?.colorScheme || 'system',
        loading: !!tab?.loading, loadError: tab?.error || (displayed && tab?.mountError) || null,
        control: { owner: browserOwner(tab), generation: tab?.generation || 0 },
        tabs: owner.tabs.filter(isWebTab).map(t => ({
          tabId: t.key, url: t.url, title: t.title || '',
          visible: displayed && !!t.mounted && ((owner.visible && t === owner.active) || player?.tab === t),
          floating: displayed && !!t.mounted && player?.tab === t,
        })) }
    }
    if (op === 'status' && !c.poll) return status()
    if (op === 'open' && !c.tabId && c.reuseExistingTab === false) tab = null
    if (tab?.human && !['snapshot','status','wait_for'].includes(op)) return { error: 'User has control. Wait until they return it.' }
    if (op === 'open' && !tab) {
      if (tabs.length >= __WORK_BROWSER_TABS__) return { error: 'Close a browser tab first.' }
      tab = add({ url: '' }, false, owner)
    }
    if (!tab) return { error: 'Open a browser tab first.' }
    if (op === 'close') { remove(tab, owner); return { closed: true, tabId: tab.key } }
    if (op === 'open' && !c.poll) {
      tab.dismissed = false
      // Retry only on a fresh request. Polls must observe the failed attempt
      // instead of spinning or dispatching the same navigation repeatedly.
      if (tab.mountError) {
        tab.mountError = ''
        tab.mountRevision = (tab.mountRevision || 0) + 1
      }
    } else if (owner.target !== tab && owner.lastWeb !== tab) {
      return { error: 'Selected tab changed. Check status or reopen the tab.' }
    }
    // The local runner can request a persistent sidebar for its first open.
    // Snapshot reads, polling and later actions must never reclaim focus.
    const dock = op === 'open' && c.dock === true && !c.poll && !owner.target && owner.dockedTurn !== turnId
    if (dock) owner.dockedTurn = turnId
    const reveal = dock && foreground && owner === current() && !document.hidden
    if (owner.target !== tab) {
      releaseTarget(owner)
      owner.target = tab
      owner.lastWeb = tab
      if (!owner.visible) owner.active = tab
    }
    if (op === 'handoff') { tab.human = true; tab.generation = (tab.generation || 0) + 1 }
    if (!tab.agent) tab.agent = dock ? 'JEV' : owner.provider
    const active = owner.active, visible = owner.visible
    if (op === 'resize') tab.viewport = c.viewport
    if (op === 'set_appearance') tab.colorScheme = c.colorScheme
    const destination = c.url || (op === 'open' && tab.error && tab.url)
    const navigate = ['open','navigate'].includes(op) && destination && (destination !== tab.url || tab.error)
    // Prepare the document independently of React layout. Showing it later
    // attaches the same WKWebView, without replaying a navigation or action.
    if (navigate || (tab.url && (!tab.prepared || op === 'resize' || op === 'set_appearance'))) {
      const previous = { url: tab.url, loading: tab.loading, error: tab.error }
      const generation = tab.generation
      if (navigate) Object.assign(tab, { url: destination, loading: true, error: '', mountError: '' })
      try {
        await postBrowser({ action: 'prepare', tab: tab.key, url: tab.url, navigate: !!navigate,
          source: tab.viewport?.width ? tab.viewport : null, colorScheme: tab.colorScheme || 'system',
          target: { threadId, turnId, ...(tab.agent === 'JEV' ? {localPointer:true} : {}), generation: generation || 0, viewport: tab.viewport || null,
            colorScheme: tab.colorScheme || 'system' }, owner: browserOwner(tab) })
      } catch (e) {
        if (navigate && tab.url === destination && tab.loading) Object.assign(tab, previous)
        return { error: message(e) }
      }
      if (session(threadId) !== owner || owner.turn !== turnId || owner.target !== tab || tab.generation !== generation)
        return { error: 'Work tab changed.' }
      tab.prepared = true
    }
    if (current() === owner) {
      // Preparation is asynchronous. A new selection, takeover or dismissal wins.
      if (reveal && !document.hidden && !tab.human && !tab.dismissed &&
          owner.active === active && owner.visible === visible) select(tab)
      else show()
    }
    if (tab.error) return { error: tab.error }
    if (op === 'handoff' || !tab.url && op === 'open') return status()
    if (!tab.url) return { error: 'Navigate to a URL first.' }
    if (op === 'resize' || op === 'set_appearance' || (tab.loading && c.readiness !== 'none')) return { tabId: tab.key, pending: true }
    return status()
  }
  window.workMiniPlayerAction = actionForPlayer
  window.workBrowserTarget = targetForCommand
  return {
    sync: syncPlayer,
    releaseTarget,
    isFloating: tab => player?.tab === tab,
    dispose() {
      player?.stop()
      player = null
      if (window.workMiniPlayerAction === actionForPlayer) delete window.workMiniPlayerAction
      if (window.workBrowserTarget === targetForCommand) delete window.workBrowserTarget
    },
  }
}
